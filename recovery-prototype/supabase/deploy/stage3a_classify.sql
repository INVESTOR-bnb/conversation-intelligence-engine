-- Stage 3A deployment, step "classify" (after the migration, the functions and "provision"). Marks exactly ONE business —
-- the approved synthetic test business named in supabase/deploy/stage3a-deploy.json — as SYNTHETIC. Every other
-- business keeps UNCLASSIFIED (refused for analysis and extraction: fail closed). The deployment script replaces
-- __BUSINESS_ID__ with that validated UUID and __BUSINESS_NAME__ with its approved name before sending.
do $classify$
declare
  v_old text;
begin
  select data_class into v_old from public.businesses where id = '__BUSINESS_ID__'::uuid and name = '__BUSINESS_NAME__' for update;
  if not found then raise exception 'RRE_CLASSIFY: the approved business (id and name) was not found'; end if;
  if v_old = 'REAL' then raise exception 'RRE_CLASSIFY: the approved business is classified REAL; refusing'; end if;
  -- only an EMPTY business may become SYNTHETIC here: no existing business with data is ever classified by the deployment
  if exists (select 1 from public.cases where business_id = '__BUSINESS_ID__'::uuid) then
    raise exception 'RRE_CLASSIFY: the approved business has cases; only the empty sandbox may be classified; refusing';
  end if;
  update public.businesses set data_class = 'SYNTHETIC' where id = '__BUSINESS_ID__'::uuid;
  perform private.audit('BUSINESS_DATA_CLASS_SET', null, '__BUSINESS_ID__'::uuid, 'SYSTEM', 'Approved synthetic test business (Stage 3A deployment)',
    jsonb_build_object('from', v_old, 'to', 'SYNTHETIC', 'via', 'stage3a-deploy'));
end
$classify$;
