-- Live updates: a tiny append-only log of "what changed". Clients poll GET /api/changes?since=<id> and refresh only
-- the panels tied to the returned topics. Coarse entries (one per write action / sync job), pruned after 2 days.
CREATE TABLE change_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  topic      TEXT NOT NULL,   -- app-validated: work_orders, purchase_orders, documents, flags, units, live, telematics, samsara, vendors, fx
  record_id  TEXT,
  at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_change_log_at ON change_log (at);
