-- ============================================================================
--  Migration 59 — saved filters for the shopping list.
--
--  Run after 58. Safe to re-run.
--
--  The list is worked through in the same few ways every week — what is
--  waiting for a mentor, what FRC still needs, what has no price on it yet —
--  and each of those meant setting three dropdowns again from scratch. A
--  saved filter is that combination under a name.
--
--  Deliberately NOT per-season. Statuses are an enum, and categories and
--  priority levels are season-independent lookups, so a filter saved in one
--  season is still meaningful in the next. Tying it to a season would mean
--  re-creating the same filters every year for no gain.
--
--  Shared with the team rather than private, like every other list the team
--  maintains in Settings. Any member can apply one; mentors curate them, so
--  the dropdown does not fill up with half-finished attempts.
-- ============================================================================

create table if not exists public.shopping_filters (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  -- The filter itself: statuses, priority levels, categories, the price
  -- filter and the sort. Stored as one document because it is read and
  -- written whole and never queried by its parts — a column per filter would
  -- need a migration every time the list grows a new one.
  --
  -- Defaulted rather than required: a row created from Settings before anyone
  -- has saved a filter would otherwise carry a null and apply nothing with no
  -- hint as to why. An empty document means "no filters", which is a sensible
  -- thing for a saved filter to mean and is exactly what the screen does.
  payload    jsonb not null default '{}'::jsonb,
  -- The order they appear in the picker, same convention as priority_levels
  -- and payment_methods, so the most-used one can be put first.
  rank       int  not null default 0,
  is_active  boolean not null default true,
  created_by uuid references public.members(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.shopping_filters enable row level security;
alter table public.shopping_filters force  row level security;

drop policy if exists shopping_filters_read  on public.shopping_filters;
drop policy if exists shopping_filters_write on public.shopping_filters;

-- Read by any member: a student working the list benefits from the same
-- shortcuts as a mentor.
create policy shopping_filters_read on public.shopping_filters
  for select using (public.member_role() is not null);
create policy shopping_filters_write on public.shopping_filters
  for all using (public.member_role() = 'mentor')
          with check (public.member_role() = 'mentor');

grant select, insert, update, delete on public.shopping_filters to authenticated;

notify pgrst, 'reload schema';

-- Verify:
--   select name, rank, is_active, payload from public.shopping_filters
--    order by rank, name;
