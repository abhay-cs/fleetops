-- What each photo read cost (OpenRouter's reported cost, US dollars x 1,000,000), so the month's model spend can be capped
-- in code. Null for reads from before this and for models that report no cost.
ALTER TABLE extractions ADD COLUMN cost_micro INTEGER;
