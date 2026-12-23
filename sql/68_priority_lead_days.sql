-- ---------------------------------------------------------------------------
--  68. The priority's day count is a LEAD TIME, not a deadline (issue #18)
-- ---------------------------------------------------------------------------
-- Issue #11 asked to set "מאיזה טווח אפשר לבחור תאריך" — FROM which range a
-- date may be chosen. It was built as "until when": the number was read as
-- how far ahead you may pick, so a priority set to 60 days let you ask for
-- this week, which is the opposite of what it means.
--
-- It is the time it takes to actually get the thing. "צריך דחוף" set to 3
-- days means the earliest it can be asked for is three days out; "נחמד שיהיה
-- אם אפשר" set to 60 means it cannot be asked for sooner than that. There is
-- no upper limit — a team may want something next season.
--
-- The stored numbers are already what the team meant, so no value changes.
-- Only the column's NAME was wrong, and a column called "window" that means
-- "lead time" is how the next person gets this wrong again.
--
-- Safe to run more than once.
-- ---------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'priority_levels'
                and column_name = 'date_window_days')
     and not exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'priority_levels'
                and column_name = 'date_lead_days') then
    alter table public.priority_levels rename column date_window_days to date_lead_days;
  end if;
end $$;

alter table public.priority_levels
  add column if not exists date_lead_days int;

alter table public.priority_levels drop constraint if exists priority_date_window;
alter table public.priority_levels drop constraint if exists priority_date_lead;
alter table public.priority_levels add constraint priority_date_lead
  check (date_lead_days is null or date_lead_days >= 0);

notify pgrst, 'reload schema';

-- Verify:
--   select name, date_granularity, date_lead_days from public.priority_levels order by rank;
