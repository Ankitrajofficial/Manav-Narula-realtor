-- Office line drops IsharPuri Colony. Only replaces the previous published address, never one an admin set.
UPDATE settings SET value = jsonb_set(value, '{address}', '"66 Feet Rd, opp. Punjab & Sind Bank, Mithapur, Jalandhar, Punjab 144005"'), updated_at = now()
WHERE key = 'business' AND value->>'address' = '66 Feet Rd, opp. Punjab & Sind Bank, IsharPuri Colony, Mithapur, Jalandhar, Punjab 144005';
