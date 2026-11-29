-- PROPOSED (not a migration; not applied anywhere; needs founder approval before it is copied into
-- supabase/migrations and deployed).
--
-- Authoritative guard for seller-fill placeholders such as "[SELLER: inspection address]". A draft may one day
-- carry such a slot for the seller to fill; nothing containing one may reach a business. Everything a business
-- sees comes from public.client_recommendations, written only by founder_approve / founder_mark_red (signed-in
-- users have SELECT-only policies on approvals and client_recommendations). Table CHECK constraints therefore
-- cover every write path, including a direct RPC call that bypasses the frontend's validation.
-- ADD CONSTRAINT validates existing rows: if any stored row already contained a slot, this would fail (safe).

alter table public.approvals
  add constraint approvals_no_seller_slot
  check (approved_message is null or approved_message !~* '\[\s*SELLER\s*:');

alter table public.client_recommendations
  add constraint client_recommendations_no_seller_slot
  check ((approved_message is null or approved_message !~* '\[\s*SELLER\s*:')
         and deal_situation !~* '\[\s*SELLER\s*:'
         and next_action !~* '\[\s*SELLER\s*:');
