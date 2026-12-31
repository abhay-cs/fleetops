-- Orders: dispatch works by the TMS order number. An order holds the customer(s) and the price, set once;
-- trips (dispatches) belong to it, and one trip can belong to several orders (a truck carrying freight for more than one
-- order). A dispatch's money block becomes "this trip's share of its orders' prices", written by worker/orders/repo.ts
-- recomputeShares, so everything that reads dispatches (trip sheets, legs, monthly report, lanes) keeps working.

CREATE TABLE orders (
  id              TEXT PRIMARY KEY,
  order_number    TEXT,                                -- TMS order number as typed; null on orders made from old dispatches
  origin_id       TEXT NOT NULL REFERENCES locations (id),
  destination_id  TEXT NOT NULL REFERENCES locations (id),
  port_id         TEXT REFERENCES ports_of_entry (id),
  pickup_on       TEXT NOT NULL,
  delivery_on     TEXT,
  created_by      TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_by      TEXT NOT NULL,
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX idx_orders_number ON orders (order_number) WHERE order_number IS NOT NULL;
CREATE INDEX idx_orders_pickup ON orders (pickup_on);

-- Who pays what on an order. Same pricing and money block as dispatches.
CREATE TABLE order_customers (
  id                     TEXT PRIMARY KEY,
  order_id               TEXT NOT NULL REFERENCES orders (id),
  customer_id            TEXT NOT NULL REFERENCES customers (id),
  position               INTEGER NOT NULL,
  rate_type              TEXT NOT NULL DEFAULT 'flat',   -- flat | per_mile (app-validated)
  unit_price_minor       INTEGER NOT NULL,
  quantity               INTEGER NOT NULL DEFAULT 1,     -- 1, or the order's planned whole miles
  amount_original_minor  INTEGER NOT NULL,
  currency_original      TEXT NOT NULL CHECK (currency_original IN ('CAD', 'USD')),
  currency_source        TEXT NOT NULL DEFAULT 'explicit' CHECK (currency_source IN ('explicit', 'assumed')),
  amount_cad_minor       INTEGER,
  fx_rate_micro          INTEGER,
  fx_rate_date           TEXT,
  fx_provisional         INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_order_customers_order ON order_customers (order_id, position);
CREATE INDEX idx_order_customers_customer ON order_customers (customer_id);

-- Trips on an order. share_bp: a share of the order price typed by dispatch (basis points); null = by planned miles.
-- share_cad_minor: this trip's share of the order price in CAD, written by recomputeShares (null while the price has no CAD).
CREATE TABLE order_trips (
  order_id         TEXT NOT NULL REFERENCES orders (id),
  dispatch_id      TEXT NOT NULL REFERENCES dispatches (id),
  position         INTEGER NOT NULL,
  share_bp         INTEGER,
  share_cad_minor  INTEGER,
  PRIMARY KEY (order_id, dispatch_id)
);
CREATE INDEX idx_order_trips_dispatch ON order_trips (dispatch_id);

-- Costs dispatch knows about on a trip (yard handling, lumper, permit) and money billed on top (detention).
CREATE TABLE dispatch_charges (
  id                     TEXT PRIMARY KEY,
  dispatch_id            TEXT NOT NULL REFERENCES dispatches (id),
  kind                   TEXT NOT NULL CHECK (kind IN ('cost', 'money')),
  label                  TEXT NOT NULL,
  amount_original_minor  INTEGER NOT NULL,
  currency_original      TEXT NOT NULL CHECK (currency_original IN ('CAD', 'USD')),
  amount_cad_minor       INTEGER,
  fx_rate_micro          INTEGER,
  fx_rate_date           TEXT,
  fx_provisional         INTEGER NOT NULL DEFAULT 0,
  created_by             TEXT NOT NULL,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_dispatch_charges_dispatch ON dispatch_charges (dispatch_id);

CREATE TABLE order_edits (
  id         TEXT PRIMARY KEY,
  order_id   TEXT NOT NULL REFERENCES orders (id),
  field      TEXT NOT NULL,
  old_value  TEXT,
  new_value  TEXT,
  edited_by  TEXT NOT NULL,
  edited_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_order_edits_order ON order_edits (order_id, edited_at);

ALTER TABLE drivers ADD COLUMN employment TEXT;          -- employee | owner_operator (app-validated); null = not set

-- Every existing dispatch becomes an order with one customer and one trip. The customer line copies the dispatch's
-- pricing and money block exactly, so the trip's share (the whole price) is unchanged.
INSERT INTO orders (id, order_number, origin_id, destination_id, port_id, pickup_on, delivery_on, created_by, created_at, updated_by, updated_at)
  SELECT 'ord-' || id, NULL, origin_id, destination_id, port_id, pickup_on, delivery_on, created_by, created_at, updated_by, updated_at
    FROM dispatches;
INSERT INTO order_customers (id, order_id, customer_id, position, rate_type, unit_price_minor, quantity, amount_original_minor,
                             currency_original, currency_source, amount_cad_minor, fx_rate_micro, fx_rate_date, fx_provisional)
  SELECT 'oc-' || id, 'ord-' || id, customer_id, 0, rate_type, unit_price_minor, quantity, amount_original_minor,
         currency_original, currency_source, amount_cad_minor, fx_rate_micro, fx_rate_date, fx_provisional
    FROM dispatches;
INSERT INTO order_trips (order_id, dispatch_id, position, share_bp, share_cad_minor)
  SELECT 'ord-' || id, id, 0, NULL, amount_cad_minor FROM dispatches;
