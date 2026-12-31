-- Samsara telematics + verification evidence. Additive only (0001 is never edited).
-- GPS breadcrumbs are NOT stored: routes are pulled from Samsara on demand. Only daily/monthly aggregates and the
-- latest snapshot live here.

ALTER TABLE units ADD COLUMN samsara_vehicle_id TEXT;
ALTER TABLE units ADD COLUMN fuel_tank_litres INTEGER;           -- for the fuel-volume check; null = unknown
ALTER TABLE units ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'; -- app-validated: manual, excel_import, samsara
CREATE UNIQUE INDEX idx_units_samsara ON units (samsara_vehicle_id) WHERE samsara_vehicle_id IS NOT NULL;

ALTER TABLE drivers ADD COLUMN samsara_driver_id TEXT;
CREATE UNIQUE INDEX idx_drivers_samsara ON drivers (samsara_driver_id) WHERE samsara_driver_id IS NOT NULL;

-- Every verification flag carries the machine evidence it was based on (json).
ALTER TABLE data_flags ADD COLUMN evidence TEXT;

-- Latest known state per unit, refreshed every few minutes.
CREATE TABLE unit_live (
  unit_id        TEXT PRIMARY KEY REFERENCES units (id),
  observed_at    TEXT NOT NULL,             -- newest timestamp among the stats below
  latitude       REAL,
  longitude      REAL,
  heading_deg    REAL,
  speed_kph      REAL,
  place          TEXT,                      -- reverse-geocoded city/area from Samsara
  odometer_m     INTEGER,                   -- OBD, else GPS distance
  odometer_source TEXT,                     -- obd | gps_distance
  engine_seconds INTEGER,
  fuel_percent   REAL,
  engine_state   TEXT,                      -- On | Off | Idle
  fault_codes    TEXT,                      -- json array of active codes
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Samsara fuel & energy report, per unit per day. Re-synced for ~5 days because reports settle over 72 h.
CREATE TABLE unit_telematics_daily (
  unit_id           TEXT NOT NULL REFERENCES units (id),
  day               TEXT NOT NULL,          -- YYYY-MM-DD
  distance_m        INTEGER NOT NULL DEFAULT 0,
  fuel_consumed_ml  INTEGER,
  idle_ms           INTEGER,
  run_ms            INTEGER,
  source            TEXT NOT NULL DEFAULT 'samsara_fuel_energy',
  synced_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (unit_id, day)
);

-- Distance per jurisdiction (province/state) per month, from Samsara's IFTA report.
CREATE TABLE unit_jurisdiction_monthly (
  unit_id       TEXT NOT NULL REFERENCES units (id),
  month         TEXT NOT NULL,              -- YYYY-MM
  jurisdiction  TEXT NOT NULL,              -- MB, ON, ND, MN...
  total_m       INTEGER NOT NULL,
  taxable_m     INTEGER NOT NULL,
  synced_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (unit_id, month, jurisdiction)
);

-- Who drove which unit, from Samsara (trucks are not formally assigned in the office).
CREATE TABLE driver_vehicle_assignments (
  id                 TEXT PRIMARY KEY,
  unit_id            TEXT NOT NULL REFERENCES units (id),
  driver_id          TEXT REFERENCES drivers (id),
  samsara_driver_id  TEXT NOT NULL,
  start_at           TEXT NOT NULL,
  end_at             TEXT,
  source             TEXT NOT NULL DEFAULT 'samsara'
);
CREATE UNIQUE INDEX idx_dva_natural ON driver_vehicle_assignments (unit_id, samsara_driver_id, start_at);
CREATE INDEX idx_dva_unit_time ON driver_vehicle_assignments (unit_id, start_at);

-- Samsara vehicles waiting for a human to confirm the unit they belong to (nothing links automatically).
CREATE TABLE samsara_vehicle_matches (
  samsara_vehicle_id  TEXT PRIMARY KEY,
  samsara_name        TEXT,
  vin                 TEXT,
  plate               TEXT,
  make                TEXT,
  model               TEXT,
  model_year          INTEGER,
  proposed_unit_id    TEXT REFERENCES units (id),
  match_rule          TEXT,                 -- vin | plate | name | none
  status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'skipped')),
  seen_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE samsara_sync_runs (
  id           TEXT PRIMARY KEY,
  job          TEXT NOT NULL,               -- snapshot, daily_meters, fuel_energy, ifta, assignments, backfill
  window_from  TEXT,
  window_to    TEXT,
  status       TEXT NOT NULL CHECK (status IN ('running', 'ok', 'error')),
  rows         INTEGER NOT NULL DEFAULT 0,
  error        TEXT,
  started_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  finished_at  TEXT
);
CREATE INDEX idx_sync_runs_job ON samsara_sync_runs (job, started_at);
