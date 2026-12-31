-- The "Trucks/ Trailer" cell as written ("2014", "7021,23,19") when it doesn't resolve to one unit yet, so the grid can
-- show it until someone picks the unit.
ALTER TABLE work_orders ADD COLUMN raw_unit_text TEXT;
-- Rejected work orders (duplicates, junk rows) stay for the record but leave the grid and the numbers. review_status
-- keeps its CHECK; a rejected row can never be approved.
ALTER TABLE work_orders ADD COLUMN rejected_at TEXT;
ALTER TABLE work_orders ADD COLUMN rejected_by TEXT;
ALTER TABLE work_orders ADD COLUMN rejected_reason TEXT;
