export type EmbeddingResult = { model: string; dims: number; vector: number[] };

function baseUrl() { return process.env.OLLAMA_BASE_URL?.trim() || 'http://127.0.0.1:11434'; }
export function embeddingModel() { return process.env.OLLAMA_EMBED_MODEL?.trim() || 'all-minilm:latest'; }
function timeoutMs() { const n = Number(process.env.OLLAMA_EMBED_TIMEOUT_MS || 15000); return Number.isFinite(n) && n > 0 ? n : 15000; }

export class OllamaEmbeddingClient {
  async embed(text: string): Promise<EmbeddingResult> {
    const input = String(text || '').slice(0, 6000);
    if (!input.trim()) throw new Error('EMBED_INPUT_EMPTY');
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), timeoutMs());
    try {
      const res = await fetch(`${baseUrl()}/api/embeddings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: embeddingModel(), prompt: input }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        const reason = body.includes('not found') ? 'MODEL_NOT_FOUND' : `HTTP_${res.status}`;
        throw new Error(reason);
      }
      const data: any = await res.json().catch(() => null);
      const vector = Array.isArray(data?.embedding) ? data.embedding.map((n: unknown) => Number(n)) : null;
      if (!vector || vector.length < 8 || vector.some((n: number) => !Number.isFinite(n))) throw new Error('INVALID_EMBEDDING_RESPONSE');
      return { model: embeddingModel(), dims: vector.length, vector };
    } catch (e: any) {
      if (e?.name === 'AbortError') throw new Error('EMBED_TIMEOUT');
      throw e instanceof Error ? e : new Error('EMBED_UNAVAILABLE');
    } finally {
      clearTimeout(t);
    }
  }
}
