import { setTimeout as wait } from 'node:timers/promises';

const endpoint = 'https://generativelanguage.googleapis.com/v1beta';
const chatModel = 'gemini-3.5-flash-lite';
const embeddingModel = 'models/gemini-embedding-2';
export const dimensions = 768;

export class GeminiError extends Error {
  constructor(status, reason, retryAfterMs) {
    super(reason);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export function createGemini(key, fetcher = fetch) {
  async function post(path, data, timeout) {
    const options = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(timeout),
    };
    let response = await fetcher(endpoint + path, options);
    if ([502, 503, 504].includes(response.status)) {
      await response.body?.cancel();
      await wait(700, undefined, { signal: options.signal });
      response = await fetcher(endpoint + path, options);
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const retryHeader = response.headers.get('retry-after');
      const detail = body.error?.details?.find((item) => item['@type']?.endsWith('/google.rpc.RetryInfo'));
      const retryDelay = parseFloat(detail?.retryDelay) * 1000;
      const headerDelay = retryHeader && /^\d+$/u.test(retryHeader) ? Number(retryHeader) * 1000 : Date.parse(retryHeader) - Date.now();
      throw new GeminiError(response.status, body.error?.status || 'Gemini request failed', Math.max(retryDelay || 0, headerDelay || 0));
    }
    return body;
  }
  return {
    async structured(instruction, input, schema) {
      const body = await post('/interactions', {
        model: chatModel,
        system_instruction: instruction,
        input: JSON.stringify(input),
        response_format: { type: 'text', mime_type: 'application/json', schema },
        generation_config: { max_output_tokens: 2048 },
        store: false,
      }, 21000);
      const text = (body.steps || []).filter((step) => step.type === 'model_output')
        .flatMap((step) => step.content || []).filter((part) => part.type === 'text')
        .map((part) => part.text).join('');
      if (body.status !== 'completed' || !text) throw new GeminiError(502, 'Gemini returned no complete reply');
      try { return JSON.parse(text); }
      catch { throw new GeminiError(502, 'Gemini returned an unreadable reply'); }
    },
    async embed(texts) {
      const request = (text) => ({
        model: embeddingModel,
        content: { parts: [{ text }] },
        output_dimensionality: dimensions,
      });
      if (texts.length === 1) {
        const body = await post('/' + embeddingModel + ':embedContent', request(texts[0]), 8000);
        return [body.embedding?.values];
      }
      const body = await post('/' + embeddingModel + ':batchEmbedContents', {
        requests: texts.map(request),
      }, 14000);
      return body.embeddings?.map((item) => item.values) || [];
    },
  };
}
