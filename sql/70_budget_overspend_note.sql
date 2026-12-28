-- ============================================================================
--  Migration 70 — why a budget went over.
--
--  A budget that is over says by how much, and nothing about why. "FTC
--  uniforms are over because there are more students" lived in somebody's head.
--
--  One editable note on the budget itself, not a log: it explains the state
--  the budget is in now, and is corrected or cleared as that changes. The
--  record of decisions to move a ceiling stays in budget_raise_requests. An
--  explanation does not raise the ceiling and does not cancel the overspend.
--
--  No new policy: whoever may edit a budget (budgets_write) may explain it.
--  The season lock does not block it either — guard_budget_lock (migration 40)
--  freezes only the AMOUNT, and a locked season is when this matters most.
--
--  Guests do not see it: budgets_guest names its columns, and free text may
--  mention people.
--
--  Safe to run more than once.
-- ============================================================================

alter table public.budgets
  add column if not exists overspend_note text;

comment on column public.budgets.overspend_note is
  'Why this budget is over, in the team''s words. Shown only while spend
   exceeds the amount. Editable; null when there is no explanation.';

notify pgrst, 'reload schema';

-- Verify:
--   select id, amount, overspend_note from public.budgets where overspend_note is not null;
