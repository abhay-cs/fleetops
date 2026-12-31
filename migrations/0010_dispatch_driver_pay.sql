-- Driver pay on a dispatch (CAD): per mile × planned whole miles, or flat. All nullable: dispatch usually sets it after
-- the dispatch is saved. The driver's default per-mile rate stays on drivers.pay_per_mile_minor (0007).
ALTER TABLE dispatches ADD COLUMN driver_pay_type TEXT;              -- flat | per_mile (app-validated)
ALTER TABLE dispatches ADD COLUMN driver_pay_unit_minor INTEGER;     -- per mile, or the flat amount
ALTER TABLE dispatches ADD COLUMN driver_pay_quantity INTEGER;       -- 1, or planned whole miles
ALTER TABLE dispatches ADD COLUMN driver_pay_minor INTEGER;          -- total, worked out in code
