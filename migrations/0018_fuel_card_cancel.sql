-- A lost or replaced fuel card is cancelled from a date. It stays on the list (its purchases name it), is
-- hidden by default, and any purchase on it on or after that date is flagged.
ALTER TABLE fuel_cards ADD COLUMN cancelled_on TEXT;
