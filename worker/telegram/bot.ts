// The admin capture bot. One chat = one session row (telegram_sessions). Telegram delivers this bot's updates one at a
// time (setWebhook max_connections: 1, see scripts/telegram-setup.ts), so the session never races with itself.
//
//   📄 Work orders  -> a batch: every photo is one work order, queued for reading; one progress message edited in place
//   🚚 Trip sheet   -> FRONT, then BACK, then a Submit / Retake / Cancel check; Submit queues one two-page document
//   📊 Status       -> what's waiting in the review queue
//   ✅ Done         -> closes the batch (a trip sheet that isn't submitted is never dropped silently)
import { DuplicatePhotoError, findSamePhoto, PHOTO_MIMES, storeDocument } from '../capture/store'
import { uuidv7 } from '../lib/ids'
import { senderName, type InlineButton, type ReplyMarkup, type TelegramApi, type TgCallbackQuery, type TgMessage, type TgUpdate } from './api'

export const MAX_BATCH = 50

export const BTN = { workOrders: '📄 Work orders', tripSheet: '🚚 Trip sheet', status: '📊 Status', done: '✅ Done' } as const

const MENU: ReplyMarkup = {
  keyboard: [[{ text: BTN.workOrders }, { text: BTN.tripSheet }], [{ text: BTN.status }, { text: BTN.done }]],
  resize_keyboard: true,
  is_persistent: true,
}

type Mode = 'idle' | 'work_order' | 'trip_front' | 'trip_back' | 'trip_confirm' | 'retake_front' | 'retake_back'

export interface Session {
  chat_id: number
  user_id: number | null
  mode: Mode
  batch_id: string | null
  front_key: string | null
  front_mime: string | null
  front_file_id: string | null
  back_key: string | null
  back_mime: string | null
  back_file_id: string | null
  front_file_unique_id: string | null
  back_file_unique_id: string | null
  prompt_message_id: number | null
}

interface Ctx {
  env: Env
  tg: TelegramApi
  chatId: number
  userName: string
  s: Session
}

export function allowedUsers(env: Env): Set<number> {
  return new Set(
    (env.TELEGRAM_ALLOWED_USERS ?? '')
      .split(/[,\s]+/)
      .map((x) => Number(x))
      .filter((n) => Number.isInteger(n) && n > 0),
  )
}

// ---------------------------------------------------------------- session

async function loadSession(db: D1Database, chatId: number, userId: number): Promise<Session> {
  const row = await db.prepare(`SELECT * FROM telegram_sessions WHERE chat_id = ?`).bind(chatId).first<Session>()
  return (
    row ?? {
      chat_id: chatId,
      user_id: userId,
      mode: 'idle',
      batch_id: null,
      front_key: null,
      front_mime: null,
      front_file_id: null,
      back_key: null,
      back_mime: null,
      back_file_id: null,
      front_file_unique_id: null,
      back_file_unique_id: null,
      prompt_message_id: null,
    }
  )
}

async function saveSession(db: D1Database, s: Session) {
  await db
    .prepare(
      `INSERT INTO telegram_sessions (chat_id, user_id, mode, batch_id, front_key, front_mime, front_file_id, back_key, back_mime, back_file_id, front_file_unique_id, back_file_unique_id, prompt_message_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT (chat_id) DO UPDATE SET user_id = excluded.user_id, mode = excluded.mode, batch_id = excluded.batch_id,
         front_key = excluded.front_key, front_mime = excluded.front_mime, front_file_id = excluded.front_file_id,
         back_key = excluded.back_key, back_mime = excluded.back_mime, back_file_id = excluded.back_file_id,
         front_file_unique_id = excluded.front_file_unique_id, back_file_unique_id = excluded.back_file_unique_id,
         prompt_message_id = excluded.prompt_message_id, updated_at = excluded.updated_at`,
    )
    .bind(s.chat_id, s.user_id, s.mode, s.batch_id, s.front_key, s.front_mime, s.front_file_id, s.back_key, s.back_mime, s.back_file_id, s.front_file_unique_id, s.back_file_unique_id, s.prompt_message_id)
    .run()
}

const hasTripPages = (s: Session) => s.front_key != null || s.back_key != null

async function clearTripPages(env: Env, s: Session, deletePhotos: boolean) {
  if (deletePhotos) for (const k of [s.front_key, s.back_key]) if (k) await env.FILES.delete(k)
  Object.assign(s, { front_key: null, front_mime: null, front_file_id: null, back_key: null, back_mime: null, back_file_id: null, front_file_unique_id: null, back_file_unique_id: null, prompt_message_id: null })
}

// ---------------------------------------------------------------- batches

async function openBatch(c: Ctx, docType: 'work_order' | 'trip_sheet'): Promise<string> {
  const id = uuidv7()
  await c.env.DB.prepare(`INSERT INTO capture_batches (id, doc_type, channel, started_by, telegram_chat_id) VALUES (?, ?, 'telegram', ?, ?)`)
    .bind(id, docType, c.userName, c.chatId)
    .run()
  return id
}

async function closeBatch(env: Env, batchId: string | null) {
  if (batchId) await env.DB.prepare(`UPDATE capture_batches SET closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND closed_at IS NULL`).bind(batchId).run()
}

interface BatchCounts {
  total: number
  reading: number
  read: number
  failed: number
  /** Kept but not read: the month's scan limit was reached. */
  held: number
}

async function batchCounts(db: D1Database, batchId: string): Promise<BatchCounts> {
  const r = await db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(status IN ('received', 'extracting') AND held_reason IS NULL) AS reading,
              SUM(status IN ('needs_review', 'approved')) AS read,
              SUM(status = 'failed') AS failed,
              SUM(held_reason IS NOT NULL) AS held
         FROM documents WHERE batch_id = ?`,
    )
    .bind(batchId)
    .first<BatchCounts>()
  return { total: r?.total ?? 0, reading: r?.reading ?? 0, read: r?.read ?? 0, failed: r?.failed ?? 0, held: r?.held ?? 0 }
}

const clock = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Winnipeg', hour: '2-digit', minute: '2-digit', hour12: false })
const reviewLink = (env: Env) => `<a href="${env.APP_URL}/review">Open the review queue</a>`

export function progressText(env: Env, b: { startedAt: string; closedAt: string | null }, n: BatchCounts): string {
  const parts = [`${n.total} received`]
  if (n.read) parts.push(`${n.read} read ✓`)
  if (n.reading) parts.push(`${n.reading} reading…`)
  if (n.failed) parts.push(`${n.failed} couldn't read ✗`)
  if (n.held) parts.push(`${n.held} saved, not read (monthly limit reached)`)
  const head = `📄 <b>Work orders</b> · started ${clock.format(new Date(b.startedAt))}${b.closedAt ? ' · closed' : ''}`
  const tail = n.read ? `\n${reviewLink(env)}` : n.total === 0 ? '\nSend the photos, one work order per photo.' : ''
  return `${head}\n${parts.join(' · ')}${tail}`
}

/** Edits the batch's progress message. Called after each photo and after each extraction finishes. */
export async function refreshProgress(env: Env, tg: TelegramApi, batchId: string) {
  const b = await env.DB.prepare(`SELECT telegram_chat_id AS chatId, status_message_id AS messageId, started_at AS startedAt, closed_at AS closedAt FROM capture_batches WHERE id = ?`)
    .bind(batchId)
    .first<{ chatId: number | null; messageId: number | null; startedAt: string; closedAt: string | null }>()
  if (!b?.chatId || !b.messageId) return
  await tg.editMessageText(b.chatId, b.messageId, progressText(env, b, await batchCounts(env.DB, batchId)))
}

// ---------------------------------------------------------------- prompts

const say = (c: Ctx, text: string, extra: Parameters<TelegramApi['sendMessage']>[2] = {}) => c.tg.sendMessage(c.chatId, text, extra)

const confirmButtons: InlineButton[][] = [
  [{ text: '✅ Submit', callback_data: 'trip:submit' }],
  [
    { text: '↺ Retake front', callback_data: 'trip:front' },
    { text: '↺ Retake back', callback_data: 'trip:back' },
  ],
  [{ text: '✖ Cancel', callback_data: 'trip:cancel' }],
]

async function promptTripStep(c: Ctx) {
  switch (c.s.mode) {
    case 'trip_front':
    case 'retake_front':
      await say(c, `Send the <b>FRONT</b> of the trip sheet (the side with TRIP # at the top right).`, { reply_markup: MENU })
      return
    case 'trip_back':
    case 'retake_back':
      await say(c, `Now send the <b>BACK</b> (stops, trailers and expenses).`, { reply_markup: MENU })
      return
    case 'trip_confirm':
      await sendConfirm(c)
      return
  }
}

async function sendConfirm(c: Ctx) {
  const { front_file_id: f, back_file_id: b } = c.s
  // Show both sides back so a swapped or wrong photo is caught before it is queued. Only works for photos sent as photos.
  if (f && b) await c.tg.sendMediaGroup(c.chatId, [{ fileId: f, caption: 'FRONT' }, { fileId: b, caption: 'BACK' }]).catch(() => undefined)
  const msg = await say(c, `Is this <b>one trip sheet</b>, front and back?`, { reply_markup: { inline_keyboard: confirmButtons } })
  c.s.prompt_message_id = msg.message_id
}

async function sendMenu(c: Ctx, text: string) {
  await say(c, text, { reply_markup: MENU })
}

// ---------------------------------------------------------------- commands

async function startWorkOrders(c: Ctx) {
  if (hasTripPages(c.s)) {
    await say(c, `You have a trip sheet that isn't submitted yet. Finish it, or discard it first.`, {
      reply_markup: { inline_keyboard: [[{ text: 'Keep going', callback_data: 'trip:keep' }, { text: 'Discard it', callback_data: 'trip:discard' }]] },
    })
    return
  }
  if (c.s.mode === 'work_order' && c.s.batch_id) {
    await say(c, `Still in the same batch. Keep sending work order photos, then tap ${BTN.done}.`)
    return
  }
  await closeBatch(c.env, c.s.batch_id)
  const batchId = await openBatch(c, 'work_order')
  await sendMenu(c, `📄 Send the work order photos: <b>one work order per photo</b>, up to 10 per album, as many albums as you like (max ${MAX_BATCH}). Tap ${BTN.done} when finished.`)
  const b = await c.env.DB.prepare(`SELECT started_at AS startedAt FROM capture_batches WHERE id = ?`).bind(batchId).first<{ startedAt: string }>()
  const progress = await say(c, progressText(c.env, { startedAt: b!.startedAt, closedAt: null }, { total: 0, reading: 0, read: 0, failed: 0, held: 0 }))
  await c.env.DB.prepare(`UPDATE capture_batches SET status_message_id = ? WHERE id = ?`).bind(progress.message_id, batchId).run()
  Object.assign(c.s, { mode: 'work_order', batch_id: batchId })
}

async function startTripSheets(c: Ctx) {
  if (c.s.mode === 'work_order') await finishWorkOrders(c, false)
  if (!c.s.mode.startsWith('trip') && !c.s.mode.startsWith('retake')) {
    c.s.batch_id = await openBatch(c, 'trip_sheet')
    c.s.mode = 'trip_front'
  }
  await promptTripStep(c)
}

async function finishWorkOrders(c: Ctx, announce: boolean) {
  const batchId = c.s.batch_id
  await closeBatch(c.env, batchId)
  Object.assign(c.s, { mode: 'idle', batch_id: null })
  if (!batchId) return
  await refreshProgress(c.env, c.tg, batchId).catch(() => undefined)
  if (!announce) return
  const n = await batchCounts(c.env.DB, batchId)
  await sendMenu(
    c,
    n.total
      ? `Batch closed: <b>${n.total}</b> work order${n.total === 1 ? '' : 's'}.${n.reading ? ` ${n.reading} still being read; the progress message above keeps updating.` : ''}\n${reviewLink(c.env)}`
      : `Batch closed. No photos were sent.`,
  )
}

async function done(c: Ctx) {
  if (c.s.mode === 'work_order') return finishWorkOrders(c, true)
  if (hasTripPages(c.s)) {
    const complete = c.s.front_key && c.s.back_key
    const msg = await say(c, complete ? `This trip sheet isn't submitted yet.` : `You sent the ${c.s.front_key ? 'front' : 'back'} of a trip sheet but not the other side.`, {
      reply_markup: {
        inline_keyboard: [
          complete ? [{ text: '✅ Submit it', callback_data: 'trip:submit' }] : [{ text: 'Keep going', callback_data: 'trip:keep' }],
          [{ text: 'Discard it', callback_data: 'trip:discard' }],
        ],
      },
    })
    c.s.prompt_message_id = msg.message_id
    return
  }
  if (c.s.mode !== 'idle') {
    const n = c.s.batch_id ? (await batchCounts(c.env.DB, c.s.batch_id)).total : 0
    await closeBatch(c.env, c.s.batch_id)
    Object.assign(c.s, { mode: 'idle', batch_id: null })
    await sendMenu(c, n ? `Done: <b>${n}</b> trip sheet${n === 1 ? '' : 's'} queued for review.\n${reviewLink(c.env)}` : `Done.`)
    return
  }
  await sendMenu(c, `Nothing open. Choose what to send.`)
}

async function status(c: Ctx) {
  const { results } = await c.env.DB.prepare(
    `SELECT doc_type AS t, status AS s, COUNT(*) AS n FROM documents
      WHERE status IN ('received', 'extracting', 'needs_review') OR (status = 'failed' AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days'))
      GROUP BY doc_type, status`,
  ).all<{ t: string; s: string; n: number }>()
  const n = (t: string, ...ss: string[]) => results.filter((r) => r.t === t && ss.includes(r.s)).reduce((a, r) => a + r.n, 0)
  const lines = [
    `📊 <b>Review queue</b>`,
    `Work orders: ${n('work_order', 'needs_review')} to review${n('work_order', 'received', 'extracting') ? ` · ${n('work_order', 'received', 'extracting')} being read` : ''}`,
    `Trip sheets: ${n('trip_sheet', 'needs_review')} to review${n('trip_sheet', 'received', 'extracting') ? ` · ${n('trip_sheet', 'received', 'extracting')} waiting to be read` : ''}`,
  ]
  const failed = results.filter((r) => r.s === 'failed').reduce((a, r) => a + r.n, 0)
  if (failed) lines.push(`Couldn't read (last 7 days): ${failed}`)
  if (hasTripPages(c.s)) lines.push(`\nYou have a trip sheet in progress.`)
  lines.push(reviewLink(c.env))
  await say(c, lines.join('\n'))
}

// ---------------------------------------------------------------- photos

const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Winnipeg', month: 'short', day: 'numeric' })
const alreadyReceived = (at: string) => `Already received on ${dayFmt.format(new Date(at))}. The same photo isn't read twice.`

function photoOf(m: TgMessage): { fileId: string; uniqueId: string; mime: string; asPhoto: boolean } | null {
  if (m.photo?.length) {
    const p = m.photo.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a))
    return { fileId: p.file_id, uniqueId: p.file_unique_id, mime: 'image/jpeg', asPhoto: true }
  }
  if (m.document && PHOTO_MIMES.includes(m.document.mime_type ?? '')) {
    return { fileId: m.document.file_id, uniqueId: m.document.file_unique_id, mime: m.document.mime_type!, asPhoto: false }
  }
  return null
}

async function onPhoto(c: Ctx, m: TgMessage, photo: NonNullable<ReturnType<typeof photoOf>>) {
  if (c.s.mode === 'idle') {
    await sendMenu(c, `Tap ${BTN.workOrders} or ${BTN.tripSheet} first, then send the photo again.`)
    return
  }
  if (c.s.mode === 'trip_confirm') {
    await say(c, `I already have both sides of this trip sheet. Tap Submit, or Retake to replace a side.`, { reply_to_message_id: m.message_id })
    return
  }

  // The same photo again (a forward, or tapping send twice): Telegram's file id says so before anything is downloaded.
  const seen = await findSamePhoto(c.env.DB, { telegramFileUniqueId: photo.uniqueId })
  if (seen) {
    await say(c, alreadyReceived(seen.createdAt), { reply_to_message_id: m.message_id })
    return
  }

  if (c.s.mode === 'work_order') {
    const n = c.s.batch_id ? (await batchCounts(c.env.DB, c.s.batch_id)).total : 0
    if (n >= MAX_BATCH) {
      await say(c, `This batch is full (${MAX_BATCH} photos). Tap ${BTN.done}, then ${BTN.workOrders} to start a new one, and send this photo again.`, { reply_to_message_id: m.message_id })
      return
    }
    const bytes = await c.tg.download(photo.fileId)
    try {
      const stored = await storeDocument(c.env, {
        docType: 'work_order',
        channel: 'telegram',
        pages: [{ bytes, mime: photo.mime, telegramFileUniqueId: photo.uniqueId }],
        submittedBy: c.userName,
        batchId: c.s.batch_id,
        telegram: { chatId: c.chatId, messageId: m.message_id },
      })
      // Say it once per batch, on the first held photo; the progress message keeps the count.
      if (stored.held && c.s.batch_id && (await batchCounts(c.env.DB, c.s.batch_id)).held === 1)
        await say(c, `This month's work order scans are used up. Photos are still saved and wait in the review queue; they'll be read when the month resets, or can be typed in.`)
    } catch (err) {
      if (!(err instanceof DuplicatePhotoError)) throw err
      await say(c, alreadyReceived(err.receivedAt), { reply_to_message_id: m.message_id })
      return
    }
    if (c.s.batch_id) await refreshProgress(c.env, c.tg, c.s.batch_id).catch(() => undefined)
    return
  }

  // Trip sheet sides wait in R2 until Submit turns them into one document.
  const key = `telegram/${uuidv7()}`
  await c.env.FILES.put(key, await c.tg.download(photo.fileId), { httpMetadata: { contentType: photo.mime } })
  const fileId = photo.asPhoto ? photo.fileId : null
  const front = c.s.mode === 'trip_front' || c.s.mode === 'retake_front'
  if (front) {
    if (c.s.front_key) await c.env.FILES.delete(c.s.front_key)
    Object.assign(c.s, { front_key: key, front_mime: photo.mime, front_file_id: fileId, front_file_unique_id: photo.uniqueId })
  } else {
    if (c.s.back_key) await c.env.FILES.delete(c.s.back_key)
    Object.assign(c.s, { back_key: key, back_mime: photo.mime, back_file_id: fileId, back_file_unique_id: photo.uniqueId })
  }
  if (c.s.mode === 'trip_front') {
    c.s.mode = 'trip_back'
    await say(c, `Front saved ✓\nNow send the <b>BACK</b>.`)
    return
  }
  c.s.mode = 'trip_confirm'
  await sendConfirm(c)
}

// ---------------------------------------------------------------- buttons

async function onCallback(c: Ctx, q: TgCallbackQuery) {
  const answer = (text?: string) => c.tg.answerCallbackQuery(q.id, text).catch(() => undefined)
  const msgId = q.message?.message_id
  const fromPrompt = msgId != null && msgId === c.s.prompt_message_id
  const closePrompt = async (text: string) => {
    if (msgId != null) await c.tg.editMessageText(c.chatId, msgId, text).catch(() => undefined)
  }

  switch (q.data) {
    case 'trip:submit': {
      // Only the latest check message (or the Done prompt) can submit; buttons on older messages do nothing.
      if (!fromPrompt || !c.s.front_key || !c.s.back_key) {
        await answer('That check was already handled')
        return
      }
      let held = false
      try {
        held = (
          await storeDocument(c.env, {
            docType: 'trip_sheet',
            channel: 'telegram',
            pages: [
              { r2Key: c.s.front_key, mime: c.s.front_mime ?? 'image/jpeg', side: 'front', telegramFileUniqueId: c.s.front_file_unique_id ?? undefined },
              { r2Key: c.s.back_key, mime: c.s.back_mime ?? 'image/jpeg', side: 'back', telegramFileUniqueId: c.s.back_file_unique_id ?? undefined },
            ],
            submittedBy: c.userName,
            batchId: c.s.batch_id,
            telegram: { chatId: c.chatId, messageId: msgId ?? 0 },
          })
        ).held
      } catch (err) {
        if (!(err instanceof DuplicatePhotoError)) throw err
        await clearTripPages(c.env, c.s, true)
        c.s.mode = 'trip_front'
        await closePrompt(`✖ ${alreadyReceived(err.receivedAt)}`)
        await answer('Already received')
        await say(c, `Send the next <b>FRONT</b>, or tap ${BTN.done}.`)
        return
      }
      await clearTripPages(c.env, c.s, false)
      const n = c.s.batch_id ? (await batchCounts(c.env.DB, c.s.batch_id)).total : 1
      c.s.mode = 'trip_front'
      await closePrompt(held ? `✅ Trip sheet saved (${n} this session). This month's trip sheet scans are used up, so it waits in the review queue to be typed in or read next month.` : `✅ Trip sheet queued for review (${n} this session).`)
      await answer('Queued')
      await say(c, `Send the next <b>FRONT</b>, or tap ${BTN.done}.`)
      return
    }
    case 'trip:front':
    case 'trip:back': {
      if (!fromPrompt) {
        await answer('That check was already handled')
        return
      }
      c.s.mode = q.data === 'trip:front' ? 'retake_front' : 'retake_back'
      c.s.prompt_message_id = null
      await closePrompt(`↺ Retaking the ${q.data === 'trip:front' ? 'front' : 'back'}…`)
      await answer()
      await promptTripStep(c)
      return
    }
    case 'trip:cancel': {
      if (!fromPrompt) {
        await answer('That check was already handled')
        return
      }
      await clearTripPages(c.env, c.s, true)
      c.s.mode = 'trip_front'
      await closePrompt(`✖ Trip sheet cancelled.`)
      await answer()
      await say(c, `Send the next <b>FRONT</b>, or tap ${BTN.done}.`)
      return
    }
    case 'trip:discard': {
      await clearTripPages(c.env, c.s, true)
      await closeBatch(c.env, c.s.batch_id)
      Object.assign(c.s, { mode: 'idle', batch_id: null })
      await closePrompt(`Trip sheet discarded.`)
      await answer()
      await sendMenu(c, `Choose what to send.`)
      return
    }
    case 'trip:keep': {
      await closePrompt(`Continuing the trip sheet.`)
      await answer()
      await promptTripStep(c)
      return
    }
    default:
      await answer()
  }
}

// ---------------------------------------------------------------- entry

async function onText(c: Ctx, text: string) {
  const t = text.trim()
  if (t === BTN.workOrders || t === '/workorders') return startWorkOrders(c)
  if (t === BTN.tripSheet || t === '/tripsheet') return startTripSheets(c)
  if (t === BTN.status || t === '/status') return status(c)
  if (t === BTN.done || t === '/done') return done(c)
  if (t === '/start' || t === '/help' || t === '/menu') {
    const waiting = hasTripPages(c.s) ? `\n\nYou have a trip sheet in progress.` : ''
    await sendMenu(
      c,
      `Fleet Ops capture.\n\n${BTN.workOrders}: send work order photos, one per order, as many as you need.\n${BTN.tripSheet}: send the front, then the back, then check and submit.\n\nEverything goes to the review queue; nothing is saved as final until someone approves it.${waiting}`,
    )
    if (waiting) await promptTripStep(c)
    return
  }
  if (c.s.mode === 'work_order') return say(c, `Send work order photos, or tap ${BTN.done}.`)
  if (c.s.mode !== 'idle') return promptTripStep(c)
  return sendMenu(c, `Choose what to send.`)
}

export async function handleUpdate(env: Env, tg: TelegramApi, update: TgUpdate): Promise<void> {
  const from = update.message?.from ?? update.callback_query?.from
  const chatId = update.message?.chat.id ?? update.callback_query?.message?.chat.id
  if (!from || chatId == null) return
  if (update.message && update.message.chat.type !== 'private') return // the bot is for one-to-one use only

  if (!allowedUsers(env).has(from.id)) {
    console.warn(JSON.stringify({ route: 'telegram', rejected: 'user not allowed', userId: from.id }))
    if (update.callback_query) await tg.answerCallbackQuery(update.callback_query.id).catch(() => undefined)
    else await tg.sendMessage(chatId, `This bot is private. Your Telegram id is <code>${from.id}</code>. Send it to the Fleet Ops admin to get access.`)
    return
  }

  const c: Ctx = { env, tg, chatId, userName: `telegram:${senderName(from)}`, s: await loadSession(env.DB, chatId, from.id) }
  try {
    if (update.callback_query) await onCallback(c, update.callback_query)
    else if (update.message) {
      const m = update.message
      const photo = photoOf(m)
      if (photo) await onPhoto(c, m, photo)
      else if (m.document) await say(c, `Please send photos (JPG or PNG). Other files can't be read yet.`, { reply_to_message_id: m.message_id })
      else if (m.text) await onText(c, m.text)
    }
  } finally {
    await saveSession(env.DB, c.s)
  }
}
