// Values that were previously inline literals scattered across components.
// Named here so a change happens in one place and each number can be argued
// with on its own terms.

/** Signed URL lifetime for a receipt, in seconds. Long enough to read a
 *  multi-page PDF, short enough that a copied link is not a lasting leak. */
export const RECEIPT_URL_TTL_SECONDS = 600

/** Above this, an image is not rendered inline without being asked.
 *  A PNG's file size is not what breaks a browser — its DECODED size is.
 *  3 MB of compressed PNG can be 6000x4000 px, which is ~96 MB in memory,
 *  well past what mobile Safari will decode. Rather than show a broken
 *  image icon, offer the choice. */
export const LARGE_IMAGE_BYTES = 2 * 1024 * 1024

/** Rows shown in "largest expenses". */
export const TOP_EXPENSES_LIMIT = 10

/** Bars shown in the by-vendor chart. */
export const TOP_VENDORS_LIMIT = 10

/** Supabase query ceiling used by the loaders. */
export const QUERY_TIMEOUT_MS = 15000

/** Percentage of a budget at which the burn-down bar changes tone. */
export const BUDGET_WARN_PCT = 80
export const BUDGET_OVER_PCT = 100

/** Decimal places money is rounded to before being stored or summed. */
export const MONEY_DP = 2

/** Programs. `BOTH` always matches either filter — that is what shared means. */
export const SCOPE = Object.freeze({ FRC: 'frc', FTC: 'ftc', BOTH: 'both' })
export const SCOPES = Object.freeze([SCOPE.FRC, SCOPE.FTC, SCOPE.BOTH])

/** Transaction types. */
export const TX = Object.freeze({
  INCOME: 'income', EXPENSE: 'expense', TRANSFER: 'transfer', IN_KIND: 'in_kind',
})

/** Shopping statuses. */
export const SHOPPING_STATUS = Object.freeze({
  WISH: 'wish',
  /** Raised, waiting for the finance lead to triage it. Where a new row starts
   *  — the column default, so this list's order is the only place the chain is
   *  written down. */
  WAITING_FINANCE: 'waiting_finance',
  /** Triaged, waiting for a MENTOR. The name is the original one and the data
   *  is untouched; what changed is that it no longer means "nobody has looked
   *  at this yet". The Hebrew label says "ממתין לאישור מנטור" so the two waits
   *  cannot be mistaken for each other on screen. */
  PENDING: 'pending_approval',
  WAITING_SPONSOR: 'waiting_sponsor',
  APPROVED: 'approved',
  ORDERED: 'ordered',
  RECEIVED: 'received',
  CANCELLED: 'cancelled',
})

/* ---------------------------------------------------------------------------
 *  The lifecycle is DATA now (migration 63). Everything below is the shape of
 *  the questions the app asks about a status, plus the answers as they stood
 *  when the list was hard-coded.
 *
 *  Those answers survive as DEFAULTS, and that is not nostalgia: they are what
 *  gets used in the moments before the statuses table has loaded. Falling back
 *  to "nothing is open" instead would empty the requested total and the
 *  funding gap on first paint — a figure that looks like good news and is a
 *  bug — so the fallback is today's correct answer, not an empty set.
 * ------------------------------------------------------------------------ */

/** The well-known keys. Still named because a few places legitimately mean one
 *  specific status — where a new request starts, which one `wish` was — and
 *  because they seed the table. They are NOT the list of what exists: a team
 *  can add and remove statuses, so anything that asks "which statuses are
 *  open" must ask the data. */
export const DEFAULT_STATUS_RULES = Object.freeze({
  /** Offered in the pickers. `wish` is out: nothing creates one any more and
   *  offering it would let a dead state back in. */
  selectable: Object.freeze(['waiting_finance', 'waiting_sponsor', 'pending_approval',
    'approved', 'ordered', 'received', 'cancelled']),
  /** Still wanted, and so still money the team has not found.
   *  `waiting_finance` MUST be in here: it is where every new row starts, and
   *  leaving it out would empty the dashboard's requested total within a day.
   *  `waiting_sponsor` likewise — a sponsor may still decline, and a gap that
   *  quietly shrinks is wrong in the dangerous direction. */
  open: Object.freeze(['waiting_finance', 'pending_approval', 'waiting_sponsor', 'approved']),
  /** Can still be turned into a purchase. The same four today, by decision —
   *  a mentor seeing an obvious row should not have to walk it through triage
   *  to pay for it — but a separate question: "does this still cost us money"
   *  and "can I buy it right now" are likely to diverge. */
  buyable: Object.freeze(['waiting_finance', 'pending_approval', 'waiting_sponsor', 'approved']),
  /** Drawn as finished: greyed and pushed back. */
  muted: Object.freeze(['received', 'cancelled']),
  /** Triage: which queue is this in, or is it not happening. */
  financeLeadMay: Object.freeze(['waiting_finance', 'waiting_sponsor', 'pending_approval', 'cancelled']),
  /** A mentor has decided. A finance lead cannot move a row OUT of one of
   *  these: cancelling an approved or paid-for item would overrule them. */
  mentorDecided: Object.freeze(['approved', 'ordered', 'received']),
  /** How far along the chain each sits, for the one question "did this move
   *  forward". Two statuses may share a rank when they are different queues at
   *  the same stage, so moving between them counts as sideways and asks for a
   *  reason. `cancelled` sits at 0 so REVIVING a row is forward motion. */
  rank: Object.freeze({
    cancelled: 0, wish: 0, waiting_finance: 1, waiting_sponsor: 1,
    pending_approval: 2, approved: 3, ordered: 4, received: 5,
  }),
})

/**
 * Turn the rows of `shopping_statuses` into the sets the app asks about.
 *
 * An empty or missing list means the table has not loaded, and the defaults
 * above answer instead — see why that matters, there.
 */
export function statusRules(statuses) {
  if (!statuses || !statuses.length) return DEFAULT_STATUS_RULES
  const keys = (flag) => statuses.filter((s) => s[flag]).map((s) => s.key)
  return {
    selectable: statuses.filter((s) => s.is_selectable && s.is_active !== false)
      .slice().sort((a, b) => (a.rank - b.rank) || a.key.localeCompare(b.key))
      .map((s) => s.key),
    open: keys('is_open'),
    buyable: keys('is_buyable'),
    muted: keys('is_muted'),
    financeLeadMay: keys('finance_lead_may_set'),
    mentorDecided: keys('is_mentor_decided'),
    rank: Object.fromEntries(statuses.map((s) => [s.key, Number(s.rank) || 0])),
  }
}

/**
 * Which statuses this person may move THIS item into.
 *
 * Only decides what is worth offering: the real boundary is
 * guard_shopping_status() in the database, because the app talks to PostgREST
 * directly. The two now read the same columns rather than two copies of a
 * list, so they cannot drift.
 */
export function allowedStatusesFor({ isMentor, isFinanceLead }, currentStatus, rules = DEFAULT_STATUS_RULES) {
  if (isMentor) return rules.selectable
  if (!isFinanceLead) return []
  if (rules.mentorDecided.includes(currentStatus)) return []
  // Offered in the lifecycle's own order, and only statuses that are offered
  // at all: a status can be set by a finance lead and still be one the team
  // has taken out of the pickers.
  return rules.selectable.filter((k) => rules.financeLeadMay.includes(k))
}

/** True when moving from -> to should ask why: anything that is not forward
 *  motion is a decision the person who raised the request deserves explained. */
export function statusChangeNeedsReason(from, to, rules = DEFAULT_STATUS_RULES) {
  if (!from || from === to) return false
  return (rules.rank[to] ?? 0) <= (rules.rank[from] ?? 0)
}


/** What the shopping list shows before anyone touches the filter: everything
 *  that is not finished with. A received item has arrived and a cancelled one
 *  is not happening, so neither is something you are still working through —
 *  and "finished with" is now the team's own `is_muted` flag rather than those
 *  two names, so a status they add and mark as closed is excluded too. Both
 *  remain one click away. */
export function defaultShoppingStatuses(rules = DEFAULT_STATUS_RULES) {
  return rules.selectable.filter((k) => !rules.muted.includes(k))
}

/** Category roll-up modes for the budget chart. */
export const GROUPING = Object.freeze({ DIRECT: 'direct', PARENT: 'parent' })
