-- ---------------------------------------------------------------------------
--  66. A target date on shopping items, configured per priority (issue #11)
-- ---------------------------------------------------------------------------
-- When the team wants the thing by. How that date is CHOSEN depends on the
-- priority: an urgent level is picked to the day and only a few days out, a
-- routine one is picked by week and may be weeks away.
--
--   date_granularity  'day'  — any date
--                     'week' — the week, stored as that week's Sunday
--   date_window_days  how far ahead a date may be picked, from today.
--                     null = no limit.
--
-- Safe to run more than once.
-- ---------------------------------------------------------------------------

alter table public.priority_levels
  add column if not exists date_granularity text not null default 'day',
  add column if not exists date_window_days int;

alter table public.priority_levels drop constraint if exists priority_date_granularity;
alter table public.priority_levels add constraint priority_date_granularity
  check (date_granularity in ('day', 'week'));

-- A window of zero days would mean "today only", which is a real answer; a
-- negative one means the date must already have passed, which is not.
alter table public.priority_levels drop constraint if exists priority_date_window;
alter table public.priority_levels add constraint priority_date_window
  check (date_window_days is null or date_window_days >= 0);

alter table public.shopping_items
  add column if not exists target_date date;

-- ---------------------------------------------------------------------------
--  Weekly priorities store the week's Sunday
-- ---------------------------------------------------------------------------
-- Snapped on write rather than rejected. Two reasons it must not reject:
--
--  * A priority's granularity can be changed to 'week' long after items were
--    created against it. Rejecting would make every one of those rows
--    uneditable — a person opening an old item to fix its NAME would be told
--    its date is invalid, with no way to fix it from that form.
--  * The window is deliberately NOT enforced here at all. It governs what can
--    be PICKED today, not what a row may hold: an item created three weeks
--    ago with a date inside the window then is outside it now, and freezing
--    those rows would be a trap set by the passage of time.
--
-- Sunday, not Monday: date_trunc('week') is ISO and lands on Monday, which is
-- the middle of the working week here. Subtracting the day-of-week (Sunday=0)
-- gives the Sunday that starts the week the date falls in.
create or replace function public.snap_shopping_target_date()
returns trigger language plpgsql security definer set search_path = public as $$
declare g text;
begin
  if new.target_date is null or new.priority_level_id is null then
    return new;
  end if;
  select date_granularity into g
    from public.priority_levels where id = new.priority_level_id;
  if g = 'week' then
    new.target_date := new.target_date - extract(dow from new.target_date)::int;
  end if;
  return new;
end $$;

drop trigger if exists trg_snap_shopping_target_date on public.shopping_items;
create trigger trg_snap_shopping_target_date
  before insert or update of target_date, priority_level_id on public.shopping_items
  for each row execute function public.snap_shopping_target_date();

notify pgrst, 'reload schema';

-- Verify:
--   update public.priority_levels set date_granularity = 'week' where name = '<x>';
--   -- then a Wednesday must come back as the Sunday before it:
--   insert into public.shopping_items (..., priority_level_id, target_date)
--   values (..., '<that level>', date '2027-01-06');     -- a Wednesday
--   select target_date from public.shopping_items ...;   -- 2027-01-03, Sunday
