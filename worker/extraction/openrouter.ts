// Thin OpenRouter chat-completions client for vision extraction. One request per document, JSON-only output.
// OpenRouter routes to the model named in EXTRACTION_MODEL (e.g. a Gemini vision model).

export class ExtractionError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message)
  }
}

export interface ModelImage {
  /** Raw image bytes plus mime type, sent as a data URL. */
  bytes: ArrayBuffer
  mime: string
}

export interface ModelCall {
  system: string
  user: string
  /** One photo (work orders). */
  image?: ModelImage
  /** Several photos in order, e.g. a trip envelope's front and back. Wins over `image` when both are given. */
  images?: ModelImage[]
  /** Model id for this call; defaults to EXTRACTION_MODEL, then DEFAULT_MODEL. */
  model?: string
  /** Give up on a hung provider after this long (default 3 minutes). */
  timeoutMs?: number
}

export interface ModelResult {
  /** Parsed JSON object the model returned. */
  json: unknown
  model: string
  /** What this call cost, in US dollars, as OpenRouter reports it (null when it does not). */
  costUsd: number | null
}

const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions'
// Chosen after the 2026-10 model comparison on real sheets (scripts/trip-spike.ts); override with EXTRACTION_MODEL.
export const DEFAULT_MODEL = 'openai/gpt-6.1-sol'
export const DEFAULT_TIMEOUT_MS = 180_000

function toBase64(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes)
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < view.length; i += chunk) bin += String.fromCharCode(...view.subarray(i, i + chunk))
  return btoa(bin)
}

/** Models often wrap JSON in ```json fences or add a sentence; take the outermost object. */
export function parseJsonLoose(text: string): unknown {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new ExtractionError('Model returned no JSON object', true)
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    throw new ExtractionError('Model returned malformed JSON', true)
  }
}

export async function callModel(
  env: Pick<Env, 'OPENROUTER_API_KEY' | 'EXTRACTION_MODEL'>,
  call: ModelCall,
  fetcher: typeof fetch = (input, init) => fetch(input, init),
): Promise<ModelResult> {
  if (!env.OPENROUTER_API_KEY) throw new ExtractionError('OPENROUTER_API_KEY is not set', false)
  const model = call.model || env.EXTRACTION_MODEL || DEFAULT_MODEL
  const images = call.images ?? (call.image ? [call.image] : [])
  if (!images.length) throw new ExtractionError('No photo to read', false)
  let res: Response
  try {
    res = await fetcher(ENDPOINT, {
      method: 'POST',
      // A provider that hangs or a dropped connection is worth another try; the queue backs off between attempts.
      signal: AbortSignal.timeout(call.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json',
        'X-Title': 'Fleet Ops',
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        response_format: { type: 'json_object' },
        usage: { include: true },
        messages: [
          { role: 'system', content: call.system },
          {
            role: 'user',
            content: [{ type: 'text', text: call.user }, ...images.map((img) => ({ type: 'image_url', image_url: { url: `data:${img.mime};base64,${toBase64(img.bytes)}` } }))],
          },
        ],
      }),
    })
  } catch {
    throw new ExtractionError('OpenRouter request failed or timed out', true)
  }
  if (!res.ok) {
    // 4xx other than rate limits won't improve on retry. Never echo the response body into logs (it can contain document text).
    throw new ExtractionError(`OpenRouter returned ${res.status}`, res.status === 429 || res.status >= 500)
  }
  let body: { choices?: { message?: { content?: string } }[]; model?: string; usage?: { cost?: number } }
  try {
    body = (await res.json()) as typeof body
  } catch {
    throw new ExtractionError('OpenRouter response was cut off or unreadable', true)
  }
  const content = body.choices?.[0]?.message?.content
  if (!content) throw new ExtractionError('OpenRouter returned no content', true)
  return { json: parseJsonLoose(content), model: body.model ?? model, costUsd: typeof body.usage?.cost === 'number' ? body.usage.cost : null }
}
