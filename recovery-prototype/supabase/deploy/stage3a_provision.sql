-- Stage 3A deployment, step "provision" (after the functions, before "classify"). Creates the isolated synthetic test
-- business named in supabase/deploy/stage3a-deploy.json — with a FIXED id, so it is created at most once — and links
-- ONE already-invited synthetic account to it as a client member, through the same tables and audit actions the founder
-- screens use (founder_create_business / founder_add_member). Idempotent: a repeated run changes nothing.
-- It never touches any other business, member, case, analysis, spending record or storage object, and it refuses
-- (changing nothing, one transaction) unless the business is new or already exactly this sandbox with ZERO cases.
-- The deployment script replaces __BUSINESS_ID__, __BUSINESS_NAME__ and __MEMBER_USER_ID__ with validated values.
do $provision$
declare
  v_name text;
  v_user record;
  v_member_of uuid;
begin
  -- the business: new, or exactly this sandbox and still empty
  select name into v_name from public.businesses where id = '__BUSINESS_ID__'::uuid for update;
  if found and v_name <> '__BUSINESS_NAME__' then raise exception 'RRE_PROVISION: the sandbox id exists under another name; refusing'; end if;
  if exists (select 1 from public.businesses where name = '__BUSINESS_NAME__' and id <> '__BUSINESS_ID__'::uuid) then
    raise exception 'RRE_PROVISION: another business already uses the sandbox name; refusing';
  end if;
  if v_name is null then
    insert into public.businesses (id, name, industry, currency) values ('__BUSINESS_ID__'::uuid, '__BUSINESS_NAME__', 'Synthetic test (Stage 3A)', 'NGN');
    perform private.audit('BUSINESS_CREATED', null, '__BUSINESS_ID__'::uuid, 'SYSTEM', 'Isolated synthetic test business (Stage 3A deployment)',
      jsonb_build_object('via', 'stage3a-deploy provision'));
  end if;
  if exists (select 1 from public.cases where business_id = '__BUSINESS_ID__'::uuid) then
    raise exception 'RRE_PROVISION: the sandbox already has cases; refusing';
  end if;

  -- the member: an existing, invited, confirmed account that has set a password and signed in; not the founder;
  -- not a member of any other business (a user belongs to exactly one business)
  select u.id, u.email_confirmed_at, u.last_sign_in_at, coalesce(u.encrypted_password, '') <> '' as has_password
    into v_user from auth.users u where u.id = '__MEMBER_USER_ID__'::uuid;
  if not found then raise exception 'RRE_PROVISION: the sandbox member account does not exist (invite it first)'; end if;
  if v_user.email_confirmed_at is null or not v_user.has_password or v_user.last_sign_in_at is null then
    raise exception 'RRE_PROVISION: the sandbox member account has not finished its invitation (confirm, set a password, sign in once)';
  end if;
  if exists (select 1 from public.founders where user_id = v_user.id) then raise exception 'RRE_PROVISION: the founder cannot be the sandbox member'; end if;
  select business_id into v_member_of from public.business_members where user_id = v_user.id;
  if v_member_of is not null and v_member_of <> '__BUSINESS_ID__'::uuid then
    raise exception 'RRE_PROVISION: the sandbox member account already belongs to another business; refusing';
  end if;
  if v_member_of is null then
    insert into public.business_members (business_id, user_id) values ('__BUSINESS_ID__'::uuid, v_user.id);
    perform private.audit('MEMBER_ADDED', null, '__BUSINESS_ID__'::uuid, 'SYSTEM', null,
      jsonb_build_object('user_id', v_user.id, 'via', 'stage3a-deploy provision'));
  end if;
end
$provision$;
