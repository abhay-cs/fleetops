-- Safety inspection due date, read off the paper work order / the Excel "Safety due" column.
ALTER TABLE work_orders ADD COLUMN safety_due TEXT;
