// Starts the development build together with what it talks to: the API
// (localhost:4000) and the web app (localhost:3007, for the one sign-in to
// Even) on this machine, against the dev database of the repo's .env. What is
// running already is left alone; what this starts, it stops again.
//   node apps/vault-desktop/scripts/dev.mjs [--watch] [arguments for the app]
// With --watch every saved change is built, and the app starts again once that
// build is good; until then the one that runs stays open. Quitting the app
// stops everything.
//   node apps/vault-desktop/scripts/dev.mjs --demo [screen]
// The same as --watch, with made-up content: no API, no web app, no password.
// With EVEN_API_URL set the app talks there and nothing is started.
import { spawn } from "node:child_process"
import { watch } from "node:fs"
import net from "node:net"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../../", import.meta.url))
const app = fileURLToPath(new URL("../", import.meta.url))

const listens = (port, host) =>
  new Promise((resolve) => {
    const socket = net.connect({ port, host })
    socket.setTimeout(500, () => socket.destroy())
    socket.once("connect", () => (socket.destroy(), resolve(true)))
    socket.once("close", () => resolve(false))
    socket.once("error", () => resolve(false))
  })
const up = async (port) => (await listens(port, "127.0.0.1")) || (await listens(port, "::1"))

const started = []
function stop() {
  // Each was started as the head of a group of its own: the whole group goes.
  for (const child of started.splice(0)) {
    try {
      process.kill(-child.pid, "SIGTERM")
    } catch {}
  }
}

async function start(name, filter, port) {
  if (await up(port)) return console.log(`${name}: already on localhost:${port}`)
  console.log(`${name}: starting on localhost:${port}`)
  const child = spawn("pnpm", ["--filter", filter, "dev"], { cwd: root, stdio: "ignore", detached: true })
  started.push(child)
  let gone = false
  child.once("exit", () => (gone = true))
  for (let tries = 0; tries < 240; tries++) {
    if (await up(port)) return
    if (gone) throw new Error(`${name} stopped before it listened. Try: pnpm --filter ${filter} dev`)
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`${name} did not come up on localhost:${port}`)
}

const exited = (child) =>
  new Promise((resolve) => {
    child.once("error", (error) => (console.error(error.message), resolve(1)))
    child.once("exit", (status) => resolve(status ?? 1))
  })

/// Builds and starts the app, again after every change, until it is quit.
async function watching(args) {
  let running = null
  let building = null
  let changed = true
  let wake = () => {}
  let done = null
  const finish = (status) => {
    done ??= status
    building?.kill()
    running?.kill()
    wake()
  }
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => finish(0))

  // One save is often several events: wait until it is quiet.
  let quiet
  const change = () => {
    clearTimeout(quiet)
    quiet = setTimeout(() => {
      changed = true
      wake()
    }, 150)
  }
  const watchers = ["src", "core", "assets"].map((folder) =>
    watch(join(app, folder), { recursive: true }, (_, file) => {
      // What cargo and editors write beside the sources is not a change.
      if (!file || !/(^|\/)(target\/|\.)|~$/.test(file)) change()
    }),
  )
  watchers.push(watch(app, (_, file) => file === "Cargo.toml" && change()))

  let first = true
  while (done === null) {
    if (!changed) {
      await new Promise((resolve) => (wake = resolve))
      continue
    }
    changed = false
    building = spawn("cargo", ["build"], { cwd: app, stdio: "inherit" })
    const status = await exited(building)
    building = null
    // Saved again meanwhile: build that first.
    if (done !== null || changed) continue
    if (status !== 0) {
      console.log(running ? "Build failed: the app that runs stays open." : "Build failed: waiting for a change.")
      continue
    }
    if (running) {
      const old = running
      running = null
      const gone = exited(old)
      old.kill()
      await gone
      if (done !== null) continue
    }
    const child = spawn(join(app, "target/debug/even-inloggen"), args, {
      cwd: app,
      stdio: "inherit",
      // Started again, it leaves the keyboard with the editor.
      env: first ? process.env : { ...process.env, EVEN_RESTARTED: "1" },
    })
    first = false
    running = child
    exited(child).then((status) => {
      // Not the one we replaced ourselves.
      if (running !== child) return
      running = null
      if (status === 0) finish(0)
      else if (done === null) console.log("The app stopped with an error: waiting for a change.")
    })
  }
  clearTimeout(quiet)
  for (const watcher of watchers) watcher.close()
  return done
}

const args = process.argv.slice(2)
const demo = args[0] === "--demo"
const watches = demo || args[0] === "--watch"
if (watches) args.shift()
if (demo) {
  // The names src/shell.rs (before the vault is open) and src/vault_view/mod.rs (in it) know.
  const gates = "signin browser waiting loading failed setup move startover unlock recover sheet forget".split(" ")
  const views = "item edit new fields add generator bin delete settings appearance security about renew key lock vault name share shared share-note share-card".split(" ")
  const screen = args.shift() ?? "item"
  if (!gates.includes(screen) && !views.includes(screen)) {
    console.error(`No demo screen "${screen}". In the vault: ${views.join(", ")}. Before it: ${gates.join(", ")}.`)
    process.exit(1)
  }
  process.env.EVEN_DEMO = gates.includes(screen) ? screen : "open"
  process.env.EVEN_DEMO_VIEW = screen
}

let code = 1
// Until the app has the signals, stopping takes along what was started.
const early = () => (stop(), process.exit(1))
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, early)
try {
  if (!demo && !process.env.EVEN_API_URL) {
    await start("API", "@even/api", 4000)
    await start("Web app", "@even/app-web", 3007)
  }
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.off(signal, early)
  if (watches) {
    code = await watching(args)
  } else {
    const run = spawn("cargo", ["run", "--", ...args], { cwd: app, stdio: "inherit" })
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => run.kill(signal))
    code = await exited(run)
  }
} catch (error) {
  console.error(error.message)
} finally {
  stop()
}
process.exit(code)
