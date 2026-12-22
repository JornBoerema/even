import { randomBytes, randomUUID } from "node:crypto"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  refreshAuthorization,
  registerClient,
  startAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import type {
  AuthorizationServerMetadata,
  OAuthClientInformationFull,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js"
import { getDb, Prisma, type EviPlugin } from "@even/db"
import { hashState, openToken, parseTokenKey, sealToken } from "@even/mail-core/secrets"
import { defer } from "../lib/defer"
import { report } from "../lib/report"
import { env } from "../env"

/**
 * Plugins: services Evi reaches through their own MCP server. Connecting is a
 * sign-in at the service; Evi registers itself there on the way (dynamic client
 * registration), so a plugin needs no app keys of ours. Reading happens at once;
 * whatever changes something waits for the person's press on a card.
 */
export const PLUGINS = {
  notion: { name: "Notion", url: "https://mcp.notion.com/mcp" },
  linear: { name: "Linear", url: "https://mcp.linear.app/mcp" },
} as const

export type PluginId = keyof typeof PLUGINS
export const isPluginId = (value: string): value is PluginId => Object.hasOwn(PLUGINS, value)

export class PluginNotConfiguredError extends Error {}
export class PluginExpiredError extends Error {}
export class PluginNotConnectedError extends Error {}
/** The service no longer lets Evi in: the person connects it again. */
export class PluginReauthError extends Error {}

export type PluginView = {
  id: PluginId
  name: string
  status: "disconnected" | "active" | "reauth_required"
  /** How many tools Evi has there, once connected. */
  tools: number
}

/** A tool of a plugin as kept: what the model is offered, and whether it only reads. */
type StoredTool = { name: string; description: string; inputSchema: Record<string, unknown>; readOnly: boolean }

/** Who the service knows Evi as, and where it signs in: kept sealed with the plugin. */
type ClientRecord = {
  authorizationServerUrl: string
  metadata?: AuthorizationServerMetadata
  client: OAuthClientInformationFull
  resource?: string
  scope?: string
}

const STATE_TTL_MS = 10 * 60 * 1000
const EXPIRY_MARGIN_MS = 60 * 1000
const TOOLS_TTL_MS = 24 * 60 * 60 * 1000
const CALL_TIMEOUT_MS = 30_000
/** What Evi reads of one answer from a service; a whole Notion page can be long. */
const MAX_RESULT_CHARS = 12_000
const MAX_DESCRIPTION_CHARS = 4000
/** OpenAI-style function names: letters, digits, _ and -, at most 64. */
const MAX_NAME = 64
/** What a tool's name starts with when it only looks: the fallback when the service doesn't say. */
const READ_VERBS = /^(search|fetch|get|list|read|query|find|view|retrieve|lookup|describe)(?:[-_]|$)/i

function tokenKey() {
  const hex = process.env.MAIL_TOKEN_KEY
  if (!hex) throw new PluginNotConfiguredError("MAIL_TOKEN_KEY")
  return parseTokenKey(hex)
}

const redirectUri = (plugin: PluginId) => `${env.apiUrl}/api/evi/plugins/${plugin}/callback`
type SealKind = "client" | "access" | "refresh" | "flow"
const context = (userId: string, plugin: PluginId, kind: SealKind) =>
  `evi-plugin:${kind}:${userId}:${plugin}`
const seal = (value: string, userId: string, plugin: PluginId, kind: SealKind) =>
  sealToken(value, tokenKey(), context(userId, plugin, kind))
const open = (value: string, userId: string, plugin: PluginId, kind: SealKind) =>
  openToken(value, tokenKey(), context(userId, plugin, kind))

export async function listPlugins(userId: string): Promise<PluginView[]> {
  const rows = await getDb().eviPlugin.findMany({ where: { userId } })
  const byId = new Map(rows.map((row) => [row.plugin, row]))
  return (Object.keys(PLUGINS) as PluginId[]).map((id) => {
    const row = byId.get(id)
    return {
      id,
      name: PLUGINS[id].name,
      status: !row ? "disconnected" : row.status === "active" ? "active" : "reauth_required",
      tools: row ? readTools(row.tools).length : 0,
    }
  })
}

/**
 * Starts connecting a plugin and returns where to send the browser. A plugin
 * connected before keeps its registration at the service.
 */
export async function startPluginConnect(userId: string, plugin: PluginId) {
  const db = getDb()
  const server = PLUGINS[plugin].url
  const existing = await db.eviPlugin.findUnique({ where: { userId_plugin: { userId, plugin } } })
  let record: ClientRecord | null = null
  if (existing) {
    try {
      record = JSON.parse(open(existing.client, userId, plugin, "client")) as ClientRecord
    } catch {
      record = null
    }
  }
  if (!record) {
    const info = await discoverOAuthServerInfo(server)
    const scope = info.resourceMetadata?.scopes_supported?.join(" ") || undefined
    const client = await registerClient(info.authorizationServerUrl, {
      metadata: info.authorizationServerMetadata,
      clientMetadata: {
        client_name: "Evi (Even)",
        redirect_uris: [redirectUri(plugin)],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        ...(scope && { scope }),
      },
    })
    record = {
      authorizationServerUrl: info.authorizationServerUrl,
      metadata: info.authorizationServerMetadata,
      client,
      resource: info.resourceMetadata?.resource ?? server,
      scope,
    }
  }
  const state = randomBytes(32).toString("base64url")
  const { authorizationUrl, codeVerifier } = await startAuthorization(record.authorizationServerUrl, {
    metadata: record.metadata,
    clientInformation: record.client,
    redirectUrl: redirectUri(plugin),
    scope: record.scope,
    state,
    resource: record.resource ? new URL(record.resource) : undefined,
  })
  await db.eviPluginState.deleteMany({ where: { expiresAt: { lt: new Date() } } })
  await db.eviPluginState.create({
    data: {
      id: hashState(state),
      userId,
      plugin,
      flow: seal(JSON.stringify({ codeVerifier, record }), userId, plugin, "flow"),
      expiresAt: new Date(Date.now() + STATE_TTL_MS),
    },
  })
  return authorizationUrl.toString()
}

function tokenFields(userId: string, plugin: PluginId, tokens: OAuthTokens, keepRefresh?: string | null) {
  const refresh = tokens.refresh_token ?? keepRefresh ?? null
  return {
    accessToken: seal(tokens.access_token, userId, plugin, "access"),
    refreshToken: refresh ? seal(refresh, userId, plugin, "refresh") : null,
    accessTokenExpiresAt: tokens.expires_in ? new Date(Date.now() + tokens.expires_in * 1000) : null,
    status: "active",
  }
}

/** Finishes connecting. The state works once, for the user who started it. */
export async function finishPluginConnect(userId: string, plugin: PluginId, state: string, code: string) {
  const db = getDb()
  const id = hashState(state)
  const pending = await db.eviPluginState.findUnique({ where: { id } })
  const { count } = await db.eviPluginState.deleteMany({ where: { id, userId, plugin, expiresAt: { gt: new Date() } } })
  if (count !== 1 || !pending) throw new PluginExpiredError()
  const { codeVerifier, record } = JSON.parse(open(pending.flow, userId, plugin, "flow")) as {
    codeVerifier: string
    record: ClientRecord
  }
  const tokens = await exchangeAuthorization(record.authorizationServerUrl, {
    metadata: record.metadata,
    clientInformation: record.client,
    authorizationCode: code,
    codeVerifier,
    redirectUri: redirectUri(plugin),
    resource: record.resource ? new URL(record.resource) : undefined,
  })
  const fields = { ...tokenFields(userId, plugin, tokens), client: seal(JSON.stringify(record), userId, plugin, "client") }
  const row = await db.eviPlugin.upsert({
    where: { userId_plugin: { userId, plugin } },
    create: { id: randomUUID(), userId, plugin, ...fields },
    update: fields,
  })
  // Its tools are read now, so the first question after connecting can use them.
  await refreshTools(row).catch((error: unknown) => report(`Evi plugin ${plugin}: listing tools failed`, error))
}

export async function disconnectPlugin(userId: string, plugin: PluginId) {
  await getDb().eviPlugin.deleteMany({ where: { userId, plugin } })
}

/** A token the service accepts now, refreshed when it is about to run out. */
async function accessToken(row: EviPlugin) {
  const plugin = row.plugin as PluginId
  if (row.status !== "active") throw new PluginReauthError()
  const fresh = !row.accessTokenExpiresAt || row.accessTokenExpiresAt.getTime() - EXPIRY_MARGIN_MS > Date.now()
  if (fresh) return open(row.accessToken, row.userId, plugin, "access")
  if (!row.refreshToken) return markReauth(row)
  const record = JSON.parse(open(row.client, row.userId, plugin, "client")) as ClientRecord
  const refreshToken = open(row.refreshToken, row.userId, plugin, "refresh")
  let tokens: OAuthTokens
  try {
    tokens = await refreshAuthorization(record.authorizationServerUrl, {
      metadata: record.metadata,
      clientInformation: record.client,
      refreshToken,
      resource: record.resource ? new URL(record.resource) : undefined,
    })
  } catch (error) {
    report(`Evi plugin ${plugin}: refreshing the token failed`, error)
    return markReauth(row)
  }
  await getDb().eviPlugin.update({ where: { id: row.id }, data: tokenFields(row.userId, plugin, tokens, refreshToken) })
  return tokens.access_token
}

async function markReauth(row: EviPlugin): Promise<never> {
  await getDb().eviPlugin.update({ where: { id: row.id }, data: { status: "reauth_required" } })
  throw new PluginReauthError()
}

const isUnauthorized = (error: unknown) =>
  error instanceof Error && (/\b401\b|unauthori[sz]ed|invalid_token/i.test(error.message) || error.name === "UnauthorizedError")

/** Opens a session with the plugin's MCP server, does the work and closes it again. */
async function withServer<T>(row: EviPlugin, work: (client: Client) => Promise<T>): Promise<T> {
  const token = await accessToken(row)
  const transport = new StreamableHTTPClientTransport(new URL(PLUGINS[row.plugin as PluginId].url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  })
  const client = new Client({ name: "evi", version: "1.0.0" })
  try {
    await client.connect(transport)
    return await work(client)
  } catch (error) {
    if (isUnauthorized(error)) return markReauth(row)
    throw error
  } finally {
    await client.close().catch(() => undefined)
  }
}

function readTools(stored: unknown): StoredTool[] {
  return Array.isArray(stored) ? (stored as StoredTool[]) : []
}

/** Reads the plugin's tools again and keeps them. */
async function refreshTools(row: EviPlugin) {
  const listed = await withServer(row, async (client) => {
    const tools: Awaited<ReturnType<Client["listTools"]>>["tools"] = []
    let cursor: string | undefined
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: CALL_TIMEOUT_MS })
      tools.push(...page.tools)
      cursor = page.nextCursor
    } while (cursor && tools.length < 200)
    return tools
  })
  const tools: StoredTool[] = listed.map((tool) => ({
    name: tool.name,
    description: (tool.description ?? tool.title ?? "").slice(0, MAX_DESCRIPTION_CHARS),
    inputSchema: (tool.inputSchema ?? { type: "object" }) as Record<string, unknown>,
    readOnly: tool.annotations?.readOnlyHint ?? READ_VERBS.test(withoutPrefix(row.plugin as PluginId, tool.name)),
  }))
  await getDb().eviPlugin.update({ where: { id: row.id }, data: { tools: tools as unknown as Prisma.InputJsonValue, toolsAt: new Date() } })
  return tools
}

/** "notion-search" is "search" in Notion: the plugin's name goes in front once. */
const withoutPrefix = (plugin: PluginId, name: string) => name.replace(new RegExp(`^${plugin}[-_]`, "i"), "")

/** The name the model calls a tool by: the plugin, then the tool. */
export const modelName = (plugin: PluginId, tool: string) =>
  `${plugin}_${withoutPrefix(plugin, tool)}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, MAX_NAME)

/** The summary the model gives a tool that changes something, for the card that asks first. */
export const SUMMARY_FIELD = "evi_summary"

export type PluginTool = {
  plugin: PluginId
  /** The service's own name for the tool. */
  tool: string
  readOnly: boolean
  definition: { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } }
}

/** A tool's parameters with the summary a card needs added, for tools that change something. */
function parametersOf(tool: StoredTool) {
  const schema = { type: "object", properties: {}, ...tool.inputSchema } as {
    type: string
    properties: Record<string, unknown>
    required?: string[]
  }
  if (tool.readOnly) return schema
  return {
    ...schema,
    properties: {
      ...schema.properties,
      [SUMMARY_FIELD]: {
        type: "string",
        description: "One short sentence in the user's language saying what this will do, shown on the card where they confirm it.",
      },
    },
    required: [...(schema.required ?? []), SUMMARY_FIELD],
  }
}

/**
 * The tools of the person's connected plugins, from what was kept. Tools older
 * than a day are read again after answering; a plugin that fails is left out.
 */
export async function pluginTools(userId: string): Promise<{ tools: PluginTool[]; connected: PluginId[] }> {
  const rows = await getDb().eviPlugin.findMany({ where: { userId, status: "active" } })
  const tools: PluginTool[] = []
  for (const row of rows) {
    const plugin = row.plugin as PluginId
    if (!isPluginId(plugin)) continue
    if (!row.toolsAt || row.toolsAt.getTime() + TOOLS_TTL_MS < Date.now()) defer(() => refreshTools(row))
    const seen = new Set<string>()
    for (const tool of readTools(row.tools)) {
      const name = modelName(plugin, tool.name)
      if (seen.has(name)) continue
      seen.add(name)
      tools.push({
        plugin,
        tool: tool.name,
        readOnly: tool.readOnly,
        definition: {
          type: "function",
          function: {
            name,
            description: `[${PLUGINS[plugin].name}${tool.readOnly ? "" : ", asks the user first"}] ${tool.description}`,
            parameters: parametersOf(tool),
          },
        },
      })
    }
  }
  return { tools, connected: [...new Set(tools.map((tool) => tool.plugin))] }
}

/** What a tool answered, as text the model and a card can read; links found in it come along. */
function resultText(result: Awaited<ReturnType<Client["callTool"]>>) {
  const parts: string[] = []
  const content = Array.isArray(result.content) ? result.content : []
  for (const part of content as { type: string; text?: string; resource?: { uri?: string; text?: string } }[]) {
    if (part.type === "text" && part.text) parts.push(part.text)
    else if (part.type === "resource" && part.resource) parts.push(part.resource.text ?? part.resource.uri ?? "")
    else if (part.type === "resource_link") parts.push(String((part as { uri?: string }).uri ?? ""))
  }
  if (!parts.length && result.structuredContent) parts.push(JSON.stringify(result.structuredContent))
  const text = parts.join("\n\n").trim()
  return {
    text: text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}\n…(cut off)` : text,
    failed: Boolean(result.isError),
  }
}

/** Calls a plugin's tool for the person, with arguments as the model gave them. */
export async function callPluginTool(userId: string, plugin: PluginId, tool: string, args: Record<string, unknown>) {
  const row = await getDb().eviPlugin.findUnique({ where: { userId_plugin: { userId, plugin } } })
  if (!row) throw new PluginNotConnectedError()
  const { [SUMMARY_FIELD]: _summary, ...rest } = args
  const result = await withServer(row, (client) =>
    client.callTool({ name: tool, arguments: rest }, undefined, { timeout: CALL_TIMEOUT_MS })
  )
  return resultText(result)
}

/** The first web address in a tool's answer: where what it made can be opened. */
export function firstLink(text: string, plugin: PluginId) {
  const host = plugin === "notion" ? /notion\.(so|site|com)/ : /linear\.app/
  for (const match of text.matchAll(/https:\/\/[^\s"'<>)\]]+/g)) {
    const url = match[0].replace(/[.,;]+$/, "")
    try {
      if (host.test(new URL(url).host)) return url
    } catch {
      // Not an address after all.
    }
  }
  return null
}
