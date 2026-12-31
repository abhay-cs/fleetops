-- The Petro-Pass "Purchase Details by Card" report (xlsx or PDF) is uploaded beside the weekly file. The
-- duplicate key now uses only what both print the same way: card | purchased_at | kind | litres (3 decimals) | nth
-- (shared/fuelPurchases.ts, dedupeBase). Saved purchases get the new key so a later upload of the same days skips them.

-- The report's product codes ("DSL-LS", "REG GAS") were "other" under the old reading.
UPDATE fuel_purchases SET kind = 'diesel' WHERE kind = 'other' AND (upper(product_raw) LIKE '%DSL%' OR upper(product_raw) LIKE '%ULSD%');
UPDATE fuel_purchases SET kind = 'gasoline' WHERE kind = 'other' AND (upper(product_raw) LIKE '%GAS%' OR upper(product_raw) LIKE 'REG %');

UPDATE fuel_purchases
   SET dedupe_key = k.key
  FROM (
    SELECT id, base || '|' || ROW_NUMBER() OVER (PARTITION BY base ORDER BY id) AS key
      FROM (SELECT id, lower(card || '|' || purchased_at || '|' || kind || '|' || printf('%.3f', litres)) AS base FROM fuel_purchases)
  ) AS k
 WHERE fuel_purchases.id = k.id;
