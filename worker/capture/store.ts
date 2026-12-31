// One way in for every captured document (web upload, Telegram, later email): photos to R2, then the rows, then the
// extraction Queue. Photos go first so a row never points at a missing file. The same photo twice is refused (SHA-256,
// or Telegram's file id), and over the month's scan limit a photo is kept but not read.
import type { DocType, SourceChannel } from '../../shared/types'
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'
import { enqueueExtraction, type EnqueueResult } from '../extraction/run'

export const PHOTO_MIMES = ['image/jpeg', 'image/png', 'image/webp']
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024

export interface PageInput {
  mime: string
  side?: 'front' | 'back'
  /** New bytes to store, or an R2 key the photo already sits at (e.g. a trip sheet side the bot saved earlier). */
  bytes?: ArrayBuffer
  r2Key?: string
  /** Telegram's stable id for this photo, so a re-send is caught before it's even downloaded. */
  telegramFileUniqueId?: string
}

export interface NewDocument {
  docType: DocType
  channel: SourceChannel
  pages: PageInput[]
  submittedBy: string | null
  filename?: string | null
  batchId?: string | null
  telegram?: { chatId: number; messageId: number }
}

/** The same photo was already received. Carries the earlier document so the sender can be told which one. */
export class DuplicatePhotoError extends Error {
  constructor(
    readonly documentId: string,
    readonly receivedAt: string,
  ) {
    super(`Already received on ${receivedAt.slice(0, 10)}. The same photo isn't read twice.`)
  }
}

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** An earlier, not-rejected document holding this exact photo (by hash or Telegram file id), if any. */
export async function findSamePhoto(db: D1Database, by: { sha256?: string | null; telegramFileUniqueId?: string | null }): Promise<{ id: string; createdAt: string } | null> {
  if (!by.sha256 && !by.telegramFileUniqueId) return null
  return db
    .prepare(
      `SELECT d.id, d.created_at AS createdAt FROM document_pages p JOIN documents d ON d.id = p.document_id
        WHERE d.status <> 'rejected' AND ((?1 IS NOT NULL AND p.sha256 = ?1) OR (?2 IS NOT NULL AND p.telegram_file_unique_id = ?2))
        ORDER BY d.created_at LIMIT 1`,
    )
    .bind(by.sha256 ?? null, by.telegramFileUniqueId ?? null)
    .first<{ id: string; createdAt: string }>()
}

export async function storeDocument(env: Env, doc: NewDocument): Promise<{ id: string; queued: boolean; held: boolean }> {
  if (!doc.pages.length) throw new Error('a document needs at least one page')
  // Hash every page (stored bytes, or the object the bot already put in R2) and refuse an exact repeat.
  const hashes: string[] = []
  for (const p of doc.pages) {
    const bytes = p.bytes ?? (p.r2Key ? await (await env.FILES.get(p.r2Key))?.arrayBuffer() : undefined)
    if (!bytes) throw new Error('page needs bytes or an r2Key that exists')
    const sha256 = await sha256Hex(bytes)
    const same = await findSamePhoto(env.DB, { sha256, telegramFileUniqueId: p.telegramFileUniqueId })
    if (same) throw new DuplicatePhotoError(same.id, same.createdAt)
    hashes.push(sha256)
  }

  const id = uuidv7()
  const keys: string[] = []
  for (const [i, p] of doc.pages.entries()) {
    if (p.r2Key) {
      keys.push(p.r2Key)
      continue
    }
    const key = `documents/${id}/${p.side ?? (i === 0 ? 'original' : `page-${i + 1}`)}`
    await env.FILES.put(key, p.bytes!, { httpMetadata: { contentType: p.mime } })
    keys.push(key)
  }
  const db = env.DB
  await db.batch([
    db
      .prepare(
        `INSERT INTO documents (id, doc_type, source_channel, r2_key, original_filename, status, submitted_by, batch_id, telegram_chat_id, telegram_message_id)
         VALUES (?, ?, ?, ?, ?, 'received', ?, ?, ?, ?)`,
      )
      .bind(id, doc.docType, doc.channel, keys[0], doc.filename?.slice(0, 200) ?? null, doc.submittedBy, doc.batchId ?? null, doc.telegram?.chatId ?? null, doc.telegram?.messageId ?? null),
    ...doc.pages.map((p, i) =>
      db
        .prepare(`INSERT INTO document_pages (id, document_id, page_no, side, r2_key, mime, sha256, telegram_file_unique_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(uuidv7(), id, i + 1, p.side ?? null, keys[i], p.mime, hashes[i], p.telegramFileUniqueId ?? null),
    ),
    changeStmt(db, 'documents', id),
  ])
  const result: EnqueueResult = await enqueueExtraction(env, id, doc.docType)
  return { id, queued: result === 'queued', held: result === 'held' }
}
