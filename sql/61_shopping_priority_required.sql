-- ============================================================================
--  Migration 61 — a shopping request must name its priority.
--
--  Run after 60. Safe to re-run.
--
--  THE BUG. Items were turning up on the list with no priority at all. The
--  form has required one since October, so something is getting past it —
--  most likely the "duplicate row" button, which copies an older item's
--  fields including a priority that was never set, but it could as easily be
--  the moment before the lookups have loaded, when the form has no levels to
--  offer and lets the save through.
--
--  Rather than guess which path it was and patch that one, the rule goes
--  where no path can go around it. A screen can be bypassed; a trigger cannot.
--
--  WHY A TRIGGER AND NOT A CHECK CONSTRAINT.
--
--  `check (priority_level_id is not null)` would be simpler and wrong twice
--  over. It would reject the rows already in the table that have no priority
--  — history that is not ours to rewrite — unless added NOT VALID, and more
--  importantly it cannot see whether there are any priority levels to choose
--  from. A team that has not set any up, or that deactivated the last one,
--  would be unable to add anything to the list at all: an error with nothing
--  the user could do about it.
--
--  The trigger asks that question. It fires only while at least one level
--  exists, which is exactly the condition the form uses to decide whether to
--  insist — so the two agree, and the rule disappears by itself for a team
--  that has no levels at all.
--
--  Existing rows are left alone. The trigger is on INSERT and on an UPDATE
--  that clears the field; editing an old row for some unrelated reason does
--  not force someone to invent a priority for it.
-- ============================================================================

create or replace function public.shopping_priority_required()
returns trigger
language plpgsql
as $$
begin
  -- `priority_levels` has no is_active column: the list is short and the
  -- team deletes a level rather than retiring it. The question is simply
  -- whether any level exists to choose from.
  if new.priority_level_id is null
     and exists (select 1 from public.priority_levels) then
    raise exception
      'A shopping item needs a priority level (priority_level_id is null).'
      using hint = 'Pick one of the priority levels, or remove them all if the team does not use priorities.';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_shopping_priority_required on public.shopping_items;
create trigger trg_shopping_priority_required
  before insert or update of priority_level_id on public.shopping_items
  for each row execute function public.shopping_priority_required();

-- Verify:
--   -- refused while any level exists:
--   insert into public.shopping_items (season_id, name, status)
--     values ((select id from public.seasons limit 1), 'no priority', 'pending_approval');
--
--   -- rows that predate the rule are untouched:
--   select count(*) as legacy_without_priority
--     from public.shopping_items where priority_level_id is null;
