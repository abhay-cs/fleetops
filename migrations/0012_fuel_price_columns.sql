-- Loc type from the US truck report, and Cardlock sales tax.
-- Petro-Pass Canada prices exclude GST/HST and do not list a GST, HST, or PST amount.

ALTER TABLE fuel_price_sites ADD COLUMN loc_type TEXT;
ALTER TABLE fuel_price_quotes ADD COLUMN gst_micro INTEGER;
ALTER TABLE fuel_price_quotes ADD COLUMN pst_micro INTEGER;
