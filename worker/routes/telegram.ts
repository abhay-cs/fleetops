// Telegram webhook for the capture bot. Not behind Cloudflare Access: Telegram proves itself with the secret-token header
// set in setWebhook (scripts/telegram-setup.ts), and only allow-listed Telegram users get past the bot (telegram/bot.ts).
import { Hono } from 'hono'
import type { AppEnv } from '../auth/access'
import { secretMatches, TelegramApi, type TgUpdate } from '../telegram/api'
import { handleUpdate } from '../telegram/bot'

export const telegramRoutes = new Hono<AppEnv>()

telegramRoutes.post('/telegram/webhook', async (c) => {
  if (!secretMatches(c.env.TELEGRAM_WEBHOOK_SECRET, c.req.header('X-Telegram-Bot-Api-Secret-Token') ?? null)) return c.json({ ok: false }, 401)
  if (!c.env.TELEGRAM_BOT_TOKEN) {
    console.error(JSON.stringify({ route: 'telegram', error: 'TELEGRAM_BOT_TOKEN is not set' }))
    return c.json({ ok: true })
  }
  const update = (await c.req.json().catch(() => null)) as TgUpdate | null
  if (!update || typeof update.update_id !== 'number') return c.json({ ok: true })

  // Telegram re-sends an update until it gets a 200. The first delivery claims it; repeats stop here.
  const claim = await c.env.DB.prepare(`INSERT OR IGNORE INTO telegram_updates (update_id) VALUES (?)`).bind(update.update_id).run()
  if (!claim.meta.changes) return c.json({ ok: true, duplicate: true })

  const tg = new TelegramApi(c.env.TELEGRAM_BOT_TOKEN)
  try {
    await handleUpdate(c.env, tg, update)
  } catch (err) {
    // Always 200: a retry would be ignored as a duplicate anyway, so tell the person instead.
    console.error(JSON.stringify({ route: 'telegram', updateId: update.update_id, error: String(err).slice(0, 300) }))
    const chatId = update.message?.chat.id ?? update.callback_query?.message?.chat.id
    if (chatId != null) await tg.sendMessage(chatId, `Something went wrong saving that. Please send it again.`).catch(() => undefined)
  }
  return c.json({ ok: true })
})

/** Daily: Telegram only re-sends for about a day, so older update ids are not needed. */
export async function pruneTelegramUpdates(db: D1Database) {
  await db.prepare(`DELETE FROM telegram_updates WHERE received_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-3 days')`).run()
}
