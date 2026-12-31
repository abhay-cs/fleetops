-- Where a fuel station is, for the "was the truck at the station?" check on fuel purchases. Looked up once per station
-- address (Photon / OpenStreetMap, ORS as backup) and kept; only pins exact to the building or street are used for the distance rule.
CREATE TABLE fuel_stations (
  key         TEXT PRIMARY KEY,            -- lower(address|city|region)
  address     TEXT NOT NULL,
  city        TEXT NOT NULL,
  region      TEXT NOT NULL,
  lat         REAL NOT NULL,
  lon         REAL NOT NULL,
  precision   TEXT NOT NULL,               -- address | street | city
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
