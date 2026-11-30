-- Stage 3A — read-only preflight for the founder (run in the SQL Editor BEFORE stage3a_deploy.sql). Changes nothing.
-- 1. Every business, so the founder can confirm which are synthetic test businesses (they start UNCLASSIFIED after
--    the deployment and must be classified SYNTHETIC with founder_set_business_data_class before their next analysis).
-- 2. Screenshot cases by state (VER-C-COMPLEX is expected and is left untouched by Stage 3A).
-- 3. Analyses in progress (must be 0 when deploying).
select 'business' as kind, b.id::text as id, b.name as label, (select count(*) from public.cases c where c.business_id = b.id)::text as detail
from public.businesses b
union all
select 'screenshot_case', c.id::text, c.reference, c.workflow_state::text from public.cases c where c.conversation_source = 'SCREENSHOTS'
union all
select 'analyses_in_progress', '-', '-', (select count(*) from public.analyses where status = 'PENDING')::text
order by 1, 3;
