// Gemini generateContent over REST with fetch (no SDK). The caller reads the key from the server's
// environment; it is sent only in the x-goog-api-key header — never in a URL, a log or an error.
// Response fields used: responseId, modelVersion, candidates[].content.parts[].text and usageMetadata
// (https://ai.google.dev/api/generate-content, read 2026-11-23).
import type { Prompt } from './prompt.ts';
import { ANSWER_SCHEMA } from './prompt.ts';

export interface ModelReply {
  text: string;
  requestId: string; // the provider's responseId
  model: string; // the provider's modelVersion
  promptTokens: number;
  outputTokens: number; // candidates + thinking tokens: both are billed as output
  ms: number;
  /** How many times a 429/5xx answer was retried before this reply (0 when the first call answered). */
  retries?: number;
}

export type ModelClient = (prompt: Prompt) => Promise<ModelReply>;

export class ModelTimeoutError extends Error {
  constructor(ms: number) {
    super(`the model did not answer within ${ms} ms`);
    this.name = 'ModelTimeoutError';
  }
}

export interface GeminiOptions {
  apiKey: string;
  model: string;
  timeoutMs: number;
  fetchFn?: (url: string, init: RequestInit) => Promise<Response>;
  /** Retries of a "try again later" answer (HTTP 429, 500, 502, 503, 504). Default 2. */
  retries?: number;
  /** First wait before a retry, doubled each time, unless the provider sends Retry-After. Default 2000 ms. */
  retryBaseMs?: number;
}

// The provider's "try again later" answers. The load test of 2026-12-23 (load/RESULT.md) had 9 × 503 and
// 6 × 429 in 80 calls, each turned straight into unsure. Anything else (400, 403, 404) will not get better.
const RETRYABLE = new Set([429, 500, 502, 503, 504]);

interface GenerateContentResponse {
  responseId?: string;
  modelVersion?: string;
  candidates?: { content?: { parts?: { text?: string }[] } }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
}

const BASE_URL = 'https://generativelanguage.googleapis.com';

export function createGeminiClient(options: GeminiOptions): ModelClient {
  if (!options.apiKey) throw new Error('LLM_API_KEY is not set');
  const fetchFn = options.fetchFn ?? ((url: string, init: RequestInit) => fetch(url, init));
  const url = `${BASE_URL}/v1beta/models/${encodeURIComponent(options.model)}:generateContent`;

  const maxRetries = options.retries ?? 2;
  const baseMs = options.retryBaseMs ?? 2000;

  return async (prompt) => {
    const started = Date.now();
    // One timeout for the whole call, retries included: the review never waits longer than timeoutMs.
    // An explicit timer (not AbortSignal.timeout, whose timer is unref'd): the wait itself keeps the
    // process alive, and the timer is cleared as soon as the call ends.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    const signal = controller.signal;
    let body: GenerateContentResponse | undefined;
    let retries = 0;
    try {
      for (;;) {
        let res: Response;
        try {
          res = await fetchFn(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-goog-api-key': options.apiKey },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: prompt.system }] },
              contents: [{ role: 'user', parts: [{ text: prompt.user }] }],
              generationConfig: {
                ...(/^gemini-3/i.test(options.model) ? { thinkingConfig: { thinkingLevel: 'low' } } : {}),
                responseMimeType: 'application/json',
                responseJsonSchema: ANSWER_SCHEMA,
              },
            }),
            signal,
          });
        } catch {
          if (signal.aborted) throw new ModelTimeoutError(options.timeoutMs);
          // Never pass on a message we did not write, nor attach it as `cause` (console.error prints the
          // cause chain): it could carry request details.
          throw new Error('the model provider could not be reached');
        }
        if (res.ok) {
          body = (await res.json()) as GenerateContentResponse;
          break;
        }
        // Retry a "try again later" answer, but only if the wait still fits inside the timeout.
        const afterSec = Number(res.headers.get('retry-after'));
        const waitMs = afterSec > 0 ? afterSec * 1000 : baseMs * 2 ** retries;
        const left = options.timeoutMs - (Date.now() - started);
        if (!RETRYABLE.has(res.status) || retries >= maxRetries || waitMs >= left - 500) {
          throw new ProviderError(res.status);
        }
        await res.body?.cancel().catch(() => {});
        await new Promise((r) => setTimeout(r, waitMs));
        if (signal.aborted) throw new ModelTimeoutError(options.timeoutMs);
        retries++;
      }
    } catch (err) {
      if (signal.aborted && !(err instanceof ProviderError)) throw new ModelTimeoutError(options.timeoutMs);
      throw err;
    } finally {
      clearTimeout(timer);
    }
    const usage = body.usageMetadata ?? {};
    return {
      text: (body.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join(''),
      requestId: body.responseId ?? '',
      model: body.modelVersion ?? options.model,
      promptTokens: usage.promptTokenCount ?? 0,
      outputTokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
      ms: Date.now() - started,
      retries,
    };
  };
}

class ProviderError extends Error {
  constructor(status: number) {
    super(`the model provider answered HTTP ${status}`);
    this.name = 'ProviderError';
  }
}
