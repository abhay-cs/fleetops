import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import { TelegramApi, type TgUpdate } from '../../worker/telegram/api'
import { BTN, handleUpdate, MAX_BATCH } from '../../worker/telegram/bot'
import worker from '../../worker/index'

const ADMIN = 111
const CHAT = 111

interface Sent {
  method: string
  body: Record<string, unknown>
}

/** Fake Bot API: records every call, hands out message ids, serves 3-byte "photos". */
function fakeTelegram() {
  const sent: Sent[] = []
  let nextId = 1000
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    // Each photo's bytes differ (the file path), so the exact-duplicate check only fires on a real repeat.
    if (url.includes('/file/bot')) return new Response(new TextEncoder().encode(url.split('/file/bot')[1]))
    const method = url.split('/').pop()!
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    sent.push({ method, body })
    const result = method === 'getFile' ? { file_path: `photos/${String(body.file_id)}.jpg`, file_size: 3 } : { message_id: ++nextId }
    return Response.json({ ok: true, result })
  }) as typeof fetch
  return { tg: new TelegramApi('test-token', fetcher), sent, texts: () => sent.filter((s) => s.method === 'sendMessage').map((s) => String(s.body.text)) }
}

/** Queue stand-in: the real consumer would call the model, which these tests don't. */
function fakeQueue() {
  const messages: unknown[] = []
  return {
    messages,
    queue: { send: async (m: unknown) => void messages.push(m), sendBatch: async (ms: { body: unknown }[]) => void messages.push(...ms.map((m) => m.body)) } as unknown as Queue,
  }
}

let updateId = 1
let messageId = 1
const text = (t: string, from = ADMIN): TgUpdate => ({ update_id: updateId++, message: { message_id: messageId++, chat: { id: from, type: 'private' }, from: { id: from, first_name: 'Ops' }, text: t } })
const photo = (fileId: string, album?: string): TgUpdate => ({
  update_id: updateId++,
  message: {
    message_id: messageId++,
    media_group_id: album,
    chat: { id: CHAT, type: 'private' },
    from: { id: ADMIN, first_name: 'Ops' },
    photo: [
      { file_id: `${fileId}-small`, file_unique_id: `${fileId}-s`, width: 90, height: 120 },
      { file_id: fileId, file_unique_id: fileId, width: 1280, height: 1706 },
    ],
  },
})
const tap = (data: string, msgId: number): TgUpdate => ({ update_id: updateId++, callback_query: { id: `cb${updateId}`, from: { id: ADMIN }, data, message: { message_id: msgId, chat: { id: CHAT } } } })

let q: ReturnType<typeof fakeQueue>
let botEnv: Env

beforeEach(async () => {
  q = fakeQueue()
  botEnv = { ...env, TELEGRAM_ALLOWED_USERS: `${ADMIN}, 222`, APP_URL: 'https://fleet.test', EXTRACTION_QUEUE: q.queue } as Env
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM telegram_sessions`),
    env.DB.prepare(`DELETE FROM telegram_updates`),
    env.DB.prepare(`DELETE FROM document_pages`),
    env.DB.prepare(`DELETE FROM documents`),
    env.DB.prepare(`DELETE FROM capture_batches`),
  ])
})

const docs = () => env.DB.prepare(`SELECT id, doc_type AS type, status, batch_id AS batchId, source_channel AS channel, submitted_by AS who FROM documents ORDER BY created_at`).all<Record<string, string>>().then((r) => r.results)
const session = () => env.DB.prepare(`SELECT * FROM telegram_sessions WHERE chat_id = ?`).bind(CHAT).first<Record<string, unknown>>()
const lastPrompt = async () => (await session())!.prompt_message_id as number

describe('capture bot: access', () => {
  it('tells a stranger their id and stores nothing', async () => {
    const t = fakeTelegram()
    await handleUpdate(botEnv, t.tg, text(BTN.workOrders, 999))
    expect(t.texts()[0]).toContain('<code>999</code>')
    expect(await docs()).toHaveLength(0)
    expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM telegram_sessions`).first()).toEqual({ n: 0 })
  })
})

describe('capture bot: work orders', () => {
  it('turns an album into one queued document per photo and edits one progress message', async () => {
    const t = fakeTelegram()
    await handleUpdate(botEnv, t.tg, text(BTN.workOrders))
    for (let i = 0; i < 10; i++) await handleUpdate(botEnv, t.tg, photo(`wo${i}`, 'album-1'))

    const rows = await docs()
    expect(rows).toHaveLength(10)
    expect(new Set(rows.map((r) => r.batchId)).size).toBe(1)
    expect(rows.every((r) => r.type === 'work_order' && r.status === 'received' && r.channel === 'telegram' && r.who === 'telegram:Ops')).toBe(true)
    expect(q.messages).toHaveLength(10)
    // the largest size of each photo was downloaded
    expect(t.sent.filter((s) => s.method === 'getFile').map((s) => s.body.file_id)).toContain('wo0')

    // two messages when the batch opens (instructions + progress), then edits only: no message per photo
    expect(t.sent.filter((s) => s.method === 'sendMessage')).toHaveLength(2)
    const edits = t.sent.filter((s) => s.method === 'editMessageText')
    expect(edits).toHaveLength(10)
    expect(String(edits.at(-1)!.body.text)).toContain('10 received')
    expect(String(edits.at(-1)!.body.text)).toContain('10 reading')
  })

  it(`stops a batch at ${MAX_BATCH} photos`, async () => {
    const t = fakeTelegram()
    await handleUpdate(botEnv, t.tg, text(BTN.workOrders))
    const batchId = (await session())!.batch_id as string
    await env.DB.batch(
      Array.from({ length: MAX_BATCH }, (_, i) =>
        env.DB.prepare(`INSERT INTO documents (id, doc_type, source_channel, status, batch_id) VALUES (?, 'work_order', 'telegram', 'needs_review', ?)`).bind(`seed${i}`, batchId),
      ),
    )
    await handleUpdate(botEnv, t.tg, photo('one-too-many'))
    expect(await docs()).toHaveLength(MAX_BATCH)
    expect(t.texts().at(-1)).toContain('batch is full')
  })

  it('Done closes the batch with a summary', async () => {
    const t = fakeTelegram()
    await handleUpdate(botEnv, t.tg, text(BTN.workOrders))
    await handleUpdate(botEnv, t.tg, photo('a'))
    await handleUpdate(botEnv, t.tg, photo('b'))
    await handleUpdate(botEnv, t.tg, text(BTN.done))
    expect(t.texts().at(-1)).toContain('<b>2</b> work orders')
    expect((await session())!.mode).toBe('idle')
    expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM capture_batches WHERE closed_at IS NOT NULL`).first()).toEqual({ n: 1 })
  })

  it('asks what a photo is when no mode is chosen', async () => {
    const t = fakeTelegram()
    await handleUpdate(botEnv, t.tg, photo('stray'))
    expect(await docs()).toHaveLength(0)
    expect(t.texts()[0]).toContain('first')
  })
})

describe('capture bot: the same photo twice', () => {
  it('replies "already received" and stores nothing new, without downloading again', async () => {
    const t = fakeTelegram()
    await handleUpdate(botEnv, t.tg, text(BTN.workOrders))
    await handleUpdate(botEnv, t.tg, photo('wo-same'))
    const downloads = t.sent.filter((s) => s.method === 'getFile').length
    await handleUpdate(botEnv, t.tg, photo('wo-same'))
    expect(await docs()).toHaveLength(1)
    expect(t.sent.filter((s) => s.method === 'getFile')).toHaveLength(downloads)
    expect(t.texts().at(-1)).toContain('Already received')
  })
})

describe('capture bot: trip sheets', () => {
  it('front, then back, then confirm makes one two-page document', async () => {
    const t = fakeTelegram()
    await handleUpdate(botEnv, t.tg, text(BTN.tripSheet))
    expect(t.texts().at(-1)).toContain('FRONT')
    await handleUpdate(botEnv, t.tg, photo('front-1'))
    expect(t.texts().at(-1)).toContain('BACK')
    await handleUpdate(botEnv, t.tg, photo('back-1'))
    // both sides shown back before anything is queued
    const album = t.sent.find((s) => s.method === 'sendMediaGroup')!
    expect((album.body.media as { media: string }[]).map((m) => m.media)).toEqual(['front-1', 'back-1'])
    expect(await docs()).toHaveLength(0)

    await handleUpdate(botEnv, t.tg, tap('trip:submit', await lastPrompt()))
    const rows = await docs()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ type: 'trip_sheet', status: 'received' })
    const { results: pages } = await env.DB.prepare(`SELECT page_no AS n, side, r2_key AS k FROM document_pages WHERE document_id = ? ORDER BY page_no`).bind(rows[0]!.id).all<{ n: number; side: string; k: string }>()
    expect(pages.map((p) => p.side)).toEqual(['front', 'back'])
    for (const p of pages) expect(await env.FILES.head(p.k)).not.toBeNull()
    // one message for the envelope, however many photos: the extractor reads both sides in a single call
    expect(q.messages).toEqual([{ documentId: rows[0]!.id }])
    expect((await session())!.mode).toBe('trip_front')
  })

  it('an album of two fills front then back', async () => {
    const t = fakeTelegram()
    await handleUpdate(botEnv, t.tg, text(BTN.tripSheet))
    await handleUpdate(botEnv, t.tg, photo('f', 'alb'))
    await handleUpdate(botEnv, t.tg, photo('b', 'alb'))
    expect((await session())!).toMatchObject({ mode: 'trip_confirm', front_file_id: 'f', back_file_id: 'b' })
    // a third photo doesn't sneak in as another page
    await handleUpdate(botEnv, t.tg, photo('extra', 'alb'))
    expect((await session())!).toMatchObject({ mode: 'trip_confirm', front_file_id: 'f', back_file_id: 'b' })
    expect(t.texts().at(-1)).toContain('already have both sides')
  })

  it('retake replaces one side and asks again', async () => {
    const t = fakeTelegram()
    await handleUpdate(botEnv, t.tg, text(BTN.tripSheet))
    await handleUpdate(botEnv, t.tg, photo('f1'))
    await handleUpdate(botEnv, t.tg, photo('b1'))
    const oldFront = (await session())!.front_key as string
    const firstCheck = await lastPrompt()
    await handleUpdate(botEnv, t.tg, tap('trip:front', firstCheck))
    await handleUpdate(botEnv, t.tg, photo('f2'))
    expect((await session())!).toMatchObject({ mode: 'trip_confirm', front_file_id: 'f2', back_file_id: 'b1' })
    expect(await env.FILES.head(oldFront)).toBeNull()
    // Submit on the first, replaced check does nothing
    await handleUpdate(botEnv, t.tg, tap('trip:submit', firstCheck))
    expect(await docs()).toHaveLength(0)
    await handleUpdate(botEnv, t.tg, tap('trip:submit', await lastPrompt()))
    expect(await docs()).toHaveLength(1)
  })

  it('never drops a half-sent trip sheet silently', async () => {
    const t = fakeTelegram()
    await handleUpdate(botEnv, t.tg, text(BTN.tripSheet))
    await handleUpdate(botEnv, t.tg, photo('only-front'))
    await handleUpdate(botEnv, t.tg, text(BTN.done))
    expect(t.texts().at(-1)).toContain('not the other side')
    await handleUpdate(botEnv, t.tg, text(BTN.workOrders))
    expect(t.texts().at(-1)).toContain("isn't submitted")
    expect((await session())!.front_file_id).toBe('only-front')
    // discard is an explicit choice
    await handleUpdate(botEnv, t.tg, tap('trip:discard', 1))
    expect((await session())!).toMatchObject({ mode: 'idle', front_key: null })
  })

  it('cancel deletes the saved sides', async () => {
    const t = fakeTelegram()
    await handleUpdate(botEnv, t.tg, text(BTN.tripSheet))
    await handleUpdate(botEnv, t.tg, photo('f'))
    await handleUpdate(botEnv, t.tg, photo('b'))
    const keys = [(await session())!.front_key as string, (await session())!.back_key as string]
    await handleUpdate(botEnv, t.tg, tap('trip:cancel', await lastPrompt()))
    for (const k of keys) expect(await env.FILES.head(k)).toBeNull()
    expect(await docs()).toHaveLength(0)
  })
})

describe('telegram webhook', () => {
  async function post(body: unknown, secret = 'hook-secret') {
    const ctx = createExecutionContext()
    const res = await worker.fetch(
      new Request('https://fleet.test/api/telegram/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': secret },
        body: JSON.stringify(body),
      }) as Request<unknown, IncomingRequestCfProperties>,
      // Not development: proves the route skips Cloudflare Access and relies on the secret instead.
      { ...botEnv, ENVIRONMENT: 'production', TELEGRAM_BOT_TOKEN: 'test-token', TELEGRAM_WEBHOOK_SECRET: 'hook-secret' },
      ctx,
    )
    await waitOnExecutionContext(ctx)
    return res
  }

  it('rejects a wrong secret', async () => {
    expect((await post({ update_id: 1 }, 'nope')).status).toBe(401)
  })

  it('handles each update once, however often Telegram re-sends it', async () => {
    expect(await (await post({ update_id: 42 })).json()).toEqual({ ok: true })
    expect(await (await post({ update_id: 42 })).json()).toEqual({ ok: true, duplicate: true })
  })
})
