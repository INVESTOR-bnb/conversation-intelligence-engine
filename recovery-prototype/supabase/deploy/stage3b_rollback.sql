-- Stage 3B ROLLBACK (single transaction; needs approval). Restores the 2A contract function by name, removes the
-- Stage 3B rules and restores the Stage 3A transcript header. Changes no data. Refuses while an analysis is running.
begin;
do $pre$
begin
  if to_regprocedure('private.analysis_output_problems_2a(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb)') is null then
    raise exception 'ROLLBACK REFUSED (nothing changed): Stage 3B is not installed';
  end if;
  if exists (select 1 from public.analyses where status = 'PENDING') then
    raise exception 'ROLLBACK REFUSED (nothing changed): an analysis is in progress';
  end if;
end
$pre$;
drop function private.analysis_output_problems(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb);
alter function private.analysis_output_problems_2a(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb) rename to analysis_output_problems;
drop function private.bdi_output_problems(public.analyses, public.analysis_status, jsonb);
drop function private.ac_transcript_speakers(uuid, text);
create or replace function private.render_transcript(p_t jsonb, p_version integer, p_screenshots integer, p_at timestamptz) returns text
language plpgsql immutable set search_path = '' as $$
declare
  v_lines text[] := '{}';
  v_m jsonb;
  v_label text;
  v_line text;
  v_when text;
  v_flags jsonb;
begin
  v_lines := array_append(v_lines, format('RRE confirmed transcript v%s · %s messages · from %s screenshot(s) · confirmed by the business %s',
    p_version, jsonb_array_length(p_t -> 'messages'), p_screenshots, to_char(p_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI "UTC"')));
  for v_m in select * from jsonb_array_elements(p_t -> 'messages') loop
    v_flags := coalesce(v_m -> 'flags', '[]'::jsonb);
    v_label := case v_m ->> 'speaker' when 'SELLER' then 'BUSINESS' when 'PROSPECT' then 'CUSTOMER' when 'SYSTEM' then 'SYSTEM'
                 when 'OTHER' then 'OTHER PERSON' || coalesce(' (' || nullif(v_m ->> 'sender_label', '') || ')', '')
                 else 'UNCLEAR SPEAKER' end;
    v_when := nullif(btrim(concat_ws(' ', nullif(v_m ->> 'date_label', ''), nullif(v_m ->> 'time_raw', ''))), '');
    v_line := format('[%s] %s', coalesce(v_m ->> 'seq', '?'), v_label) || coalesce(' · ' || v_when, '');
    if v_flags ? 'FORWARDED' then v_line := v_line || ' · FORWARDED (not written by this sender)'; end if;
    if v_flags ? 'EDITED' then v_line := v_line || ' · EDITED'; end if;
    if v_flags ? 'CROPPED_TOP' then v_line := v_line || ' · CUT OFF at the top of the screenshot (visible part only)'; end if;
    if v_flags ? 'CROPPED_BOTTOM' then v_line := v_line || ' · CUT OFF at the bottom of the screenshot (visible part only)'; end if;
    if v_flags ? 'ILLEGIBLE_PART' then v_line := v_line || ' · PARTLY ILLEGIBLE'; end if;
    if coalesce((v_m ->> 'added_by_business')::boolean, false) then v_line := v_line || ' · ADDED BY THE BUSINESS'; end if;
    if jsonb_typeof(v_m -> 'quoted') = 'object' then
      v_line := v_line || format(' · replying to %s: "%s"', coalesce(nullif(v_m -> 'quoted' ->> 'sender_label', ''), 'an earlier message'),
                                 coalesce(v_m -> 'quoted' ->> 'text', ''));
    end if;
    v_line := v_line || case v_m ->> 'kind'
      when 'TEXT' then format(' · "%s"', v_m ->> 'text')
      when 'MEDIA_PLACEHOLDER' then format(' · EVENT media or document shared (screenshot shows: "%s")', v_m ->> 'text')
      when 'DELETED' then format(' · EVENT deleted message (screenshot shows: "%s")', v_m ->> 'text')
      when 'CALL' then format(' · EVENT call (screenshot shows: "%s")', v_m ->> 'text')
      when 'SYSTEM' then format(' · EVENT system notice (screenshot shows: "%s")', v_m ->> 'text')
      else format(' · EVENT unreadable screenshot (%s)', v_m ->> 'text') end;
    if jsonb_typeof(v_m -> 'reactions') = 'array' and jsonb_array_length(v_m -> 'reactions') > 0 then
      v_line := v_line || ' · reactions: ' || (select string_agg(r #>> '{}', ' ') from jsonb_array_elements(v_m -> 'reactions') r);
    end if;
    v_lines := array_append(v_lines, v_line);
  end loop;
  return array_to_string(v_lines, E'\n');
end $$;
insert into public.audit_log (actor, actor_role, action, details)
values (null, 'SYSTEM', 'SCHEMA_ROLLED_BACK', jsonb_build_object('stage', '3B'));
commit;
-- END OF ROLLBACK FILE
