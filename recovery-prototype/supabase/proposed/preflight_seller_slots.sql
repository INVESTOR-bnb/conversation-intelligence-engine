-- READ-ONLY PREFLIGHT for the Stage 2B-1 seller-placeholder guard (migration 20261129120000_stage2b1_seller_slot_guard.sql;
-- deployment file supabase/deploy/stage2b1_deploy.sql, which repeats this check and refuses if any row matches). One SELECT; changes nothing.
-- Run it (Supabase dashboard → SQL Editor) before the guard is approved. Expected result: four rows, every
-- "incompatible_rows" = 0. Any non-zero row is an existing record the guard would refuse; ADD CONSTRAINT would then
-- fail and change nothing, and the record must be reviewed by the founder first (never edited automatically).
-- Returns counts and, for any match, the affected case ids only (no message content).
select t.table_name, t.column_name, count(*) filter (where t.hit) as incompatible_rows,
       coalesce(string_agg(t.case_id::text, ', ' order by t.case_id) filter (where t.hit), '') as case_ids
from (
  select 'approvals' as table_name, 'approved_message' as column_name, case_id, approved_message ~* '\[\s*SELLER\s*:' as hit from public.approvals
  union all select 'client_recommendations', 'approved_message', case_id, approved_message ~* '\[\s*SELLER\s*:' from public.client_recommendations
  union all select 'client_recommendations', 'deal_situation', case_id, deal_situation ~* '\[\s*SELLER\s*:' from public.client_recommendations
  union all select 'client_recommendations', 'next_action', case_id, next_action ~* '\[\s*SELLER\s*:' from public.client_recommendations
  union all select x.* from (values ('approvals', 'approved_message', null::uuid, false), ('client_recommendations', 'approved_message', null, false),
                                    ('client_recommendations', 'deal_situation', null, false), ('client_recommendations', 'next_action', null, false)) x
) t
group by t.table_name, t.column_name
order by t.table_name, t.column_name;
