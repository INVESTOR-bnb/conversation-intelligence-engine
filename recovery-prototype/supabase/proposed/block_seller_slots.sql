-- PROPOSED (not a migration; not applied anywhere; needs founder approval before it is copied into
-- supabase/migrations and deployed).
--
-- Authoritative guard for seller-fill placeholders such as "[SELLER: inspection address]". A draft may one day
-- carry such a slot for the seller to fill; nothing containing one may reach a business. Everything a business
-- sees comes from public.client_recommendations (read through security-definer functions; RLS is founder-only),
-- written only by founder_approve and founder_stop_contact, each of which also writes public.approvals. The
-- business's "I sent it" record (case_messages RECOVERY_SENT) copies approved_message from that table or is the
-- business's own text. Signed-in users have SELECT-only policies on both tables. A CHECK constraint is enforced
-- for every writer (these functions, a direct RPC call, the service role, the SQL editor), on INSERT and on the
-- ON CONFLICT ... DO UPDATE re-approval path alike.
-- ADD CONSTRAINT validates existing rows: if any stored row already contained a slot, this would fail and change
-- nothing (safe). Run the read-only supabase/proposed/preflight_seller_slots.sql first.

alter table public.approvals
  add constraint approvals_no_seller_slot
  check (approved_message is null or approved_message !~* '\[\s*SELLER\s*:');

alter table public.client_recommendations
  add constraint client_recommendations_no_seller_slot
  check ((approved_message is null or approved_message !~* '\[\s*SELLER\s*:')
         and deal_situation !~* '\[\s*SELLER\s*:'
         and next_action !~* '\[\s*SELLER\s*:');
