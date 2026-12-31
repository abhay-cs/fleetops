-- Morning fuel-stop price lists (Petro-Pass Canada, Cardlock, Petro-Pass US).
-- A quote is one stop, one product, one as-of date. Uploading the same day again replaces that row.
-- A regional file updates only the stops it contains. Prices are micro-units (currency × 1,000,000).

CREATE TABLE fuel_price_uploads (
  id            TEXT PRIMARY KEY,
  filename      TEXT NOT NULL,
  sha256        TEXT NOT NULL,
  network       TEXT,                                  -- petro_pass_ca | cardlock | petro_pass_us
  as_of         TEXT,
  account       TEXT,
  product_label TEXT,
  currency      TEXT,                                  -- CAD | USD
  unit          TEXT,                                  -- L | gal
  row_count     INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL,                         -- applied | empty | failed
  error         TEXT,
  r2_key        TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_fuel_price_uploads_sha ON fuel_price_uploads (sha256);

CREATE TABLE fuel_price_sites (
  id         TEXT PRIMARY KEY,
  network    TEXT NOT NULL,
  site_key   TEXT NOT NULL,                            -- CA name|province, Cardlock name, US store number
  name       TEXT NOT NULL,
  region     TEXT NOT NULL,
  city       TEXT,
  store_no   TEXT,
  pinned     INTEGER NOT NULL DEFAULT 0,
  note       TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (network, site_key)
);

CREATE TABLE fuel_price_quotes (
  id            TEXT PRIMARY KEY,
  site_id       TEXT NOT NULL REFERENCES fuel_price_sites (id),
  upload_id     TEXT NOT NULL REFERENCES fuel_price_uploads (id),
  as_of         TEXT NOT NULL,
  product       TEXT NOT NULL,
  currency      TEXT NOT NULL,
  unit          TEXT NOT NULL,
  price_micro   INTEGER NOT NULL,
  base_micro    INTEGER,
  tax_micro     INTEGER,
  retail_micro  INTEGER,
  savings_micro INTEGER,
  total_micro   INTEGER,
  def_micro     INTEGER,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (site_id, as_of, product)
);
CREATE INDEX idx_fuel_price_quotes_site ON fuel_price_quotes (site_id, product, as_of);
