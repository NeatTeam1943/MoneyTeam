-- ---------------------------------------------------------------------------
--  65. Three additions to income transactions (issue #10)
-- ---------------------------------------------------------------------------
--  1. A source typed by hand, for money that arrives from somewhere that is
--     not worth adding to the permanent list.
--  2. Receipts on income. The column already exists and the income save path
--     simply never wrote to it; nothing is needed here for that.
--  3. A flag to leave "paid by" off an income and its receipt, so a transfer
--     from a company presents as coming from the company.
--
-- Safe to run more than once.
-- ---------------------------------------------------------------------------

alter table public.transactions
  add column if not exists income_source_other text,
  add column if not exists hide_payer boolean not null default false;

-- A source is one thing or the other, never both. Without this the app could
-- write a source id AND a typed name, and every screen that shows a source
-- would have to decide which one wins — differently, in each place.
alter table public.transactions drop constraint if exists transactions_one_source;
alter table public.transactions add constraint transactions_one_source
  check (income_source_id is null or income_source_other is null);

-- Blank is not a source. '' would satisfy "one of the two is set" while
-- displaying as nothing at all.
alter table public.transactions drop constraint if exists transactions_source_other_nonblank;
alter table public.transactions add constraint transactions_source_other_nonblank
  check (income_source_other is null or length(btrim(income_source_other)) > 0);

-- ---------------------------------------------------------------------------
--  tx_type_shape already demanded a source id
-- ---------------------------------------------------------------------------
-- The shape constraint requires income_source_id IS NOT NULL on income and
-- in_kind rows, so a typed source alone was refused by a rule written long
-- before this column existed — the new feature could not have saved a single
-- row. Both branches now accept either form of source.
--
-- Everything else in the constraint is reproduced exactly as it was: this is
-- the rule that stops a transfer with no destination account or an in-kind
-- row charged to a bank account, and it is being rewritten only to widen the
-- source test.
alter table public.transactions drop constraint if exists tx_type_shape;
alter table public.transactions add constraint tx_type_shape check (
  case type
    when 'income'   then account_id is not null and to_account_id is null
                         and (income_source_id is not null or income_source_other is not null)
    when 'expense'  then account_id is not null and to_account_id is null
    when 'transfer' then account_id is not null and to_account_id is not null
                         and account_id <> to_account_id and income_source_id is null
    when 'in_kind'  then account_id is null and to_account_id is null
                         and (income_source_id is not null or income_source_other is not null)
                         and category_id is not null
    else null
  end
);

-- ---------------------------------------------------------------------------
--  transactions_view must be REBUILT, not merely benefit from `t.*`
-- ---------------------------------------------------------------------------
-- Postgres expands `*` when a view is CREATED and stores the column list. A
-- view defined as `select t.*` therefore does NOT pick up a column added to
-- the table afterwards — it is frozen to whatever existed at the time.
--
-- Without this block both new columns exist on the table, are written by the
-- app, and come back undefined in every screen that reads them: the typed
-- source would never display and the hide-payer flag would never take effect,
-- with nothing failing anywhere to say so. Verified by querying
-- information_schema after a clean load, not assumed.
--
-- Reproduced exactly as migration 54 left it, with nothing added: the payer
-- mask and the private-amount mask are the two things standing between a
-- student and figures they may not see.
drop view if exists public.transactions_view cascade;
create view public.transactions_view
  with (security_invoker = true) as
select
  t.*,
  case
    when public.member_role() = 'mentor' then t.payer_name
    when t.payer_name is not null then '***'
    else null
  end as payer_display,
  case
    when t.amounts_private and coalesce(public.member_role()::text, '') <> 'mentor'
      then null
    else t.amount
  end as amount_display,
  m.full_name as proposer_name
from public.transactions t
left join public.members m on m.id = t.proposed_by;

grant select on public.transactions_view to authenticated;

-- ---------------------------------------------------------------------------
--  The guest view lists its columns explicitly
-- ---------------------------------------------------------------------------
-- transactions_view is `select t.*`, so both new columns appear there as soon
-- as the column exists. transactions_guest is NOT: migration 56 exists
-- because exactly this was missed once already, and a column added to the
-- table simply never reaches a parent.
--
-- income_source_other is added because a parent who can already see
-- income_source_id would otherwise see an income with NO source at all —
-- worse than before the feature. hide_payer is deliberately NOT added: a
-- guest cannot see payer_name in the first place, so the flag has nothing to
-- act on and would only widen what they can read.
drop view if exists public.transactions_guest;

create view public.transactions_guest as
select
  t.id, t.season_id, t.date, t.type, t.amount, t.currency,
  t.account_id, t.to_account_id, t.income_source_id, t.category_id,
  t.budget_id, t.vendor, t.description,
  t.receipt_no, t.receipt_number, t.team_scope,
  t.fx_currency, t.fx_amount, t.fx_rate,
  t.amounts_private,
  -- New here.
  t.income_source_other
from public.transactions t
where public.can_view_public()
  and t.approval = 'approved';

grant select on public.transactions_guest to authenticated, anon;

notify pgrst, 'reload schema';

-- Verify:
--   -- both set at once must be refused:
--   insert into public.transactions (season_id, type, date, amount,
--     income_source_id, income_source_other)
--   values (<season>, 'income', current_date, 1, <source>, 'x');
--   -- a blank typed source must be refused:
--   update public.transactions set income_source_other = '   ' where id = <id>;
--   -- and a guest must see the typed source:
--   select income_source_other from public.transactions_guest limit 1;
