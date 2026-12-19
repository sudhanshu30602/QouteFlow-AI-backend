import { EMBEDDING_DIMENSIONS } from "../db/schema.js";
import { callGemini, GeminiCallError, type CallLimits } from "./gemini.js";

/**
 * Stored vectors are only comparable with vectors from the same model. Changing
 * this needs a migration that sets products.embedding to null.
 * Not gemini-embedding-2: it merges all texts of one call into a single vector.
 */
export const EMBEDDING_MODEL = "gemini-embedding-001";
const BATCH = 100;

export type EmbedTask = "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY";

export async function embedTexts(
  texts: string[],
  taskType: EmbedTask,
  limits: CallLimits = { apiRetries: 2, callTimeoutMs: 10_000, totalTimeoutMs: 20_000 },
): Promise<number[][]> {
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const contents = texts.slice(i, i + BATCH);
    const res = await callGemini(
      (ai, abortSignal) =>
        ai.models.embedContent({
          model: EMBEDDING_MODEL,
          contents,
          config: { taskType, outputDimensionality: EMBEDDING_DIMENSIONS, abortSignal },
        }),
      limits,
    );
    const batch = (res.embeddings ?? []).map((e) => e.values ?? []);
    if (batch.length !== contents.length || batch.some((v) => v.length !== EMBEDDING_DIMENSIONS)) {
      throw new GeminiCallError("unexpected embedding response");
    }
    vectors.push(...batch);
  }
  return vectors;
}
