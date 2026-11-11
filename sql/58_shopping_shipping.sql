-- ============================================================================
--  Migration 58 — delivery charged separately from the item.
--
--  Run after 57. Safe to re-run.
--
--  A supplier quotes the part and the postage as two numbers, and until now
--  the only way to record that was to fold the postage into the unit price.
--  That made the price on the row disagree with the price on the supplier's
--  page — so anyone checking the request against the quote found a figure
--  that matched nothing, and a request for four of something silently
--  multiplied the postage by four.
--
--  Optional by design. A row that leaves it empty behaves exactly as it did
--  before this column existed, which is almost every row.
-- ============================================================================

alter table public.shopping_items
  add column if not exists shipping_cost numeric(12,2);

comment on column public.shopping_items.shipping_cost is
  'Delivery for this line, charged ONCE regardless of quantity. Null means
   none. The line total is est_price * quantity + shipping_cost.';

-- Postage is a cost, never a credit.
alter table public.shopping_items
  drop constraint if exists shopping_items_shipping_nonneg;
alter table public.shopping_items
  add constraint shopping_items_shipping_nonneg
  check (shipping_cost is null or shipping_cost >= 0);

-- No view to rebuild: shopping_items is read directly, by its own RLS
-- policies, and `select *` on a table picks up a new column by itself. The
-- frozen-column-list trap (migrations 13, 25, 33, 54, 56) only bites views,
-- and there is none over this table.

notify pgrst, 'reload schema';

-- Verify:
--   select name, est_price, quantity, shipping_cost,
--          est_price * coalesce(quantity, 1) + coalesce(shipping_cost, 0) as total
--     from public.shopping_items where shipping_cost is not null;
