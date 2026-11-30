-- Stage 3A — raw-answer retention (approved: 30 days after the business confirmed the transcript).
-- Run in the Supabase SQL Editor of the STAGING project. Step 1 changes nothing; step 2 deletes only the raw model
-- answer TEXT of cases confirmed more than 30 days ago. Kept: every transcript version and head, every message,
-- every analysis and manifest, every image row (cost, usage, request id, the answer's SHA-256) and the audit log.
-- Raw answers of cases that were never confirmed are kept (founder-only) until the case is deleted.

-- 1. Dry run (changes nothing): how many raw answers are eligible
select private.purge_expired_raw_answers(true);

-- 2. Delete them (uncomment to run; audited as RAW_ANSWERS_PURGED)
-- select private.purge_expired_raw_answers(false);
