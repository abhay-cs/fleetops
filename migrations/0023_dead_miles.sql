-- Dead miles: the empty drive from where a truck's last trip ended to where its next one starts. One row per
-- trip (the trip it leads to), worked out when a trip is saved (worker/dispatch/deadMiles.ts). Costs are not stored: they
-- are estimates worked out on read. A trip with no row has no dead miles before it.

CREATE TABLE dispatch_dead_miles (
  dispatch_id       TEXT PRIMARY KEY REFERENCES dispatches (id),
  prev_dispatch_id  TEXT REFERENCES dispatches (id),       -- the trip the truck came from; null when a person typed the place
  unit_id           TEXT NOT NULL REFERENCES units (id),   -- the truck it was worked out for; another truck starts over
  from_location_id  TEXT REFERENCES locations (id),        -- null when source is 'none'
  to_location_id    TEXT NOT NULL REFERENCES locations (id),
  km                REAL,
  provider          TEXT,                                  -- what measured it (truck route, or the labelled estimate)
  source            TEXT NOT NULL,                         -- auto | typed | none (app-validated)
  updated_by        TEXT NOT NULL,
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_dispatch_dead_miles_prev ON dispatch_dead_miles (prev_dispatch_id);
