-- ---------------------------------------------------------------------------
--  69. Whether a priority wants a target date at all
-- ---------------------------------------------------------------------------
-- Two requests from the same thought: some priorities must carry a date, and
-- some should not carry one at all.
--
--   'required'  a date must be given. "צריך דחוף" without one says nothing.
--   'optional'  a date may be given. The behaviour so far, and the default.
--   'none'      a date does not apply. The field is not shown, and moving an
--               item to this priority clears whatever date it had — a item
--               pushed to "להשלים" is no longer promised for any week, and
--               leaving the old date there would be a promise nobody made.
--
-- One column rather than two flags: "is a date required" and "does a date
-- apply" are the same question asked at three levels, and as two booleans
-- they would have a fourth, meaningless combination — not required, does not
-- apply, but still shown.
--
-- Safe to run more than once.
-- ---------------------------------------------------------------------------

alter table public.priority_levels
  add column if not exists target_date_mode text not null default 'optional';

alter table public.priority_levels drop constraint if exists priority_target_date_mode;
alter table public.priority_levels add constraint priority_target_date_mode
  check (target_date_mode in ('none', 'optional', 'required'));

-- A priority that takes no date has no lead time to speak of either; leaving
-- a stale number there would show a date rule on a priority that has no date.
update public.priority_levels
   set date_lead_days = null
 where target_date_mode = 'none' and date_lead_days is not null;

-- Items already filed under a 'none' priority are NOT cleared here. Clearing
-- is something the person does by moving an item, with the form telling them
-- it happened; doing it silently to existing rows would erase dates the team
-- set on purpose, with no record and no way back.

notify pgrst, 'reload schema';

-- Verify:
--   select name, target_date_mode, date_lead_days from public.priority_levels order by rank;
