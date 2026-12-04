-- ============================================================================
--  Migration 60 — the finance lead curates the lists they actually work with,
--  and an income source carries a phone number and an email.
--
--  Run after 59. Safe to re-run.
--
--  WHO CAN WRITE WHAT.
--
--  The finance lead is the student who chases sponsors, fields purchase
--  requests and keeps the shopping list in order. Four of the lists that work
--  runs on were mentor-only, so every new sponsor contact, every new supplier
--  and every saved view meant asking a mentor to type it in — which is not
--  oversight, it is a bottleneck in front of data nobody disputes.
--
--  Opened here: income sources, vendors and saved shopping filters. These
--  are reference lists; getting one wrong is a typo, not a loss. Deliberately
--  NOT opened: seasons, accounts, categories and priority levels, which
--  decide how money is classified and reported, and members, which decides
--  who can do anything at all. Those stay with mentors.
--
--  Shopping templates are NOT here either, and the reason is worth writing
--  down because the obvious move is wrong. They are already writable by any
--  student (migration 34), so there is nothing to open — but that migration
--  split them into per-command policies on purpose: insert and update are
--  open, DELETE is mentor-only, because removing a template other people are
--  using is the one irreversible thing on that screen. Adding a `for all`
--  policy here would have been ORed with those, and permissive policies OR
--  together — so it would have handed finance leads the delete that was
--  deliberately withheld, while looking like a harmless widening.
--
--  Expressed as (mentor OR finance lead) rather than by widening
--  member_role(), because a finance lead is a student with one extra
--  responsibility and not a rank — see migration 51, where that was settled.
-- ============================================================================

-- ---------------------------------------------------------------------------
--  1) An income source's contact details
-- ---------------------------------------------------------------------------
-- `contact` held a name, and a phone number or an email ended up inside it in
-- whatever shape the person typing felt like. Separate columns so the phone
-- is dialable and the address is mailable, and so a list of sponsors can
-- actually be sorted and checked for gaps.
alter table public.income_sources add column if not exists phone text;
alter table public.income_sources add column if not exists email text;

comment on column public.income_sources.contact is 'The contact person''s name.';
comment on column public.income_sources.phone   is 'Their phone number, as written.';
comment on column public.income_sources.email   is 'Their email address, as written.';

-- Not validated in the database on purpose: a sponsor's details arrive
-- half-complete ("the office number, ask for Dana") and a constraint that
-- rejects that would mean the record is not kept at all. A wrong-looking
-- phone number is visible and fixable; a missing sponsor is not.

-- ---------------------------------------------------------------------------
--  2) The four lists the finance lead may now curate
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'income_sources',   -- sponsors and their contacts
    'vendors',          -- who things are bought from
    'shopping_filters'  -- saved views of the shopping list
  ] loop
    -- The old policy is dropped, not merely shadowed. PostgreSQL ORs
    -- permissive policies together, so a leftover mentor-only rule beside the
    -- new one would still *work* — and would sit there misleading whoever
    -- reads these tables next about who is actually allowed to write.
    execute format('drop policy if exists %I_write on public.%I;', t, t);
    execute format($f$
      create policy %1$I_write on public.%1$I
        for all using     (public.member_role() = 'mentor' or public.is_finance_lead())
                with check (public.member_role() = 'mentor' or public.is_finance_lead());
    $f$, t);
  end loop;
end $$;

notify pgrst, 'reload schema';

-- Verify — three rows, each naming both conditions:
--   select tablename, policyname, qual from pg_policies
--    where schemaname = 'public'
--      and tablename in ('income_sources','vendors','shopping_filters')
--      and policyname like '%write%'
--    order by tablename;
--
--   -- and templates must still be insert/update open, delete mentor-only:
--   select policyname, cmd, qual from pg_policies
--    where tablename = 'shopping_templates' order by policyname;
--
--   select name, contact, phone, email from public.income_sources order by name;
