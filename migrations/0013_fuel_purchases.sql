-- Weekly Petro-Pass purchase file. Additive only.
-- The file is saved as it comes: a purchase is one row (one fill-up of one product on one card). There is no approval at
-- upload; the trip sheet review later picks up the truck's purchases for the trip's dates and runs the checks.
-- The file names a fuel card but never a truck, so fuel_cards says which truck each card is in.

CREATE TABLE fuel_uploads (
  id               TEXT PRIMARY KEY,
  filename         TEXT NOT NULL,
  sha256           TEXT NOT NULL,
  r2_key           TEXT,
  account          TEXT,
  period_from      TEXT,                          -- first / last purchase date in the file
  period_to        TEXT,
  row_count        INTEGER NOT NULL DEFAULT 0,    -- purchases in the file
  new_count        INTEGER NOT NULL DEFAULT 0,    -- saved by this upload
  duplicate_count  INTEGER NOT NULL DEFAULT 0,    -- already saved by an earlier upload
  status           TEXT NOT NULL,                 -- applied | empty | failed | skipped (same file again)
  error            TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_fuel_uploads_sha ON fuel_uploads (sha256);

CREATE TABLE fuel_cards (
  card        TEXT PRIMARY KEY,                   -- as printed in the file ("0017"), leading zeros kept
  unit_id     TEXT REFERENCES units (id),         -- null = known card, truck not set yet
  note        TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE fuel_purchases (
  id                     TEXT PRIMARY KEY,
  upload_id              TEXT NOT NULL REFERENCES fuel_uploads (id),
  card                   TEXT NOT NULL,
  unit_id                TEXT REFERENCES units (id),      -- from fuel_cards when saved; filled in when the card is added
  purchased_at           TEXT NOT NULL,                   -- UTC; the file's time is read as local to the station
  local_date             TEXT NOT NULL,                   -- as written in the file (YYYY-MM-DD)
  local_time             TEXT,                            -- HH:MM as written
  station                TEXT NOT NULL,                   -- street address as written
  city                   TEXT NOT NULL,
  region                 TEXT NOT NULL,                   -- province / state
  country                TEXT NOT NULL,                   -- CA | US, from the region
  product_raw            TEXT NOT NULL,                   -- DIESEL, DEF BULK, REGULAR GASOLINE
  kind                   TEXT NOT NULL,                   -- diesel | def | gasoline | other (reefer is decided at the trip)
  litres                 REAL NOT NULL,
  gross_minor            INTEGER NOT NULL,                -- includes GST/HST/PST
  discount_minor         INTEGER NOT NULL DEFAULT 0,
  gst_minor              INTEGER NOT NULL DEFAULT 0,      -- tax already inside the amount
  pst_minor              INTEGER NOT NULL DEFAULT 0,
  odometer_raw           TEXT,                            -- keyed at the pump; often a placeholder
  misc_raw               TEXT,
  driver_raw             TEXT,
  trip_id                TEXT,                            -- set when a trip picks the purchase up (no FK until trips exist)
  check_status           TEXT,                            -- null = waiting for the trip sheet; later matched, no_trip_line...
  dedupe_key             TEXT NOT NULL,
  document_id            TEXT REFERENCES documents (id),
  amount_original_minor  INTEGER,                         -- the amount charged (gross minus discount)
  currency_original      TEXT CHECK (currency_original IN ('CAD', 'USD')),
  currency_source        TEXT CHECK (currency_source IN ('explicit', 'assumed')),
  amount_cad_minor       INTEGER,
  fx_rate_micro          INTEGER,
  fx_rate_date           TEXT,
  fx_provisional         INTEGER NOT NULL DEFAULT 0,
  review_status          TEXT NOT NULL DEFAULT 'draft' CHECK (review_status IN ('draft', 'needs_review', 'approved')),
  approved_by            TEXT,
  approved_at            TEXT,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX idx_fuel_purchases_dedupe ON fuel_purchases (dedupe_key);
CREATE INDEX idx_fuel_purchases_unit_time ON fuel_purchases (unit_id, purchased_at);
CREATE INDEX idx_fuel_purchases_date ON fuel_purchases (local_date);
CREATE INDEX idx_fuel_purchases_card ON fuel_purchases (card);
CREATE INDEX idx_fuel_purchases_upload ON fuel_purchases (upload_id);
