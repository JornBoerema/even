import { chargeAiLater, type AiFeature, type AiUsageReport } from "./ai"

const OPENROUTER_EMBEDDINGS = "https://openrouter.ai/api/v1/embeddings"

/** Multilingual, quick (about 250 ms for a question) and cheap. Its vectors have 1024 numbers, as mail_texts keeps them. */
export const EMBEDDING_MODEL = "mongodb/voyage-4-lite"
export const EMBEDDING_DIMENSIONS = 1024

export class EmbeddingError extends Error {}

/**
 * One vector per text, in order. Texts are sent to the model and not kept there.
 * What it cost counts towards `charge`'s AI allowance, like any other AI use.
 */
export async function embed(
  texts: string[],
  charge: { userId: string; feature: AiFeature } | null,
  timeoutMs = 30_000
): Promise<number[][]> {
  const key = process.env.OPENROUTER_API_KEY
  if (!key) throw new EmbeddingError("OPENROUTER_API_KEY is not set")
  if (texts.length === 0) return []
  const response = await fetch(OPENROUTER_EMBEDDINGS, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "https://app.jornboerema.nl",
      "X-Title": "Even",
    },
    body: JSON.stringify({
      model: EMBEDDING_MODEL,
      input: texts,
      // Only providers that neither keep nor train on what they are sent.
      provider: { data_collection: "deny" },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) throw new EmbeddingError(`OpenRouter answered ${response.status}`)
  const body = (await response.json()) as { data?: { index: number; embedding: number[] }[]; usage?: AiUsageReport }
  if (charge) chargeAiLater(charge.userId, charge.feature, { prompt_tokens: body.usage?.prompt_tokens, cost: body.usage?.cost })
  const vectors = [...(body.data ?? [])].sort((a, b) => a.index - b.index).map((item) => item.embedding)
  if (vectors.length !== texts.length || vectors.some((vector) => vector.length !== EMBEDDING_DIMENSIONS))
    throw new EmbeddingError("Unexpected embeddings")
  return vectors
}

/** A vector as pgvector reads it from text: "[0.1,0.2,…]". */
export const vectorLiteral = (vector: number[]) => `[${vector.join(",")}]`
