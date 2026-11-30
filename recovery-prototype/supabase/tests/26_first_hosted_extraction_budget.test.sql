-- First hosted screenshot extraction test (proposal, not authorised): the worst-case reservation computed by the
-- REAL database function with the deployed defaults, so the allowance proposed to the founder is not a guess.
begin;
select tests.as_owner();
select tests.is((private.extraction_image_reservation(4095) ->> 'reserved_usd')::numeric, 0.060051::numeric,
  'one 1082x2402 fixture (token estimate 4095, as in every benchmark and run 71): worst case USD 0.060051 = (ceil(4095 x 1.10) + 512) x $3/M + 3000 x $15/M');
select tests.is((private.extraction_image_reservation(4095) ->> 'input_bound')::int, 5017, 'input bound 5017 tokens');
select tests.is((private.extraction_image_reservation(6200) ->> 'reserved_usd')::numeric, 0.066996::numeric,
  'the largest estimate the database accepts (6200): worst case USD 0.066996 per image (absolute ceiling)');
select tests.is((select max_estimate_tokens from private.extraction_spend_config where id = 1), 6200, 'larger estimates are refused before any request');
select tests.is(round(6 * (private.extraction_image_reservation(4095) ->> 'reserved_usd')::numeric, 6), 0.360306::numeric,
  'six fixtures: USD 0.360306 at estimate 4095 — USD 0.25 does NOT cover six worst cases');
select tests.is(round(4 * (private.extraction_image_reservation(4095) ->> 'reserved_usd')::numeric, 6), 0.240204::numeric,
  'four fixtures (P1-P4): USD 0.240204 at estimate 4095');
select tests.ok(floor(0.25 / (private.extraction_image_reservation(4095) ->> 'reserved_usd')::numeric) = 4,
  'with an allowance of USD 0.25 only FOUR worst-case images are admitted (each reservation must fit: committed + reservation <= allowance)');
select tests.is((select enabled::text || '/' || monthly_allowance_usd::text from private.extraction_spend_config where id = 1), 'false/0.0000',
  'after deployment extraction is OFF with a USD 0 allowance until a separate approval');
rollback;
