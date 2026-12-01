-- PROPOSED — NOT APPROVED, NOT RUN. First hosted screenshot extraction test (P1–P4 of the synthetic fixtures, RRE
-- Stage 3A Sandbox only: the only SYNTHETIC business; every other business is refused). Run ONLY after a separate written approval, in the Supabase SQL
-- Editor (founder session), AFTER the Stage 3A deployment and the zero-cost smoke tests have passed (run #87: both done).
--
-- Budget: the remaining screenshot allowance is USD 0.248023. The allowance column keeps 4 decimals, so it is set to
-- USD 0.2480 (conservative). The job budget gate (internal_check_job_budget) measures the token estimate of all four
-- screenshots (free requests) and refuses the whole job — before ANY paid request — unless their aggregate worst case
-- fits: at the fixtures' estimate 4095 that is 4 x USD 0.060051 = USD 0.240204 (fits); at the absolute ceiling it would
-- be USD 0.267984 (does not fit: the job stops, nothing is sent). Expected actual cost about USD 0.12 (run 71: ~0.03/image).
-- Afterwards switch extraction off again (the emergency stop snippet does this too).
do $first$
begin
  update private.extraction_spend_config
     set enabled = true, monthly_allowance_usd = 0.2480, per_business_daily_usd = 0.2480, updated_at = now()
   where id = 1;
  insert into public.audit_log (actor, actor_role, action, details)
  values (null, 'SYSTEM', 'EXTRACTION_TEST_BUDGET_SET', jsonb_build_object('allowance_usd', 0.2480, 'scope', 'first hosted test: P1-P4, RRE Stage 3A Sandbox'));
end
$first$;
select enabled, monthly_allowance_usd, per_business_daily_usd, max_estimate_tokens from private.extraction_spend_config where id = 1;
