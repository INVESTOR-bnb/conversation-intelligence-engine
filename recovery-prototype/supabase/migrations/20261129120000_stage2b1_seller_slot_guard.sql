-- Stage 2B-1 — authoritative guard against seller-fill placeholders such as "[SELLER: inspection address]".
--
-- Nothing containing such a placeholder may reach a business. Everything a business sees comes from
-- public.client_recommendations (read through security-definer functions; RLS is founder-only), written only by
-- public.founder_approve and public.founder_stop_contact, each of which also writes public.approvals. The business's
-- "I sent it" record (case_messages RECOVERY_SENT) copies approved_message from client_recommendations or is the
-- business's own text. A CHECK constraint is enforced for every writer (these functions, a direct RPC call, the
-- service role, the SQL editor), on INSERT and on the ON CONFLICT ... DO UPDATE re-approval path alike.
--
-- Adds two CHECK constraints and nothing else: no function, policy, privilege, setting or record changes.
-- ADD CONSTRAINT validates every existing row; if any row contained a placeholder the statement fails and
-- changes nothing.

alter table public.approvals
  add constraint approvals_no_seller_slot
  check (approved_message is null or approved_message !~* '\[\s*SELLER\s*:');

alter table public.client_recommendations
  add constraint client_recommendations_no_seller_slot
  check ((approved_message is null or approved_message !~* '\[\s*SELLER\s*:')
         and deal_situation !~* '\[\s*SELLER\s*:'
         and next_action !~* '\[\s*SELLER\s*:');
