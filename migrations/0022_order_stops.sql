-- Multi-stop orders and shared loads.
-- order_stops: the pick-ups and drops between an order's pickup (origin) and delivery (destination), in the customer's order.
--   Origin and destination stay on the order as the first and last stop, so an order with no rows here is unchanged.
-- dispatch_stops: the places a trip (dispatch) drives through between its from and to, in driving order. Its planned
--   distance (and so a per-mile driver pay and its share of the order price) is the route through them. A row names the
--   order it serves, so taking that order off the trip takes its stops off too. A trip with no rows here is unchanged.

CREATE TABLE order_stops (
  id           TEXT PRIMARY KEY,
  order_id     TEXT NOT NULL REFERENCES orders (id),
  position     INTEGER NOT NULL,
  kind         TEXT NOT NULL,                     -- pick | drop (app-validated)
  location_id  TEXT NOT NULL REFERENCES locations (id),
  stop_on      TEXT,                              -- planned date, optional
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_order_stops_order ON order_stops (order_id, position);

CREATE TABLE dispatch_stops (
  dispatch_id  TEXT NOT NULL REFERENCES dispatches (id),
  position     INTEGER NOT NULL,
  location_id  TEXT NOT NULL REFERENCES locations (id),
  kind         TEXT NOT NULL,                     -- pick | drop (app-validated)
  order_id     TEXT REFERENCES orders (id),
  PRIMARY KEY (dispatch_id, position)
);
CREATE INDEX idx_dispatch_stops_order ON dispatch_stops (order_id);
