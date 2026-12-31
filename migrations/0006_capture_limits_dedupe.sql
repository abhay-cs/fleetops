-- Exact-duplicate photos and monthly scan limits.

-- SHA-256 of each stored photo, and Telegram's stable file id: the same photo sent again is refused.
ALTER TABLE document_pages ADD COLUMN sha256 TEXT;
ALTER TABLE document_pages ADD COLUMN telegram_file_unique_id TEXT;
CREATE INDEX idx_document_pages_sha256 ON document_pages (sha256);
CREATE INDEX idx_document_pages_tg_file ON document_pages (telegram_file_unique_id);
-- The bot keeps the file ids of trip-sheet sides waiting for Submit.
ALTER TABLE telegram_sessions ADD COLUMN front_file_unique_id TEXT;
ALTER TABLE telegram_sessions ADD COLUMN back_file_unique_id TEXT;

-- Kept but not read: the month's scan limit for this document type was reached ('monthly_limit').
ALTER TABLE documents ADD COLUMN held_reason TEXT;

-- Photos read per document type per calendar month (manual entries never count). Changed by the office, not code.
CREATE TABLE capture_limits (
  doc_type       TEXT PRIMARY KEY,
  monthly_limit  INTEGER NOT NULL,
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO capture_limits (doc_type, monthly_limit) VALUES ('trip_sheet', 70), ('work_order', 200);
