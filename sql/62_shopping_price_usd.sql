-- ============================================================================
--  Migration 62 — the price as the supplier quoted it, in dollars.
--
--  Run after 61. Safe to re-run.
--
--  Most of what the team buys comes from American suppliers and is quoted in
--  dollars. The shekel figure on a request is therefore someone's conversion,
--  made on some day at some rate, and the original is lost — so a request
--  cannot be checked against the supplier's page, and a quote that is three
--  months old cannot be told apart from one made this morning.
--
--  This keeps the original number beside the converted one. Optional: nothing
--  bought locally has one, which is most rows.
--
--  DELIBERATELY NOT A SECOND SOURCE OF TRUTH. `est_price` stays the figure
--  every total, budget and chart is built from. The dollar price is a note
--  about where that figure came from, not a parallel currency the app does
--  arithmetic in — converting at display time would mean every total silently
--  changing with the exchange rate, and a budget that moves on its own is
--  worse than one that is slightly stale.
--
--  (The transactions side already has fx_currency/fx_amount/fx_rate for money
--  that actually moved. This is the wish-list side, where nothing has moved
--  yet and only the quote exists.)
-- ============================================================================

alter table public.shopping_items
  add column if not exists price_usd numeric(12,2);

comment on column public.shopping_items.price_usd is
  'The supplier''s original price in USD, per unit, as quoted. A note about
   where est_price came from — never used in arithmetic. Null means the item
   was not quoted in dollars.';

-- A price is not a credit.
alter table public.shopping_items
  drop constraint if exists shopping_items_price_usd_nonneg;
alter table public.shopping_items
  add constraint shopping_items_price_usd_nonneg
  check (price_usd is null or price_usd >= 0);

notify pgrst, 'reload schema';

-- Verify:
--   select name, price_usd, est_price from public.shopping_items
--    where price_usd is not null;
