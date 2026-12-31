-- Dispatch (dispatch-spec.md, 2026-10-09): customers, shared places, ports of entry, dispatch records with their edit
-- log, and the route cache. Drivers become an editable list (pay per mile, set by the office).
-- Additive only. Enums that will grow (rate type, place precision) are validated in the app, not with CHECKs.

CREATE TABLE customers (
  id                 TEXT PRIMARY KEY,
  name               TEXT NOT NULL,
  default_currency   TEXT NOT NULL DEFAULT 'CAD' CHECK (default_currency IN ('CAD', 'USD')),
  default_rate_type  TEXT NOT NULL DEFAULT 'flat',        -- flat | per_mile (app-validated)
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
-- One customer per name, whatever the capitalisation.
CREATE UNIQUE INDEX idx_customers_name ON customers (lower(name));

-- Places are shared across customers; created when a dispatcher picks a new address.
CREATE TABLE locations (
  id            TEXT PRIMARY KEY,
  label         TEXT,                                  -- warehouse / place name, optional
  address       TEXT NOT NULL,                         -- as picked ("4100 Main Ave, Fargo, ND")
  city          TEXT NOT NULL,
  region        TEXT NOT NULL,                         -- province / state code
  country       TEXT NOT NULL CHECK (country IN ('CA', 'US')),
  lat           REAL NOT NULL,
  lon           REAL NOT NULL,
  place_id      TEXT,                                  -- Google place id (the only Google field we may keep)
  precision     TEXT,                                  -- address | street | city (how exact the pin is)
  coord_source  TEXT,                                  -- photon | manual
  created_by    TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX idx_locations_place ON locations (place_id) WHERE place_id IS NOT NULL;

-- Canada-US truck crossings. A fixed public list; rows can be added or deactivated later.
CREATE TABLE ports_of_entry (
  id      TEXT PRIMARY KEY,
  name    TEXT NOT NULL,
  lat     REAL NOT NULL,
  lon     REAL NOT NULL,
  active  INTEGER NOT NULL DEFAULT 1
);
INSERT INTO ports_of_entry (id, name, lat, lon) VALUES
  ('poe-emerson',       'Emerson MB / Pembina ND',                     49.0003,  -97.2378),
  ('poe-north-portal',  'North Portal SK / Portal ND',                 49.0006, -102.5515),
  ('poe-coutts',        'Coutts AB / Sweetgrass MT',                   48.9988, -111.9588),
  ('poe-fort-frances',  'Fort Frances ON / International Falls MN',    48.6075,  -93.4027),
  ('poe-pigeon-river',  'Pigeon River ON / Grand Portage MN',          47.9985,  -89.5843),
  ('poe-sarnia',        'Sarnia ON / Port Huron MI',                   42.9987,  -82.4232),
  ('poe-windsor',       'Windsor ON / Detroit MI (Ambassador Bridge)', 42.3118,  -83.0743),
  ('poe-lacolle',       'Lacolle QC / Champlain NY',                   45.0081,  -73.4523);

-- One dispatch = one planned trip. Typed by dispatchers, not extracted from photos, so no review_status/document_id.
-- The total is worked out in code (shared/dispatch.ts priceTotal) and the CAD amount is frozen at save.
CREATE TABLE dispatches (
  id                     TEXT PRIMARY KEY,
  seq                    INTEGER NOT NULL UNIQUE,      -- display number D-0142
  customer_id            TEXT NOT NULL REFERENCES customers (id),
  origin_id              TEXT NOT NULL REFERENCES locations (id),
  destination_id         TEXT NOT NULL REFERENCES locations (id),
  port_id                TEXT REFERENCES ports_of_entry (id),
  planned_km             INTEGER,
  rate_type              TEXT NOT NULL DEFAULT 'flat', -- flat | per_mile (app-validated)
  unit_price_minor       INTEGER NOT NULL,             -- price for the load, or per mile
  quantity               INTEGER NOT NULL DEFAULT 1,   -- 1, or planned whole miles
  -- money block: amount_original_minor is the total for the load
  amount_original_minor  INTEGER NOT NULL,
  currency_original      TEXT NOT NULL CHECK (currency_original IN ('CAD', 'USD')),
  currency_source        TEXT NOT NULL DEFAULT 'explicit' CHECK (currency_source IN ('explicit', 'assumed')),
  amount_cad_minor       INTEGER,
  fx_rate_micro          INTEGER,
  fx_rate_date           TEXT,
  fx_provisional         INTEGER NOT NULL DEFAULT 0,
  driver_id              TEXT REFERENCES drivers (id),
  unit_id                TEXT REFERENCES units (id),
  pickup_on              TEXT NOT NULL,
  delivery_on            TEXT,
  created_by             TEXT NOT NULL,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_by             TEXT NOT NULL,
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_dispatches_pickup ON dispatches (pickup_on);
CREATE INDEX idx_dispatches_customer ON dispatches (customer_id, pickup_on);
CREATE INDEX idx_dispatches_driver ON dispatches (driver_id, pickup_on);
CREATE INDEX idx_dispatches_unit ON dispatches (unit_id, pickup_on);
CREATE INDEX idx_dispatches_lane ON dispatches (origin_id, destination_id, port_id);

-- Who changed what on a dispatch: price, currency, places, port, driver, unit.
CREATE TABLE dispatch_edits (
  id           TEXT PRIMARY KEY,
  dispatch_id  TEXT NOT NULL REFERENCES dispatches (id),
  field        TEXT NOT NULL,
  old_value    TEXT,
  new_value    TEXT,
  edited_by    TEXT NOT NULL,
  edited_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_dispatch_edits_dispatch ON dispatch_edits (dispatch_id, edited_at);

-- distance(origin, destination, port?) results; most lanes repeat, so only new combinations reach the provider.
CREATE TABLE route_cache (
  key         TEXT PRIMARY KEY,                        -- shared/dispatch.ts laneKey
  km          INTEGER NOT NULL,
  minutes     INTEGER,
  line        TEXT NOT NULL,                           -- JSON [[lon, lat], ...]
  provider    TEXT NOT NULL,
  fetched_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Drivers are edited in the app: pay per odometer mile (set by the office) and when a row last changed.
ALTER TABLE drivers ADD COLUMN pay_per_mile_minor INTEGER;
ALTER TABLE drivers ADD COLUMN updated_at TEXT;
