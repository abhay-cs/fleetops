-- Part numbers the mechanic wrote on the work order ("10000001 x2, ABC1234"), as read off the photo and corrected at
-- review. In-house jobs order parts per job: "Create PO" turns these into one PO per supplier, linked to the work order.
ALTER TABLE work_orders ADD COLUMN parts_used_text TEXT;
