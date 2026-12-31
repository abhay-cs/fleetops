export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The JSON error body, when the server sent one (for errors that carry more than a message). */
    readonly body?: unknown,
  ) {
    super(message)
  }
}

type Params = Record<string, string | number | undefined | null>

export function withQuery(path: string, params?: Params): string {
  if (!params) return path
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') qs.set(k, String(v))
  const s = qs.toString()
  return s ? `${path}?${s}` : path
}

/** Statuses where retrying the same request cannot help. */
export function shouldRetry(failureCount: number, error: unknown, max = 3): boolean {
  // 408 = our own client timeout; retrying the same long upload only keeps the spinner spinning.
  if (error instanceof ApiError && [400, 401, 403, 404, 408, 409, 422].includes(error.status)) return false
  return failureCount < max
}

/** Default wait before a request is given up, so a stuck server never leaves a spinner (or a Save button) forever. */
export const DEFAULT_TIMEOUT_MS = 30_000
export const TIMEOUT_STATUS = 408

export async function api<T>(path: string, init?: RequestInit & { params?: Params; json?: unknown; timeoutMs?: number }): Promise<T> {
  const { params, json, timeoutMs = DEFAULT_TIMEOUT_MS, ...rest } = init ?? {}
  const timeout = AbortSignal.timeout(timeoutMs)
  const signal = rest.signal ? AbortSignal.any([rest.signal, timeout]) : timeout
  const send = async () => {
    try {
      return await fetch(withQuery(path, params), {
        ...rest,
        signal,
        headers: json !== undefined ? { 'Content-Type': 'application/json', ...rest.headers } : rest.headers,
        body: json !== undefined ? JSON.stringify(json) : rest.body,
      })
    } catch (err) {
      if (timeout.aborted) throw new ApiError('The server took too long to answer. Check your connection and try again.', TIMEOUT_STATUS)
      throw err
    }
  }
  const res = await send()
  if (!res.ok) {
    let message = `Request failed (${res.status})`
    let body: { error?: string } | undefined
    try {
      body = (await res.json()) as { error?: string }
      if (body.error) message = body.error
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(message, res.status, body)
  }
  return (await res.json()) as T
}
