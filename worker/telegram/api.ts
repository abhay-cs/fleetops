// Minimal Telegram Bot API client. The token never appears in logs; failures log the method and status only.

const API = 'https://api.telegram.org'
export const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024 // Bot API getFile limit

export interface TgUser {
  id: number
  first_name?: string
  last_name?: string
  username?: string
}

export interface TgPhotoSize {
  file_id: string
  file_unique_id: string
  file_size?: number
  width: number
  height: number
}

export interface TgMessage {
  message_id: number
  media_group_id?: string
  chat: { id: number; type: string }
  from?: TgUser
  text?: string
  photo?: TgPhotoSize[]
  document?: { file_id: string; file_unique_id: string; file_size?: number; mime_type?: string; file_name?: string }
}

export interface TgCallbackQuery {
  id: string
  from: TgUser
  data?: string
  message?: { message_id: number; chat: { id: number } }
}

export interface TgUpdate {
  update_id: number
  message?: TgMessage
  callback_query?: TgCallbackQuery
}

export interface InlineButton {
  text: string
  callback_data: string
}

export type ReplyMarkup =
  | { keyboard: { text: string }[][]; resize_keyboard?: boolean; is_persistent?: boolean }
  | { inline_keyboard: InlineButton[][] }
  | { remove_keyboard: true }

export class TelegramError extends Error {
  constructor(
    readonly method: string,
    readonly status: number,
    readonly description: string,
  ) {
    super(`telegram ${method} ${status}`)
  }
}

export class TelegramApi {
  constructor(
    private readonly token: string,
    // Wrap global fetch: passing `fetch` as a value and calling it later is an illegal invocation in workerd.
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  async call<T = unknown>(method: string, body: Record<string, unknown>): Promise<T> {
    const res = await this.fetcher(`${API}/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string }
    if (!res.ok || !json.ok) throw new TelegramError(method, res.status, json.description ?? '')
    return json.result as T
  }

  sendMessage(chatId: number, text: string, extra: { reply_markup?: ReplyMarkup; reply_to_message_id?: number } = {}) {
    return this.call<{ message_id: number }>('sendMessage', {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...(extra.reply_to_message_id ? { reply_parameters: { message_id: extra.reply_to_message_id, allow_sending_without_reply: true } } : {}),
      ...(extra.reply_markup ? { reply_markup: extra.reply_markup } : {}),
    })
  }

  /** "message is not modified" is not an error for a progress message that didn't change. */
  async editMessageText(chatId: number, messageId: number, text: string, replyMarkup?: { inline_keyboard: InlineButton[][] }) {
    try {
      await this.call('editMessageText', { chat_id: chatId, message_id: messageId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: replyMarkup ?? { inline_keyboard: [] } })
    } catch (err) {
      if (err instanceof TelegramError && /not modified/i.test(err.description)) return
      throw err
    }
  }

  sendMediaGroup(chatId: number, photos: { fileId: string; caption?: string }[]) {
    return this.call('sendMediaGroup', { chat_id: chatId, media: photos.map((p) => ({ type: 'photo', media: p.fileId, ...(p.caption ? { caption: p.caption } : {}) })) })
  }

  answerCallbackQuery(id: string, text?: string) {
    return this.call('answerCallbackQuery', { callback_query_id: id, ...(text ? { text } : {}) })
  }

  async download(fileId: string): Promise<ArrayBuffer> {
    const file = await this.call<{ file_path?: string; file_size?: number }>('getFile', { file_id: fileId })
    if (!file.file_path) throw new TelegramError('getFile', 200, 'no file_path')
    if ((file.file_size ?? 0) > MAX_DOWNLOAD_BYTES) throw new TelegramError('getFile', 200, 'file too big')
    const res = await this.fetcher(`${API}/file/bot${this.token}/${file.file_path}`)
    if (!res.ok) throw new TelegramError('download', res.status, '')
    return res.arrayBuffer()
  }
}

export function senderName(u: TgUser | undefined): string {
  if (!u) return 'unknown'
  return [u.first_name, u.last_name].filter(Boolean).join(' ').trim() || u.username || String(u.id)
}

/** Constant-time compare for the webhook secret header. */
export function secretMatches(expected: string | undefined, provided: string | null): boolean {
  if (!expected || !provided) return false
  const a = new TextEncoder().encode(expected)
  const b = new TextEncoder().encode(provided)
  if (a.byteLength !== b.byteLength) return false
  return crypto.subtle.timingSafeEqual(a, b)
}

export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
