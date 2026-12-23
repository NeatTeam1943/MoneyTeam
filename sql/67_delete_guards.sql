-- ---------------------------------------------------------------------------
--  67. Deleting things that are in use
-- ---------------------------------------------------------------------------
-- Three problems, found while answering "what happens if someone deletes a
-- priority level that items already use?".
--
--   1. A BEFORE DELETE trigger that returned NULL, silently cancelling the
--      deletion — and, through that, breaking a foreign key's guarantee.
--   2. Deleting a category was wired to delete its budget with it.
--   3. Priorities and categories cannot be retired, only deleted, and once
--      something has been bought against them they cannot be deleted either.
--
-- Safe to run more than once. Existing data is read and reported, never
-- changed.
-- ---------------------------------------------------------------------------


-- ---------------------------------------------------------------------------
--  1. The guard that cancelled deletions
-- ---------------------------------------------------------------------------
-- guard_budget_lock runs BEFORE INSERT OR UPDATE OR DELETE. Its first branch —
-- the season is not locked, which is the ordinary case — ended in `return
-- new`. On a DELETE, `new` is NULL, and a BEFORE trigger that returns NULL
-- cancels the row operation. Two consequences, both silent:
--
--   * A budget could not be deleted at all while its season was unlocked.
--     No error, no row removed; the person clicked delete and nothing
--     happened. (Verified: DELETE 0, row still present.)
--
--   * It broke the FOREIGN KEY. budgets.category_id was ON DELETE CASCADE,
--     so deleting a category asked Postgres to delete its budgets; the
--     trigger cancelled that, and the budget was left pointing at a category
--     row that no longer existed — the exact state the key is there to make
--     impossible. (Verified: category gone, budget present, category_rows 0.)
--
-- The function already ends in `return coalesce(new, old)`. Only the early
-- exit was wrong, and it was the branch almost every call takes.
create or replace function public.guard_budget_lock()
returns trigger language plpgsql as $$
declare v_locked boolean;
begin
  select budgets_locked into v_locked
    from public.seasons where id = coalesce(new.season_id, old.season_id);

  -- coalesce(new, old), not new: on DELETE, new is NULL, and returning NULL
  -- from a BEFORE trigger silently cancels the delete.
  if not coalesce(v_locked, false) then
    return coalesce(new, old);
  end if;

  if coalesce(current_setting('app.applying_budget_raise', true), 'off') = 'on' then
    return coalesce(new, old);
  end if;

  -- Only the AMOUNT is frozen. Re-scoping a budget or attaching working to it
  -- is not spending money and stays open.
  if tg_op = 'UPDATE' and new.amount is distinct from old.amount then
    raise exception 'Budgets are locked for this season. A mentor can unlock, or you can request a raise.';
  end if;

  if tg_op = 'INSERT' then
    raise exception 'Budgets are locked for this season; a new budget cannot be added.';
  end if;

  if tg_op = 'DELETE' then
    raise exception 'Budgets are locked for this season.';
  end if;

  return coalesce(new, old);
end $$;


-- ---------------------------------------------------------------------------
--  2. Budgets that are already orphaned
-- ---------------------------------------------------------------------------
-- Reported, not repaired. A budget is a planned amount somebody decided on;
-- re-pointing it at a category this migration invents would be guessing at a
-- decision, and deleting it would be destroying one. They are listed here so
-- the team can decide for itself.
do $$
declare n bigint; ids text;
begin
  select count(*), string_agg(b.id::text || ' (' || b.amount || ')', ', ')
    into n, ids
  from public.budgets b
  where b.category_id is not null
    and not exists (select 1 from public.categories c where c.id = b.category_id);

  if n > 0 then
    raise warning 'ORPHANED BUDGETS: % budget(s) point at a category that no longer exists.', n;
    raise warning '  %', ids;
    raise warning '  Left untouched on purpose. To see them:';
    raise warning '    select b.* from public.budgets b where b.category_id is not null';
    raise warning '      and not exists (select 1 from public.categories c where c.id = b.category_id);';
  else
    raise notice 'No orphaned budgets.';
  end if;
end $$;


-- ---------------------------------------------------------------------------
--  3. Deleting a category no longer deletes its budget
-- ---------------------------------------------------------------------------
-- ON DELETE CASCADE on money is the wrong default. A category is a label; a
-- budget is an amount the team committed to and measured itself against.
-- Removing the label should not remove the commitment, and certainly not
-- without saying so.
--
-- NOT VALID: the new constraint applies to every row written from now on, and
-- existing orphans are left where they are — which is what makes the report
-- above honest rather than a prelude to deleting them.
alter table public.budgets drop constraint if exists budgets_category_id_fkey;
alter table public.budgets add constraint budgets_category_id_fkey
  foreign key (category_id) references public.categories(id)
  not valid;


-- ---------------------------------------------------------------------------
--  4. Retiring a priority or a category
-- ---------------------------------------------------------------------------
-- Every other list in Settings — accounts, income sources, vendors, payment
-- methods, statuses, templates — can be switched off. Priorities and
-- categories could only be deleted, and anything a purchase has been made
-- against can never be deleted, because its history is a record of what the
-- team decided at the time and must not be rewritten to tidy a list.
--
-- So in practice a priority became permanent the moment the first item filed
-- under it was bought, and the list could only ever grow.
alter table public.priority_levels
  add column if not exists is_active boolean not null default true;
alter table public.categories
  add column if not exists is_active boolean not null default true;


-- ---------------------------------------------------------------------------
--  5. Saying why, in place of a foreign-key error
-- ---------------------------------------------------------------------------
-- Without these, deleting a priority in use produced:
--
--   update or delete on table "priority_levels" violates foreign key
--   constraint "shopping_items_priority_level_id_fkey" on table "shopping_items"
--
-- which names two tables the reader has never heard of and does not say what
-- to do. The statuses have had a guard like this since migration 63; these
-- are the same idea for the two lists that lacked one.
create or replace function public.guard_priority_delete()
returns trigger language plpgsql security definer set search_path = public as $$
declare n bigint;
begin
  select count(*) into n from public.shopping_items where priority_level_id = old.id;
  if n > 0 then
    raise exception 'Priority "%" is used by % item(s) and cannot be deleted', old.name, n
      using hint = 'Items that were already bought keep this priority as a record of what was decided. Switch it off instead — it then disappears from new requests and the history still reads correctly.';
  end if;
  return old;
end $$;

drop trigger if exists trg_guard_priority_delete on public.priority_levels;
create trigger trg_guard_priority_delete
  before delete on public.priority_levels
  for each row execute function public.guard_priority_delete();


create or replace function public.guard_category_delete()
returns trigger language plpgsql security definer set search_path = public as $$
declare n_budgets bigint; n_items bigint; n_tx bigint;
begin
  select count(*) into n_budgets from public.budgets where category_id = old.id;
  select count(*) into n_items   from public.shopping_items where category_id = old.id;
  select count(*) into n_tx      from public.transactions where category_id = old.id;

  if n_budgets + n_items + n_tx > 0 then
    raise exception
      'Category "%" is in use and cannot be deleted: % budget(s), % shopping item(s), % transaction(s)',
      old.name, n_budgets, n_items, n_tx
      using hint = 'Switch it off instead — it then disappears from new entries and everything already recorded against it still reads correctly.';
  end if;
  return old;
end $$;

drop trigger if exists trg_guard_category_delete on public.categories;
create trigger trg_guard_category_delete
  before delete on public.categories
  for each row execute function public.guard_category_delete();


notify pgrst, 'reload schema';

-- Verify:
--   -- a budget can be deleted again when its season is unlocked:
--   delete from public.budgets where id = '<unused budget>';     -- DELETE 1
--   -- a category with a budget is refused, by name, with a count:
--   delete from public.categories where id = '<category with a budget>';
--   -- and a priority that items use says how many:
--   delete from public.priority_levels where id = '<priority in use>';
