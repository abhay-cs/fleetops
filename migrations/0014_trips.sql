-- Trip envelopes on D1 (additive only). Until now trips only existed in the demo.
-- One trip = one envelope (front + back photo): the truck, drivers, dates, odometer, fuel lines, stops, expenses.
-- Earnings come from the dispatches linked to it (trip_dispatches); fuel cost from the Petro-Pass purchases attached to it
-- (fuel_purchases.trip_id). Totals are always worked out from these rows, never stored.

CREATE TABLE trips (
  id                   TEXT PRIMARY KEY,
  unit_id              TEXT REFERENCES units (id),      -- the truck; null until it resolves
  raw_unit_text        TEXT NOT NULL DEFAULT '',        -- as written on the envelope
  start_date           TEXT NOT NULL,
  end_date             TEXT NOT NULL,
  start_at             TEXT NOT NULL,                   -- departure / arrival moments for the Samsara checks (UTC)
  end_at               TEXT NOT NULL,
  odometer_start_km    INTEGER,
  odometer_end_km      INTEGER,
  personal_km          INTEGER NOT NULL DEFAULT 0,
  rate_minor_per_mile  INTEGER,                         -- fallback when no dispatch is linked
  samsara_km           REAL,                            -- Samsara distance for the window, set by the verifier
  document_id          TEXT REFERENCES documents (id),
  review_status        TEXT NOT NULL DEFAULT 'draft' CHECK (review_status IN ('draft', 'needs_review', 'approved')),
  approved_by          TEXT,
  approved_at          TEXT,
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_trips_unit_end ON trips (unit_id, end_date);
CREATE INDEX idx_trips_end ON trips (end_date);
CREATE INDEX idx_trips_status ON trips (review_status);
CREATE INDEX idx_trips_document ON trips (document_id);

-- A truck swap or several loads put more than one trip number on one envelope.
CREATE TABLE trip_numbers (
  trip_id   TEXT NOT NULL REFERENCES trips (id),
  position  INTEGER NOT NULL,
  number    TEXT NOT NULL,
  PRIMARY KEY (trip_id, position)
);
CREATE INDEX idx_trip_numbers_number ON trip_numbers (number);

-- One or two drivers: as the model read the name, and which listed driver it was matched to.
CREATE TABLE trip_drivers (
  trip_id     TEXT NOT NULL REFERENCES trips (id),
  position    INTEGER NOT NULL,
  driver_id   TEXT REFERENCES drivers (id),
  read_text   TEXT,
  confidence  REAL,
  PRIMARY KEY (trip_id, position)
);

-- The loads (dispatches) on an envelope. A dispatch is on at most one envelope.
CREATE TABLE trip_dispatches (
  trip_id      TEXT NOT NULL REFERENCES trips (id),
  dispatch_id  TEXT NOT NULL UNIQUE REFERENCES dispatches (id),
  linked_by    TEXT NOT NULL DEFAULT 'trip_number' CHECK (linked_by IN ('trip_number', 'confirmed')),
  PRIMARY KEY (trip_id, dispatch_id)
);

-- Fuel lines as the driver wrote them (quantity + the L / gal beside it); litres are worked out in code.
CREATE TABLE trip_fuel_lines (
  id         TEXT PRIMARY KEY,
  trip_id    TEXT NOT NULL REFERENCES trips (id),
  position   INTEGER NOT NULL,
  kind       TEXT NOT NULL,                   -- diesel | reefer | def (app-validated)
  line_date  TEXT NOT NULL,
  at         TEXT NOT NULL,
  station    TEXT NOT NULL DEFAULT '',
  city       TEXT NOT NULL DEFAULT '',
  region     TEXT NOT NULL DEFAULT '',
  qty        REAL NOT NULL,
  qty_unit   TEXT NOT NULL CHECK (qty_unit IN ('L', 'gal')),
  lat        REAL NOT NULL DEFAULT 0,
  lon        REAL NOT NULL DEFAULT 0
);
CREATE INDEX idx_trip_fuel_lines_trip ON trip_fuel_lines (trip_id, position);

CREATE TABLE trip_stops (
  id                TEXT PRIMARY KEY,
  trip_id           TEXT NOT NULL REFERENCES trips (id),
  position          INTEGER NOT NULL,
  stop_date         TEXT NOT NULL,
  city              TEXT NOT NULL DEFAULT '',
  region            TEXT NOT NULL DEFAULT '',
  customer          TEXT NOT NULL DEFAULT '',
  trailer_id        TEXT REFERENCES units (id),    -- null while the written number does not resolve
  raw_trailer_text  TEXT NOT NULL DEFAULT '',
  marks             TEXT NOT NULL DEFAULT '[]'     -- json array: empty, loaded, border, live_load, ...
);
CREATE INDEX idx_trip_stops_trip ON trip_stops (trip_id, position);
CREATE INDEX idx_trip_stops_trailer ON trip_stops (trailer_id);

CREATE TABLE trip_expenses (
  id                     TEXT PRIMARY KEY,
  trip_id                TEXT NOT NULL REFERENCES trips (id),
  position               INTEGER NOT NULL,
  expense_date           TEXT NOT NULL,
  raw_unit_text          TEXT NOT NULL DEFAULT '',
  description            TEXT NOT NULL DEFAULT '',
  category               TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('border', 'toll', 'scale', 'other')),
  cad_written_minor      INTEGER,
  usd_written_minor      INTEGER,
  location               TEXT NOT NULL DEFAULT '',
  amount_original_minor  INTEGER,
  currency_original      TEXT CHECK (currency_original IN ('CAD', 'USD')),
  currency_source        TEXT CHECK (currency_source IN ('explicit', 'assumed')),
  amount_cad_minor       INTEGER,
  fx_rate_micro          INTEGER,
  fx_rate_date           TEXT,
  fx_provisional         INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_trip_expenses_trip ON trip_expenses (trip_id, position);

-- The units an expense was written for ("7102/R5007"); empty = the trip's truck.
CREATE TABLE trip_expense_units (
  expense_id  TEXT NOT NULL REFERENCES trip_expenses (id),
  unit_id     TEXT NOT NULL REFERENCES units (id),
  position    INTEGER NOT NULL,
  PRIMARY KEY (expense_id, unit_id)
);

CREATE TABLE trip_layovers (
  id         TEXT PRIMARY KEY,
  trip_id    TEXT NOT NULL REFERENCES trips (id),
  position   INTEGER NOT NULL,
  from_date  TEXT NOT NULL,
  to_date    TEXT NOT NULL,
  location   TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_trip_layovers_trip ON trip_layovers (trip_id, position);

-- Settings the office can change (the first live trip number). Configuration only, not business data.
CREATE TABLE app_settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Fuel purchases that match one of the envelope's fuel lines (set when a trip picks the purchase up).
ALTER TABLE fuel_purchases ADD COLUMN trip_line_id TEXT;
CREATE INDEX idx_fuel_purchases_trip ON fuel_purchases (trip_id);

-- Raises the monthly trip sheet ceiling that 0006 seeded. Only raised if nobody changed it.
UPDATE capture_limits SET monthly_limit = 300 WHERE doc_type = 'trip_sheet' AND monthly_limit = 70;
