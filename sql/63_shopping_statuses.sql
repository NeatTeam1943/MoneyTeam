-- ============================================================================
--  Migration 63 — the shopping lifecycle becomes data.
--
--  Run after 62. Safe to re-run.
--
--  (This replaces an earlier draft of 63 called 63_shopping_status_display.sql,
--  which only let the statuses be restyled. If that file was already run, this
--  one removes the table it created. Delete the old file; it is superseded.)
--
--  WHAT CHANGES. `shopping_items.status` was a PostgreSQL enum, and the rules
--  about what each value MEANS lived in two places that could not see each
--  other: a trigger here, and a set of hard-coded lists in the app. Adding a
--  status meant editing an enum, a trigger and three JavaScript constants in
--  step, so in practice nobody added one.
--
--  Now there is a table. Each status carries its own answers to the questions
--  the system actually asks about it:
--
--    is_selectable         offered in the status picker at all
--    is_open               still wanted — counts toward "requested" and the
--                          funding gap
--    is_buyable            can be turned into a purchase from the list
--    is_muted              drawn as finished: greyed, pushed back
--    rank                  how far along the chain it sits; a move that does
--                          not increase it is a step backwards and asks for a
--                          written reason
--    finance_lead_may_set  a finance lead may move a request INTO it
--    is_mentor_decided     once a request is in it, only a mentor may move it
--                          out — this is what stops a finance lead cancelling
--                          something already approved and paid for
--    is_default            where a newly raised request starts
--
--  The guard trigger below reads those columns instead of naming statuses, so
--  a status added in Settings arrives with its permissions already enforced
--  rather than falling into a gap no rule covers.
--
--  WHAT IS STILL NOT NEGOTIABLE. A mentor decides. The trigger lets a mentor
--  do anything and asks the table about everyone else; no flag can grant a
--  student the right to set a status, and `finance_lead_may_set` is only ever
--  consulted for someone who actually is the finance lead.
--
--  SAFETY RAILS, because this list can now be edited:
--    * a status in use cannot be deleted (the items point at it);
--    * the default status cannot be deleted;
--    * there is always exactly one default;
--    * the last status cannot be deleted.
--  Each is enforced here, not in the screen, because the screen is not the
--  only way in.
-- ============================================================================

-- ---------------------------------------------------------------------------
--  1) The table
-- ---------------------------------------------------------------------------
create table if not exists public.shopping_statuses (
  -- The slug stored on every item. Stable: renaming a status for the team is
  -- done through `label`, so the key an item carries never has to change.
  key         text primary key check (key ~ '^[a-z][a-z0-9_]*$'),
  label       text not null,
  color       text,
  -- Position in the chain, and the order the picker lists them in. Two
  -- statuses may share a rank when they are different queues at the same
  -- stage — waiting_finance and waiting_sponsor do — so moving between them
  -- counts as sideways, not forward, and asks for a reason.
  rank        int  not null default 0,

  is_selectable        boolean not null default true,
  is_open              boolean not null default false,
  is_buyable           boolean not null default false,
  is_muted             boolean not null default false,
  finance_lead_may_set boolean not null default false,
  is_mentor_decided    boolean not null default false,
  is_default           boolean not null default false,
  is_active            boolean not null default true,
  created_at  timestamptz not null default now()
);

-- Exactly one default, enforced by the database rather than by whoever is
-- editing. A second one would make where a request starts a coin toss.
create unique index if not exists shopping_statuses_one_default
  on public.shopping_statuses ((true)) where is_default;

-- ---------------------------------------------------------------------------
--  2) Seed: today's eight, with today's meanings
-- ---------------------------------------------------------------------------
-- Every flag below is read off the code this migration replaces, so applying
-- it changes no behaviour at all. `wish` is not selectable because nothing
-- creates one any more and offering it would let a dead state back in; rows
-- that still carry it keep working. is_open and is_buyable are the same four
-- today and are separate columns because they answer different questions —
-- "does this still cost us money" and "can I buy it right now" — and one is
-- likely to narrow without the other.
insert into public.shopping_statuses
  (key, label, rank, is_selectable, is_open, is_buyable, is_muted,
   finance_lead_may_set, is_mentor_decided, is_default)
select v.* from (values
  ('wish',             'משאלה',              0, false, false, false, false, false, false, false),
  ('cancelled',        'בוטל',               0, true,  false, false, true,  true,  false, false),
  ('waiting_finance',  'ממתין למוביל פיננסי', 1, true,  true,  true,  false, true,  false, true ),
  ('waiting_sponsor',  'ממתין לספונסר',       1, true,  true,  true,  false, true,  false, false),
  ('pending_approval', 'ממתין לאישור מנטור',  2, true,  true,  true,  false, true,  false, false),
  ('approved',         'מאושר',              3, true,  true,  true,  false, false, true,  false),
  ('ordered',          'הוזמן',              4, true,  false, false, false, false, true,  false),
  ('received',         'התקבל',              5, true,  false, false, true,  false, true,  false)
) as v(key, label, rank, is_selectable, is_open, is_buyable, is_muted,
       finance_lead_may_set, is_mentor_decided, is_default)
where not exists (select 1 from public.shopping_statuses s where s.key = v.key);

-- ---------------------------------------------------------------------------
--  3) Point shopping_items at it
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'shopping_items'
       and column_name = 'status' and udt_name = 'shopping_status'
  ) then
    -- The column default goes first: it is an enum literal and would block
    -- the type change. It is not restored — where a request starts is now the
    -- `is_default` row, applied by the trigger below, so that choice is the
    -- team's and lives in one place.
    alter table public.shopping_items alter column status drop default;
    alter table public.shopping_items alter column status type text using status::text;
  end if;
end $$;

alter table public.shopping_items
  drop constraint if exists shopping_items_status_fkey;
alter table public.shopping_items
  add constraint shopping_items_status_fkey
  foreign key (status) references public.shopping_statuses(key)
  on update cascade;      -- a key is stable, but if one is ever renamed, items follow

-- Where a new request starts, from the table rather than from a literal.
create or replace function public.shopping_default_status()
returns trigger language plpgsql as $$
begin
  if new.status is null then
    select key into new.status from public.shopping_statuses where is_default;
    if new.status is null then
      raise exception 'No default shopping status is set'
        using hint = 'Mark one status as the default in Settings.';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_shopping_default_status on public.shopping_items;
create trigger trg_shopping_default_status
  before insert on public.shopping_items
  for each row execute function public.shopping_default_status();

-- ---------------------------------------------------------------------------
--  4) The guard, rewritten to ask the table
-- ---------------------------------------------------------------------------
-- Same boundary as migration 51, with the four status names lifted out of the
-- code and into the two columns that mean them. A status added in Settings is
-- therefore covered the moment it exists: it grants a finance lead nothing
-- unless someone ticks finance_lead_may_set for it.
create or replace function public.guard_shopping_status()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  may_set   boolean;
  locked_by boolean;
begin
  if new.status is not distinct from old.status then
    return new;
  end if;

  -- Mentors decide; nothing here constrains them.
  if coalesce(public.member_role()::text, '') = 'mentor' then
    return new;
  end if;

  if public.is_finance_lead() then
    select coalesce(s.finance_lead_may_set, false) into may_set
      from public.shopping_statuses s where s.key = new.status;
    if not coalesce(may_set, false) then
      raise exception
        'A finance lead cannot set a shopping item to "%"', new.status
        using hint = 'That status is not marked as one the finance lead may set.';
    end if;

    -- And only while the item is still in triage. Once a mentor has approved,
    -- ordered or received it, a finance lead changing it would be overruling
    -- that decision — including on a row that has already been paid for.
    select coalesce(s.is_mentor_decided, false) into locked_by
      from public.shopping_statuses s where s.key = old.status;
    if coalesce(locked_by, false) then
      raise exception
        'This item is in "%", which only a mentor can change', old.status;
    end if;

    return new;
  end if;

  raise exception 'Only a mentor or the finance lead can change the status of a shopping item';
end $$;

drop trigger if exists trg_guard_shopping_status on public.shopping_items;
create trigger trg_guard_shopping_status
  before update of status on public.shopping_items
  for each row execute function public.guard_shopping_status();

-- ---------------------------------------------------------------------------
--  5) Rails on editing the list itself
-- ---------------------------------------------------------------------------
create or replace function public.guard_shopping_statuses()
returns trigger language plpgsql security definer set search_path = public as $$
declare n_items bigint; n_left bigint;
begin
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

  -- Renaming the key under items that use it. `on update cascade` would carry
  -- them along, but that cascade is an UPDATE on shopping_items, so the
  -- per-item guard judges it as "this person is moving the item to <new key>"
  -- and may refuse — leaving a rename that works or fails depending on who is
  -- renaming and which flags the row carries. The key is an identifier; the
  -- LABEL is what the team reads, and that stays editable. So: no.
  if tg_op = 'UPDATE' and new.key <> old.key then
    select count(*) into n_items from public.shopping_items where status = old.key;
    if n_items > 0 then
      raise exception 'Status "%" is used by % item(s), so its key cannot be renamed',
        old.key, n_items
        using hint = 'Change its label instead — that is the wording the team sees.';
    end if;
  end if;

  -- Clearing the only default would leave new requests with nowhere to start.
  if tg_op = 'UPDATE' and old.is_default and not new.is_default
     and not exists (select 1 from public.shopping_statuses
                      where is_default and key <> old.key) then
    raise exception 'Some status must be the default'
      using hint = 'Mark another status as the default first.';
  end if;
  return new;
end $$;

drop trigger if exists trg_guard_shopping_statuses on public.shopping_statuses;
create trigger trg_guard_shopping_statuses
  before update or delete on public.shopping_statuses
  for each row execute function public.guard_shopping_statuses();

-- ---------------------------------------------------------------------------
--  6) Who may edit the list
-- ---------------------------------------------------------------------------
-- A single row of team-wide switches. The first one decides whether the
-- finance lead may curate the status list alongside mentors — asked for
-- explicitly, and a real choice: a team whose finance lead runs the shopping
-- process will want it, and one where that is a mentor's job will not.
create table if not exists public.app_settings (
  id                            boolean primary key default true check (id),
  finance_lead_edits_statuses   boolean not null default false,
  updated_at                    timestamptz not null default now()
);
insert into public.app_settings (id) values (true) on conflict (id) do nothing;

alter table public.app_settings enable row level security;
alter table public.app_settings force  row level security;
drop policy if exists app_settings_read  on public.app_settings;
drop policy if exists app_settings_write on public.app_settings;
create policy app_settings_read on public.app_settings
  for select using (public.member_role() is not null);
-- Who may grant a permission is itself a mentor's decision. If the finance
-- lead could flip this switch, the switch would not be a limit on anything.
create policy app_settings_write on public.app_settings
  for all using (public.member_role() = 'mentor')
          with check (public.member_role() = 'mentor');
grant select, insert, update on public.app_settings to authenticated;

create or replace function public.may_edit_statuses()
returns boolean language sql stable security definer set search_path = public as $$
  select public.member_role() = 'mentor'
      or (public.is_finance_lead()
          and coalesce((select finance_lead_edits_statuses from public.app_settings), false));
$$;
revoke all on function public.may_edit_statuses() from public;
grant execute on function public.may_edit_statuses() to authenticated;

alter table public.shopping_statuses enable row level security;
alter table public.shopping_statuses force  row level security;
drop policy if exists shopping_statuses_read  on public.shopping_statuses;
drop policy if exists shopping_statuses_write on public.shopping_statuses;
create policy shopping_statuses_read on public.shopping_statuses
  for select using (true);     -- guests read the shopping list, so they need the labels
create policy shopping_statuses_write on public.shopping_statuses
  for all using (public.may_edit_statuses())
          with check (public.may_edit_statuses());

grant select, insert, update, delete on public.shopping_statuses to authenticated;
grant select on public.shopping_statuses to anon;

-- ---------------------------------------------------------------------------
--  7) Clean up what this replaces
-- ---------------------------------------------------------------------------
drop table if exists public.shopping_status_display;

-- The enum is now unused. Dropped only if nothing still refers to it, so a
-- database with some object this migration has not heard about fails loudly
-- here instead of silently keeping two sources of truth.
do $$
begin
  if exists (select 1 from pg_type where typname = 'shopping_status')
     and not exists (
       select 1 from information_schema.columns where udt_name = 'shopping_status'
     ) then
    drop type shopping_status;
  end if;
end $$;

notify pgrst, 'reload schema';

-- Verify:
--   select key, label, rank, is_default, is_open, finance_lead_may_set,
--          is_mentor_decided, is_muted
--     from public.shopping_statuses order by rank, key;
--   select finance_lead_edits_statuses from public.app_settings;
--   -- the column is plain text with a foreign key now:
--   select data_type from information_schema.columns
--    where table_name = 'shopping_items' and column_name = 'status';
