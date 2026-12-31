-- More border crossings. The 8 from 0007 stay as they are; these are the
-- other main commercial truck crossings from BC to New Brunswick (26 in all). Pins are at the crossing itself (checked
-- against OpenStreetMap), so truck routes go through the right border post.
INSERT INTO ports_of_entry (id, name, lat, lon) VALUES
  ('poe-pacific-highway', 'Surrey BC / Blaine WA (Pacific Highway)',       49.0024, -122.7570),
  ('poe-huntingdon',      'Huntingdon BC / Sumas WA',                      49.0025, -122.2650),
  ('poe-osoyoos',         'Osoyoos BC / Oroville WA',                      49.0003, -119.4628),
  ('poe-kingsgate',       'Kingsgate BC / Eastport ID',                    49.0006, -116.1819),
  ('poe-roosville',       'Roosville BC / Eureka MT',                      48.9997, -115.0556),
  ('poe-regway',          'Regway SK / Raymond MT',                        48.9995, -104.5781),
  ('poe-boissevain',      'Boissevain MB / Dunseith ND (Peace Garden)',    48.9993, -100.0607),
  ('poe-sprague',         'Sprague MB / Warroad MN',                       49.0003,  -95.5999),
  ('poe-rainy-river',     'Rainy River ON / Baudette MN',                  48.7194,  -94.5694),
  ('poe-sault-ste-marie', 'Sault Ste. Marie ON / Sault Ste. Marie MI',     46.5089,  -84.3606),
  ('poe-gordie-howe',     'Windsor ON / Detroit MI (Gordie Howe Bridge)',  42.2875,  -83.0977),
  ('poe-fort-erie',       'Fort Erie ON / Buffalo NY (Peace Bridge)',      42.9070,  -78.9060),
  ('poe-queenston',       'Queenston ON / Lewiston NY',                    43.1533,  -79.0442),
  ('poe-lansdowne',       'Lansdowne ON / Alexandria Bay NY (Thousand Islands)', 44.3478, -75.9839),
  ('poe-prescott',        'Prescott ON / Ogdensburg NY',                   44.7317,  -75.4594),
  ('poe-stanstead',       'Stanstead QC / Derby Line VT (A-55 / I-91)',    45.0061,  -72.0880),
  ('poe-woodstock',       'Woodstock NB / Houlton ME',                     46.1404,  -67.7810),
  ('poe-st-stephen',      'St. Stephen NB / Calais ME',                    45.1665,  -67.2970);
