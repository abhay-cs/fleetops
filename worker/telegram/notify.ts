// After a document is read (or couldn't be), update the Telegram chat it came from. Best effort: the review queue is the
// source of truth, so a Telegram hiccup never fails the extraction.
import type { ExtractionOutcome } from '../extraction/run'
import { escapeHtml, TelegramApi } from './api'
import { refreshProgress } from './bot'

export async function notifyExtraction(env: Env, documentId: string, outcome: ExtractionOutcome, fetcher?: typeof fetch): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN || (outcome !== 'done' && outcome !== 'failed')) return
  const doc = await env.DB.prepare(`SELECT doc_type AS docType, batch_id AS batchId, telegram_chat_id AS chatId, telegram_message_id AS messageId FROM documents WHERE id = ?`)
    .bind(documentId)
    .first<{ docType: string; batchId: string | null; chatId: number | null; messageId: number | null }>()
  if (!doc?.chatId) return
  const tg = new TelegramApi(env.TELEGRAM_BOT_TOKEN, fetcher)
  try {
    if (doc.batchId && doc.docType === 'work_order') await refreshProgress(env, tg, doc.batchId)
    if (outcome === 'done' && doc.docType === 'trip_sheet') await tg.sendMessage(doc.chatId, await tripReadText(env, documentId), { reply_to_message_id: doc.messageId ?? undefined })
    if (outcome === 'failed')
      await tg.sendMessage(doc.chatId, `✗ Couldn't read this ${doc.docType === 'trip_sheet' ? 'trip sheet' : 'work order'}. Retake it flat, in good light, with all four corners in the photo.`, {
        reply_to_message_id: doc.messageId ?? undefined,
      })
  } catch (err) {
    console.warn(JSON.stringify({ job: 'extraction_notify', documentId, error: String(err).slice(0, 200) }))
  }
}

/** "✓ Trip 1644 · truck 7102 read. 3 things to check." with a link straight to its review screen. */
async function tripReadText(env: Env, documentId: string): Promise<string> {
  const t = await env.DB
    .prepare(
      `SELECT COALESCE(u.unit_number, NULLIF(tr.raw_unit_text, ''), '?') AS truck,
              (SELECT n.number FROM trip_numbers n WHERE n.trip_id = tr.id ORDER BY n.position LIMIT 1) AS number,
              (SELECT COUNT(*) FROM data_flags f WHERE f.record_table = 'trips' AND f.record_id = tr.id AND f.status = 'open' AND f.severity <> 'info') AS flags
         FROM trips tr LEFT JOIN units u ON u.id = tr.unit_id WHERE tr.document_id = ?`,
    )
    .bind(documentId)
    .first<{ truck: string; number: string | null; flags: number }>()
  const what = t ? `Trip ${escapeHtml(t.number ?? '—')} · truck ${escapeHtml(t.truck)}` : 'The trip sheet'
  const check = t?.flags ? ` ${t.flags} thing${t.flags === 1 ? '' : 's'} to check.` : ''
  return `✓ ${what} read.${check} <a href="${env.APP_URL}/review/${documentId}">Review it</a>`
}
