-- The people who do repairs in-house. A work order's "By" is either an outside shop (vendors) or one of these, so a
-- mechanic's name no longer raises "unknown vendor". Matching is by name, case-insensitive; the typed text stays on the
-- work order as written.
CREATE TABLE mechanics (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT
);
CREATE UNIQUE INDEX idx_mechanics_active_name ON mechanics (lower(name)) WHERE status = 'active';

ALTER TABLE work_orders ADD COLUMN performed_by_mechanic_id TEXT REFERENCES mechanics (id);
