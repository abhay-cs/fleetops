-- Capture pipeline: multi-page documents (trip envelope front + back), capture batches, and the Telegram bot's state.

-- One row per photo. documents.r2_key stays as page 1 so single-photo code keeps working.
CREATE TABLE document_pages (
  id           TEXT PRIMARY KEY,
  document_id  TEXT NOT NULL REFERENCES documents (id),
  page_no      INTEGER NOT NULL,
  side         TEXT CHECK (side IN ('front', 'back')),
  r2_key       TEXT NOT NULL,
  mime         TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (document_id, page_no)
);

-- A run of photos sent together (a Telegram "Work orders" session, later a web multi-upload).
CREATE TABLE capture_batches (
  id                 TEXT PRIMARY KEY,
  doc_type           TEXT NOT NULL,
  channel            TEXT NOT NULL,
  started_by         TEXT,
  telegram_chat_id   INTEGER,
  status_message_id  INTEGER,             -- the one progress message the bot edits in place
  started_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  closed_at          TEXT
);

ALTER TABLE documents ADD COLUMN batch_id TEXT REFERENCES capture_batches (id);
ALTER TABLE documents ADD COLUMN telegram_chat_id INTEGER;
ALTER TABLE documents ADD COLUMN telegram_message_id INTEGER;
-- When the current extraction run claimed it; the cron sweeper resets runs stuck for more than 10 minutes.
ALTER TABLE documents ADD COLUMN extracting_since TEXT;
CREATE INDEX idx_documents_batch ON documents (batch_id);

-- Telegram re-sends an update until it gets a 200: the first insert wins, repeats are ignored.
CREATE TABLE telegram_updates (
  update_id    INTEGER PRIMARY KEY,
  received_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Where each chat is in the bot flow. A half-sent trip sheet stays here until it is submitted or cancelled.
CREATE TABLE telegram_sessions (
  chat_id            INTEGER PRIMARY KEY,
  user_id            INTEGER,
  mode               TEXT NOT NULL DEFAULT 'idle',   -- idle | work_order | trip_front | trip_back | trip_confirm | retake_front | retake_back
  batch_id           TEXT REFERENCES capture_batches (id),
  front_key          TEXT,
  front_mime         TEXT,
  front_file_id      TEXT,
  back_key           TEXT,
  back_mime          TEXT,
  back_file_id       TEXT,
  prompt_message_id  INTEGER,                        -- the Submit/Retake message; buttons on older messages are ignored
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
