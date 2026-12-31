// Points the capture bot at the Worker. Run once per environment (and again if the URL or secret changes):
//   node scripts/telegram-setup.ts https://fleet.example.com
//   node scripts/telegram-setup.ts https://<tunnel>.trycloudflare.com      (local test bot)
// Reads TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET from the environment or .dev.vars. Prints statuses only, never the
// token or secret.
import { readFileSync } from 'node:fs'

function readVar(name: string): string {
  if (process.env[name]) return process.env[name]!
  try {
    const line = readFileSync('.dev.vars', 'utf8')
      .split('\n')
      .find((l) => l.startsWith(`${name}=`))
    const v = line?.slice(name.length + 1).trim().replace(/^["']|["']$/g, '')
    if (v) return v
  } catch {
    /* fall through */
  }
  console.error(`No ${name} in the environment or .dev.vars.`)
  process.exit(1)
}

const base = process.argv[2]?.replace(/\/$/, '')
if (!base?.startsWith('https://')) {
  console.error('Usage: node scripts/telegram-setup.ts https://<worker host>')
  process.exit(1)
}
const token = readVar('TELEGRAM_BOT_TOKEN')
const secret = readVar('TELEGRAM_WEBHOOK_SECRET')

async function call(method: string, body: Record<string, unknown>) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const json = (await res.json()) as { ok: boolean; description?: string; result?: unknown }
  console.log(`${method}: ${json.ok ? 'ok' : `failed (${res.status} ${json.description ?? ''})`}`)
  return json
}

await call('setWebhook', {
  url: `${base}/api/telegram/webhook`,
  secret_token: secret,
  // One update at a time: album photos and button taps are handled in order, so the bot's state never races.
  max_connections: 1,
  allowed_updates: ['message', 'callback_query'],
  drop_pending_updates: false,
})
await call('setMyCommands', {
  commands: [
    { command: 'workorders', description: 'Send work order photos' },
    { command: 'tripsheet', description: 'Send a trip sheet (front, then back)' },
    { command: 'status', description: 'What is waiting for review' },
    { command: 'done', description: 'Finish the current batch' },
  ],
})
const info = (await call('getWebhookInfo', {})) as { result?: { pending_update_count?: number; last_error_message?: string; max_connections?: number } }
console.log(`pending updates: ${info.result?.pending_update_count ?? 0}, max_connections: ${info.result?.max_connections ?? '?'}${info.result?.last_error_message ? `, last error: ${info.result.last_error_message}` : ''}`)
