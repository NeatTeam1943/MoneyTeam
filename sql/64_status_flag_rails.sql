-- ---------------------------------------------------------------------------
--  64. Combinations of status flags that contradict each other
-- ---------------------------------------------------------------------------
-- Migration 63 turned the shopping lifecycle into eleven checkboxes per row.
-- Checkboxes are independent, but the things they describe are not: some
-- combinations say two opposite things at once, and the app has to believe
-- both. Nothing stopped them, so this adds the rails.
--
-- Each one below is a combination that makes the app give a WRONG ANSWER or
-- LOSE a row, not merely an odd-looking setup. Anything that is only unusual
-- is deliberately left alone — the point of 63 was to let the team describe a
-- process we did not foresee.
--
-- Safe to run more than once. Run it after 63.
-- ---------------------------------------------------------------------------

create or replace function public.guard_shopping_statuses()
returns trigger language plpgsql security definer set search_path = public as $$
declare n_items bigint; n_left bigint;
begin
  -- ===== deletions and renames (unchanged from 63) =========================
  if tg_op = 'DELETE' then
    select count(*) into n_items from public.shopping_items where status = old.key;
    if n_items > 0 then
      raise exception 'Status "%" is used by % item(s) and cannot be deleted', old.key, n_items
        using hint = 'Move those items to another status first, or deactivate this one instead.';
    end if;
    if old.is_default then
      raise exception 'Status "%" is where new requests start and cannot be deleted', old.key
        using hint = 'Make another status the default first.';
    end if;
    select count(*) into n_left from public.shopping_statuses where key <> old.key;
    if n_left = 0 then
      raise exception 'The last shopping status cannot be deleted';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' and new.key <> old.key then
    select count(*) into n_items from public.shopping_items where status = old.key;
    if n_items > 0 then
      raise exception 'Status "%" is used by % item(s), so its key cannot be renamed',
        old.key, n_items
        using hint = 'Change its label instead — that is the wording the team sees.';
    end if;
  end if;

  -- Moving the default from one status to another.
  --
  -- As 63 shipped this was impossible. Unticking the old default was refused
  -- because no other row carried the flag yet, and ticking the new one first
  -- hit the one-default unique index. There was no order that worked, so the
  -- team could never change where new requests start.
  --
  -- Ticking the new one now clears the old. The inner UPDATE re-enters this
  -- trigger at depth 2, which is how the "something must be the default"
  -- check below knows to stand aside for it.
  if new.is_default
     and (tg_op = 'INSERT' or not old.is_default)
     and pg_trigger_depth() = 1 then
    update public.shopping_statuses set is_default = false
      where is_default and key <> new.key;
  end if;

  if tg_op = 'UPDATE' and old.is_default and not new.is_default
     and pg_trigger_depth() = 1
     and not exists (select 1 from public.shopping_statuses
                      where is_default and key <> old.key) then
    raise exception 'Some status must be the default'
      using hint = 'Tick the default on another status instead — that moves it across in one step.';
  end if;

  -- ===== flag combinations that contradict each other ======================
  -- These run on INSERT too: a new status can be born in a broken state just
  -- as easily as an existing one can be edited into it.

  -- 1. Buyable but not open.
  --    `open` is what budgets.requestedOn() adds up: money the team has said
  --    it intends to spend. `buyable` is the Buy button. A status with the
  --    button and without the total lets someone spend against a budget that
  --    was never told to expect it — the plan reads 0 while 3,000 is one
  --    click away. Measured, not guessed.
  if new.is_buyable and not new.is_open then
    raise exception 'A status you can buy from must also count as open: "%"', new.key
      using hint = 'Either tick "counts as still requested", or untick "can be turned into a purchase". Otherwise the budget will not expect the money that this status can spend.';
  end if;

  -- 2. Open and closed at once.
  --    `open` means still outstanding; `is_muted` means finished with — the
  --    row greys out and drops from the default view. Together, an item is
  --    counted as money still to spend while being hidden from the list where
  --    anyone would go looking for it.
  if new.is_open and new.is_muted then
    raise exception 'A status cannot be both open and closed: "%"', new.key
      using hint = 'Untick one of "counts as still requested" / "counts as closed".';
  end if;

  -- 3. The default status, marked closed.
  --    Every new request is born into the default. If that status is muted,
  --    the request is greyed out and filtered out the moment it is created:
  --    the person who added it opens the list and their item is not there.
  if new.is_default and new.is_muted then
    raise exception 'The status new requests start in cannot be marked closed: "%"', new.key
      using hint = 'A new request would be hidden from the list as soon as it is added.';
  end if;

  -- 4. The default status, deactivated.
  if new.is_default and not new.is_active then
    raise exception 'The status new requests start in cannot be deactivated: "%"', new.key
      using hint = 'Make another status the default first.';
  end if;

  -- 5. A permission that can never apply.
  --    allowedStatusesFor() offers a finance lead the statuses that are BOTH
  --    settable by them and selectable at all. Ticking the permission on a
  --    status that is not offered does nothing a user can see, while the
  --    database guard would allow it — the app and the database would
  --    disagree about the same row, which is the drift migration 63 existed
  --    to remove.
  if new.finance_lead_may_set and not new.is_selectable then
    raise exception 'A status the finance lead may set must be offered in the picker: "%"', new.key
      using hint = 'Tick "offered in the picker", or untick the finance lead permission — as it stands the permission can never be used.';
  end if;

  return new;
end $$;

drop trigger if exists trg_guard_shopping_statuses on public.shopping_statuses;
create trigger trg_guard_shopping_statuses
  before insert or update or delete on public.shopping_statuses
  for each row execute function public.guard_shopping_statuses();

-- The eight seeded statuses all satisfy every rule above; this fails loudly
-- rather than leaving a contradiction in place if that ever stops being true.
do $$
declare bad text;
begin
  select string_agg(key, ', ') into bad from public.shopping_statuses
  where (is_buyable and not is_open)
     or (is_open and is_muted)
     or (is_default and is_muted)
     or (is_default and not is_active)
     or (finance_lead_may_set and not is_selectable);
  if bad is not null then
    raise exception 'Existing statuses already break the new rules: %', bad;
  end if;
end $$;

notify pgrst, 'reload schema';
