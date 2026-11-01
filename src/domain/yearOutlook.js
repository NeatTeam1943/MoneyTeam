import { roundMoney, toNumber } from './money'

/**
 * Where the season started, where it stands, and where it is heading.
 *
 * The projection is: what is in the accounts now, minus every shekel that is
 * budgeted and not yet spent. It answers "if we spend the whole plan, what is
 * left" — which is a different question from "are we over budget", and the one
 * nobody could answer before.
 *
 * ── Why committed spend, not spent ──────────────────────────────────────────
 *
 * A budget that is approved but untouched is money already promised. Counting
 * only what has LEFT the account makes a fully-budgeted season look healthy
 * right up to the week the invoices arrive.
 *
 * ── Simulation ──────────────────────────────────────────────────────────────
 *
 * In a simulation the same arithmetic takes the planned income and the planned
 * spend on top. That is where it earns its place: a plan that adds ₪40,000 of
 * expected sponsorship changes the year-end figure, and without this the
 * simulation could only show the effect on today's balance.
 *
 * An UNDER-spend of a budget is not income — money not spent was never
 * received. So planned income adds, planned spend subtracts, and the untouched
 * remainder of the budget stays committed either way.
 *
 * ── Commitment, when the caller already knows it ───────────────────────────
 *
 * `committed` can be passed in instead of being derived from budgeted − spent,
 * and the simulation has to, because there the two overlap. A purchase ticked
 * in the simulation usually comes OUT OF a budget that is also sitting in
 * "budgeted and not yet spent" — so subtracting the whole unspent allowance
 * AND the purchase on top charged the same shekel twice. Per budget the money
 * that will actually leave is whichever is larger, the plan or the allowance
 * still unspent; it is never their sum.
 *
 * ── Money already committed but not yet arrived ─────────────────────────────
 *
 * Since migration 57 a post-dated cheque is deliberately outside `balanceNow`:
 * it is not in the bank and the balance must not pretend otherwise. But the
 * year-end projection is a different question — by then the cheque will have
 * cleared — so leaving it out made the projection understate the year by the
 * full value of every cheque the team is holding. `expectedIncome` puts it
 * back for the projection only, which is the one figure whose horizon is far
 * enough away for it to be true.
 *
 * Caveat, stated rather than silently assumed: this is every dated-ahead
 * movement on the accounts, not only the ones falling inside this season. It
 * is the same looseness `balanceNow` already has — accounts are shared and
 * span seasons — and a cheque due after the season ends would be counted a
 * little early. Narrowing it would mean dating the expectation per season,
 * which is not worth the machinery for a team whose payments land within the
 * year.
 */
export function yearOutlook({
  opening = 0,
  balanceNow = 0,
  budgeted = 0,
  spent = 0,
  plannedIncome = 0,
  plannedSpend = 0,
  expectedIncome = 0,
  committed: committedIn = null,
} = {}) {
  const open = toNumber(opening)
  const now = toNumber(balanceNow)
  const plan = toNumber(budgeted)
  const out = toNumber(spent)

  // What the plan still allows. Floored at zero: an overspent budget has no
  // remaining commitment, and a negative one would quietly credit the
  // projection for going over — the opposite of the truth.
  //
  // A caller that has already worked this out per budget passes it, because
  // summing the budgets first loses the netting against planned spend.
  const committed = committedIn === null
    ? Math.max(0, plan - out)
    : Math.max(0, toNumber(committedIn))

  const income = toNumber(plannedIncome)
  const sim = toNumber(plannedSpend)
  // Net on purpose: a future-dated EXPENSE is a commitment too, and counting
  // only the incoming half would make the projection flatter.
  const due = toNumber(expectedIncome)

  // Simulated income arrives, simulated spend leaves, money already on its way
  // lands, and whatever the budget still allows is subtracted whether or not
  // the simulation touched it.
  const projected = now + income + due - sim - committed

  return {
    opening: roundMoney(open),
    balanceNow: roundMoney(now),
    committed: roundMoney(committed),
    // Shown as its own step rather than folded into the result: a reader who
    // knows the balance says 116,281 needs to see where the extra came from.
    expectedIncome: roundMoney(due),
    // Reported, not just consumed. The panel draws the projection as a chain
    // of steps, and a step that is in the arithmetic but not on the screen
    // makes the result impossible to check by eye — which is exactly how
    // ₪62,400 of simulated income looked like it had been ignored.
    plannedIncome: roundMoney(income),
    plannedSpend: roundMoney(sim),
    projected: roundMoney(projected),
    // The season's movement so far, which is what makes `opening` worth
    // showing beside the rest rather than as a lone figure.
    changeSoFar: roundMoney(now - open),
    // Signed on purpose: a reader wants to know whether the plan ends the year
    // up or down on where it started, not merely the size of the gap.
    changeProjected: roundMoney(projected - open),
    shortfall: projected < 0 ? roundMoney(-projected) : 0,
  }
}
