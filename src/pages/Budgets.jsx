import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, Legend } from 'recharts'
import { supabase, withTimeout } from '../lib/supabase'
import { fetchCached, mutate, invalidate } from '../lib/seasonCache'
import { exportBudgets } from '../lib/export'
import { useRefreshOnReturn } from '../lib/useRefreshOnReturn'
import { useAuth } from '../context/AuthContext'
import { useSeason } from '../context/SeasonContext'
import { useI18n } from '../lib/i18n'
import { useToast } from '../lib/toast'
import { useLookups } from '../lib/useLookups'
import { money, lineTotal } from '../lib/format'
import { buildBudgetRows, groupSiblings } from '../domain/budgets'
import { buildOwnership } from '../domain/budgetOwnership'
import { splitByExclusivity } from '../lib/teamScope'
import { budgetFundingGap } from '../domain/goals'
import BudgetRaise from '../components/BudgetRaise'
import OverspendNote from '../components/OverspendNote'
import RaiseLog from '../components/RaiseLog'
import { roundMoney } from '../domain/money'
import { GROUPING, SCOPE } from '../domain/constants'
import { emptyCalcRow, rowTotal, calcTotal, cleanCalc, calcStatus } from '../domain/budgetCalc'
import Modal from '../components/Modal'
import { catLabel } from '../context/LookupsContext'
import { useTeamScope } from '../context/TeamScopeContext'
import { TeamScopeBadge, TeamScopePicker } from '../components/TeamScope'

// Axis labels and grid lines follow the theme too: #4c5570 on a dark panel is
// 2.3:1 and #dde2ee grid lines glow. SVG resolves CSS variables the same way
// the rest of the app does.
const axis = { fontSize: 12, fill: 'var(--text-dim)', fontFamily: 'Space Mono, monospace' }
// Reads the theme's variables rather than baking in light colours — a white
// tooltip on a dark chart is a bright rectangle nobody can read.
const tip = {
  background: 'var(--panel)',
  border: '1px solid var(--line-strong)',
  borderRadius: 8,
  fontSize: 13,
  color: 'var(--text)',
}

function Stat({ k, v, c }) {
  return (
    <div className="panel stat">
      <div className="k">{k}</div>
      <div className="v" style={{ color: c || 'var(--text)' }}>{v}</div>
    </div>
  )
}

export default function Budgets() {
  const { t } = useI18n()
  const { canBudget, isMentor, canPropose, isParent, session } = useAuth()
  // Same shape as the dashboard and transactions pages. A guest has no
  // session — guest mode works without signing in — so without the fallback
  // `uid` is null, every effect keyed on it skips, and the page never loads.
  // That is why this page alone stayed empty while the others were fine.
  const uid = session?.user?.id || (isParent ? 'guest' : null)
  const { activeId, active } = useSeason()
  const toast = useToast()
  const lk = useLookups()
  const ts = useTeamScope()
  const [budgets, setBudgets] = useState([])
  const [expenses, setExpenses] = useState([])
  const [shopping, setShopping] = useState([])
  const [goals, setGoals] = useState([])
  const [balances, setBalances] = useState([])
  const [raises, setRaises] = useState([])
  const [raising, setRaising] = useState(null)
  const [locked, setLocked] = useState(false)
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState(null)
  const [open, setOpen] = useState(false)

  async function load() {
    if (!activeId) { setLoading(false); return }
    if (budgets.length === 0) setLoading(true)   // only spinner when nothing is showing yet
    try {
      // A guest reads the same figures through views that expose only what a
      // guest may see. Separate objects rather than relaxed policies, so the
      // member-facing tables keep exactly the rules they had.
      const [b, tl, sh, gl, bal, rq, sn] = await withTimeout(Promise.all([
        isParent
          ? supabase.from('budgets_guest').select('*').eq('season_id', activeId)
          : fetchCached('budgets', { seasonId: activeId }),
        isParent
          ? supabase.from('ledger_lines_guest').select('amount,budget_id,team_scope,category_id,season_id,tx_team_scope').eq('season_id', activeId)
          : supabase.from('ledger_lines_full').select('amount,budget_id,team_scope,category_id,season_id,tx_team_scope').eq('season_id', activeId),
        // Skipped for a guest rather than attempted and refused: an RLS denial
        // would abort the whole Promise.all and the page would show nothing.
        // A guest sees the plan and the spend; the internal workings — open
        // requests, reserved money, pending changes, the lock — are not theirs.
        isParent ? Promise.resolve({ data: [] })
          : supabase.from('shopping_items').select('est_price,quantity,category_id,status,team_scope').eq('season_id', activeId),
        isParent ? Promise.resolve({ data: [] })
          // Goals span seasons — deliberately no season filter.
          : supabase.from('active_goals').select('reserved,team_scope,archived_at'),
        isParent
          ? supabase.from('account_balances_guest').select('*')
          : supabase.from('account_balances').select('*'),
        isParent ? Promise.resolve({ data: [] })
          : supabase.from('budget_raise_requests').select('*').eq('season_id', activeId)
            .order('requested_at', { ascending: false }),
        isParent ? Promise.resolve({ data: null })
          : supabase.from('seasons').select('budgets_locked').eq('id', activeId).single(),
      ]))
      if (!b.error) setBudgets(b.data || [])
      if (!tl.error) setExpenses(tl.data || []) // expense LINES (each charges a budget)
      if (!sh.error) setShopping(sh.data || [])
        if (!gl.error) setGoals(gl.data || [])
        if (!bal.error) setBalances(bal.data || [])
        if (!rq.error) setRaises(rq.data || [])
        if (!sn.error) setLocked(!!sn.data?.budgets_locked)
    } catch (e) {
      if (e.message === 'timeout') toast.error(t('loadTimedOut'))
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    // A guest has NO session — migration 18 made guest mode work without
    // signing in. Gating the load on session.user.id therefore meant the page
    // never fetched anything for them: the requests in the network tab came
    // from other pages, which is why the data looked present and the screen
    // stayed empty.
    if (uid) load()
    else setLoading(false)   // not signed in yet — don't sit on a spinner forever
  }, [activeId, uid])

  // Re-fetch on returning to the tab so a request Chrome dropped in the
  // background gets a fresh attempt — silent, since load() above won't show
  // a spinner while data is already on screen.
  useRefreshOnReturn(load, { enabled: !!(activeId && uid), deps: [activeId, uid] })

  // A budget now owns its program (migration 20), so the filter reads it
  // directly instead of guessing from the category.
  const scopedBudgets = useMemo(() => budgets.filter((b) => ts.matches(b.team_scope)), [budgets, ts])

  // Spend and requests are NOT filtered by the program checklist, and that is
  // the whole point. A shared pot consumed by FTC has less money left in it
  // whether or not you are currently looking at FTC — filtering the consumed
  // figure would show a remaining balance larger than the money that exists.
  // The checklist decides which budgets you SEE; never how full they are.
  const scopedExpenses = expenses
  const scopedShopping = shopping

  // Kept separately so a shared pot can show who consumed it, without that
  // split ever being mistaken for the total.
  const matchesTeam = (scope) => ts.matches(scope)

  // For each budget: spend + requested roll up over the category subtree.
  const budgetCat = useMemo(() => Object.fromEntries(budgets.map((b) => [b.id, b.category_id])), [budgets])
  // Same toggle as the Dashboard/Shopping charts — 'parent' (default) sums a
  // parent budget's children into it (e.g. תחרויות shows אוכל+הסעות+מדים
  // combined); 'direct' shows only spend charged to that exact budget's own
  // category, with nothing rolled up from children.
  const [categoryGrouping, setCategoryGrouping] = useState(GROUPING.PARENT)

  // The toggle belongs to the chart at the top and nothing else. The budget
  // cards below always show the canonical rolled-up figures, so flipping the
  // chart's view can never change what a card claims is spent or remaining.
  // The arithmetic lives in src/domain/budgets.js — pure, no React, and
  // exercised directly against production data by the golden-master harness.
  // This component's job is to say WHAT to render, not to work out the numbers.
  const buildRows = (grouping) => buildBudgetRows(grouping, {
    budgets: scopedBudgets,
    allBudgets: budgets,
    expenses: scopedExpenses,
    shopping: scopedShopping,
    budgetCategory: budgetCat,
    descendantsOf: lk.descendantsOf,
    labelFor: (b) => (!b.category_id ? t('overall') : (lk.categoryName[b.category_id] || t('uncategorized'))),
    matchesTeam,
    allTicked: ts.all,
    // Enables ownership-based attribution: a line counts against the budget it
    // was charged to, not against every budget sharing its category.
    parentOf: lk.parentOf,
    openStatuses: lk.statusRules.open,
  })

  // Cards: always 'parent' (the roll-up), independent of the chart toggle.
  const rows = useMemo(() => groupSiblings(buildRows(GROUPING.PARENT)),
    [scopedBudgets, scopedExpenses, scopedShopping, budgetCat, lk, t])          // eslint-disable-line react-hooks/exhaustive-deps
  // Chart: follows the toggle.
  // Season totals across every budget on screen.
  //
  // Summing the CARDS would double-count: a grouped row already contains its
  // parts, and a parent budget already contains the children that roll into
  // it. Only budgets with no parent in the ownership tree are top-level, and
  // those are exactly the ones whose amounts add up to the season.
  const totals = useMemo(() => {
    const flat = buildRows(GROUPING.PARENT)
    const ownership = buildOwnership(budgets, lk.parentOf)
    const top = flat.filter((b) => !ownership[b.id])
    const sum = (pick) => roundMoney(top.reduce((s, r) => s + pick(r), 0))
    const planned = sum((r) => r.amount)
    const spent = sum((r) => r.spent)

    // `requested` is NOT summed from the rows, unlike amount and spent.
    //
    // Those two are partitioned: a budget's amount is its own, and a line of
    // spend belongs to exactly one budget and rolls up one chain, so adding the
    // top-level rows gives each shekel once. `requested` is not built that way
    // — it counts every open item whose category falls in the budget's subtree,
    // so one wish-list item is counted by its own category's pot, by every
    // ancestor's, and by each per-program pot on those categories. On a
    // realistic tree that came to 3.2x the real figure.
    //
    // The season's outstanding requests are just the open items, added once.
    const requested = roundMoney(
      shopping
        .filter((r) => lk.statusRules.open.includes(r.status) && ts.matches(r.team_scope))
        .reduce((s, r) => s + lineTotal(r), 0))

    // Under one program: how much of the ceiling and of the outstanding
    // requests is that program's alone, and how much is shared. Only the
    // exclusive part can be changed without affecting the other programme.
    const plannedSplit = splitByExclusivity(top, (r) => r.amount, ts)
    const requestedSplit = splitByExclusivity(
      shopping.filter((r) => lk.statusRules.open.includes(r.status) && ts.matches(r.team_scope)),
      (r) => lineTotal(r), ts)

    return { planned, spent, requested, remaining: roundMoney(planned - spent),
      plannedSplit, requestedSplit }
  }, [budgets, shopping, lk, ts])   // eslint-disable-line react-hooks/exhaustive-deps

  // A budget is a CEILING and knows nothing about how much money exists.
  // Reserving lowers no ceiling, so "remaining" keeps reporting permission the
  // bank can no longer cover. Naming that gap is the point — the budgets are
  // left alone, because a budget is a decision someone made and shrinking it
  // silently would rewrite that decision and move overspend on its own.
  const funding = useMemo(() => budgetFundingGap(
    totals.remaining,
    balances.reduce((s0, b) => s0 + (Number(b.balance) || 0), 0),
    goals.filter((g) => ts.matches(g.team_scope) && !g.archived_at),
  ), [totals, balances, goals, ts])

  const chartRows = useMemo(() => buildRows(categoryGrouping),
    [scopedBudgets, scopedExpenses, scopedShopping, budgetCat, lk, t, categoryGrouping])   // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * The chart's bars.
   *
   * ── Grouped by parent: one bar per budget, programs merged ─────────────
   * The same groupSiblings() the cards use, so the chart and the cards above
   * it describe the same thing. Before this the chart split every budget into
   * its FRC and FTC halves even in the rolled-up view, which is how a reader
   * ended up comparing a bar against a figure on a card that did not match
   * it: three bars for one budget, each a part of the number printed above.
   *
   * ── Direct: one bar per budget, as entered ─────────────────────────────
   * No merging, because that view exists precisely to see the parts. The
   * scope is appended so two bars for one category can be told apart.
   */
  const chartData = useMemo(() => {
    const rowsForChart = categoryGrouping === GROUPING.PARENT
      ? groupSiblings(chartRows)
      : chartRows
    return rowsForChart.map((r) => ({
      name: (categoryGrouping === GROUPING.PARENT || r.team_scope === SCOPE.BOTH)
        ? r.label
        : `${r.label} · ${r.team_scope.toUpperCase()}`,
      // Planned stands alone; spent and requested stack against it, so the
      // height of the stack is what the budget is committed to in total and
      // the gap to the planned bar is what is left.
      [t('budgeted')]: r.amount,
      [t('spent')]: r.spent,
      [t('requested')]: r.requested,
    }))
  }, [chartRows, categoryGrouping, t])

  /**
   * Enough width for the labels to be readable, scrolled sideways when there
   * are more budgets than fit.
   *
   * A chart that fits every budget into the screen's width gives each one a
   * few pixels and turns the axis into unreadable stubs — which is most of
   * why the direct view could not be read at all. Below the threshold it
   * stays full width and does not scroll.
   */
  const chartWidth = Math.max(chartData.length * 96, 320)

  // A budget's own filter, as a URL. The category carries its descendants on
  // the other side; the program is only added when the pot has one, since a
  // shared pot should not filter to 'both' and hide the FRC lines charged to it.
  function expensesHref(row) {
    const p = new URLSearchParams()
    if (row.category_id) p.set('category', row.category_id)
    if (row.team_scope && row.team_scope !== 'both') p.set('scope', row.team_scope)
    p.set('type', 'expense')
    return `/transactions?${p.toString()}`
  }

  function doExportBudgets() {
    exportBudgets(chartRows, {
      seasonName: active?.name,
      scope: { all: ts.all, frc: ts.frc, ftc: ts.ftc },
    })
  }

  async function toggleLock() {
    const { error } = await supabase.from('seasons')
      .update({ budgets_locked: !locked, budgets_locked_at: new Date().toISOString() })
      .eq('id', activeId)
    if (error) { toast.error(error.message); return }
    load()
  }

  async function decideRaise(r, approve) {
    const { error } = await supabase.rpc('decide_budget_raise', {
      p_request_id: r.id, p_approve: approve, p_note: null,
    })
    if (error) { toast.error(error.message); return }
    // An approved raise changes an amount, so the cached budgets are stale.
    invalidate('budgets')
    load()
  }

  async function del(id) {
    if (!confirm(t('confirmDelete'))) return
    await mutate('budgets', (q) => q.delete().eq('id', id))
    toast.success(t('deleted')); load()
  }

  const barColor = (pct) => (pct > 100 ? 'var(--danger)' : pct >= 80 ? 'var(--orange)' : 'var(--ok)')

  return (
    <div>
      {rows.length > 0 && (
        <div className="stats" style={{ marginBottom: 18 }}>
          <Stat k={t('totalPlanned')} v={money(totals.planned)} />
          <Stat k={t('spent')} v={money(totals.spent)} c="var(--out)" />
          <Stat k={t('remaining')} v={money(totals.remaining)}
            c={totals.remaining < 0 ? 'var(--danger)' : 'var(--ok)'} />
          {totals.requested > 0 && (
            <Stat k={t('requested')} v={money(totals.requested)} c="var(--text-dim)" />
          )}
          {totals.plannedSplit && (
            <>
              <Stat k={t('budgetOnlyFor').replace('{p}', totals.plannedSplit.program.toUpperCase())}
                v={money(totals.plannedSplit.exclusive)} />
              <Stat k={t('budgetShared')} v={money(totals.plannedSplit.shared)} c="var(--text-dim)" />
            </>
          )}
        </div>
      )}

      {/* The figure the budgets page could not show: how much of the remaining
          permission the bank actually covers once goals have taken their share.
          Only rendered when there IS a gap. */}
      {/* Locking freezes the AMOUNT only — everything stays visible and
          spending is unaffected. Stated plainly so a disabled edit button reads
          as a rule rather than a fault. */}
      <div className="toolbar">
        {/* Not behind canBudget: exporting reads what is already on screen, so
            anyone who can see the page can take a copy of it. */}
        <button className="btn btn-sm" onClick={doExportBudgets}>{t('exportBudgets')}</button>
        {isMentor && (
          <button className="btn btn-sm" onClick={toggleLock}>
            {locked ? t('unlockBudgets') : t('lockBudgets')}
          </button>
        )}
        {locked && (
          <span style={{ fontSize: 13, color: 'var(--text-dim)' }}>{t('lockedHint')}</span>
        )}
      </div>

      {funding.unfunded > 0 && (
        <div className="panel panel-pad" style={{ marginBottom: 18, borderInlineStart: '3px solid var(--orange)' }}>
          <b>{t('unfundedBudget')}</b>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-dim)' }}>
            {t('unfundedBudgetHint')
              .replace('{r}', money(funding.budgetRemaining))
              .replace('{s}', money(funding.spendable))
              .replace('{v}', money(funding.unfunded))}
          </p>
          {/* Tell a gap the reservations caused apart from one that was already
              there, or a goal gets blamed for a shortfall that predates it. */}
          {funding.unfundedWithoutGoals > 0 && (
            <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-faint)' }}>
              {/* Naming the goals' actual contribution, not just the pre-existing
                  figure: "of that, 99,471" reads as though the goals caused the
                  gap, when they account for 100 of it. */}
              {t('unfundedEvenWithoutGoals')
                .replace('{v}', money(funding.unfundedWithoutGoals))
                .replace('{g}', money(funding.unfunded - funding.unfundedWithoutGoals))}
            </p>
          )}
        </div>
      )}
      {rows.length > 0 && (
        <div className="panel panel-pad" style={{ marginBottom: 18 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
            <div className="section-title" style={{ marginTop: 0, marginBottom: 0 }}>{t('budgetVsRequested')}</div>
            <div className="tabs" style={{ marginBottom: 0 }}>
              <button className={'tab' + (categoryGrouping === 'direct' ? ' active' : '')} onClick={() => setCategoryGrouping('direct')}>{t('directOnly')}</button>
              <button className={'tab' + (categoryGrouping === 'parent' ? ' active' : '')} onClick={() => setCategoryGrouping('parent')}>{t('groupByParent')}</button>
            </div>
          </div>
          {/* Scrolls sideways when there are more budgets than fit. Without
              it every budget was squeezed into the screen's width, each
              getting a few pixels, and the axis labels were unreadable stubs
              — which is most of why the direct view could not be read. The
              inner width is computed from the number of bars, so a short list
              still fills the panel and does not scroll. */}
          <div className="chart-box chart-scroll" style={{ direction: 'ltr' }}>
            <div style={{ width: chartWidth, minWidth: '100%', height: '100%' }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ left: 8, right: 8 }}>
                <CartesianGrid stroke="var(--line)" vertical={false} />
                <XAxis dataKey="name" tick={axis} /><YAxis tick={axis} width={64} />
                <Tooltip contentStyle={tip} formatter={(v) => money(v)} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                {/* What was set aside, on its own. */}
                <Bar dataKey={t('budgeted')} fill="#8a93a8" radius={[3, 3, 0, 0]} />
                {/* What it has actually cost so far, and what is still being
                    asked for, stacked — so the two together can be read
                    against the planned bar beside them. Only the top of a
                    stack gets the rounded corners. */}
                <Bar dataKey={t('spent')} stackId="committed" fill="#ff9100" />
                <Bar dataKey={t('requested')} stackId="committed" fill="#1100ff" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      {canBudget && (
        <div className="toolbar">
          <div className="spacer" />
          <button className="btn btn-primary" onClick={() => { setEditing(null); setOpen(true) }}>+ {t('setBudget')}</button>
        </div>
      )}

      {loading ? (
        <div className="panel empty">{t('loading')}</div>
      ) : rows.length ? (
        <div className="grid-2">
          {rows.map((r) => (
            <div key={r.id} className="panel panel-pad" style={r.childOver ? { borderColor: 'var(--danger)' } : undefined}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 10 }}>
                <h3 style={{ fontSize: 16, display: 'flex', alignItems: 'center', gap: 6 }}>
                  {r.label}{!r.isGroup && <TeamScopeBadge scope={r.team_scope} />}
                </h3>
                <span className="mono" style={{ color: 'var(--text-dim)', fontSize: 13 }}>{Math.round(r.pct)}%</span>
              </div>
              {r.childOver && <div style={{ color: 'var(--danger)', fontSize: 12, fontWeight: 700, marginBottom: 8 }}>{t('childrenExceedParent')}</div>}
              <div className="bar-track"><div className="bar-fill" style={{ width: Math.min(100, r.pct) + '%', background: barColor(r.pct) }} /></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 12, fontSize: 13 }}>
                <span><span style={{ color: 'var(--text-faint)' }}>{t('spent')} </span><b className="mono">{money(r.spent)}</b></span>
                <span><span style={{ color: 'var(--text-faint)' }}>{t('budget')} </span><b className="mono">{money(r.amount)}</b></span>
                <span style={{ color: r.remaining < 0 ? 'var(--danger)' : 'var(--ok)' }}>{t('remaining')} <b className="mono">{money(r.remaining)}</b></span>
              </div>
              {/* A shared pot always reports its FULL consumption; this line
                  says how much of it came from the programs you are looking
                  at, so the split is visible without the balance ever being
                  understated. */}
              {/* A split pot: the whole above, each program underneath. */}
              {(() => {
                const st = calcStatus(r.amount, r.calc)
                if (!st.hasCalc) return null
                return (
                  <details style={{ marginTop: 6 }}>
                    <summary style={{ fontSize: 12, color: 'var(--text-faint)', cursor: 'pointer' }}>
                      {t('budgetCalc')}
                      {!st.matches && (
                        <b style={{ color: 'var(--orange)' }}> · {
                          // A grouped row where only some siblings have working
                          // is not a mismatch — it is an incomplete picture, and
                          // saying "the amount differs" sends someone hunting
                          // for an arithmetic error that is not there.
                          r.isGroup && r.calcParts < r.partCount
                            ? t('calcPartial').replace('{a}', r.calcParts).replace('{b}', r.partCount)
                            : t('calcDiffers')
                        }</b>
                      )}
                    </summary>
                    <table className="data" style={{ marginTop: 4 }}>
                      <tbody>
                        {r.calc.map((c, i) => (
                          <tr key={i}>
                            <td style={{ fontSize: 12 }}>
                              {/* On a grouped row the working comes from several
                                  budgets, so each line says which program it
                                  belongs to. */}
                              {c.program && c.program !== 'both' && (
                                <b style={{ color: c.program === 'frc' ? 'var(--frc)' : 'var(--ftc)', marginInlineEnd: 5 }}>
                                  {c.program.toUpperCase()}
                                </b>
                              )}
                              {c.label || '—'}
                            </td>
                            <td className="num mono" style={{ fontSize: 12 }}>{c.qty} × {money(c.unit)}</td>
                            <td className="num mono" style={{ fontSize: 12 }}>{money(rowTotal(c))}</td>
                          </tr>
                        ))}
                        <tr>
                          <td colSpan={2} style={{ fontSize: 12, fontWeight: 700 }}>{t('total')}</td>
                          <td className="num mono" style={{ fontSize: 12, fontWeight: 700 }}>{money(st.total)}</td>
                        </tr>
                      </tbody>
                    </table>
                  </details>
                )
              })()}
              {r.parts && (
                <div style={{ marginTop: 8, borderTop: '1px solid var(--line)', paddingTop: 6 }}>
                  {r.parts.map((p) => (
                    <div key={p.id} style={{
                      display: 'flex', justifyContent: 'space-between', gap: 8,
                      fontSize: 12, padding: '3px 0', flexWrap: 'wrap',
                    }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <span style={{ color: 'var(--text-faint)' }}>└</span>
                        <TeamScopeBadge scope={p.team_scope} />
                      </span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span className="mono" style={{ color: 'var(--text-dim)' }}>
                          {money(p.spent)} / {money(p.amount)}
                          {p.amount > 0 && p.spent > p.amount &&
                            <b style={{ color: 'var(--danger)' }}> · {t('over')}</b>}
                        </span>
                        {/* Each part is a real budget with its own id. The
                            group row above is a synthetic total and must not
                            offer edit or delete — acting on it would target a
                            budget that does not exist and carry the summed
                            amount of all three. */}
                        {canBudget && (
                          <span style={{ display: 'inline-flex', gap: 2 }}>
                            <button className="btn btn-ghost btn-sm" style={{ padding: '1px 6px', fontSize: 11 }}
                              onClick={() => { setEditing(p); setOpen(true) }}>{t('edit')}</button>
                            {/* Each part owns its own ceiling, so each can be raised on its
                                own — and only while locked, for the same reason as above. */}
                            {locked && canPropose && (
                              <button className="btn btn-ghost btn-sm" style={{ padding: '1px 6px', fontSize: 11 }}
                                onClick={() => setRaising(p)}>{t('requestRaise')}</button>
                            )}
                            <button className="btn btn-ghost btn-sm btn-danger" style={{ padding: '1px 6px', fontSize: 11 }}
                              onClick={() => del(p.id)}>{t('delete')}</button>
                          </span>
                        )}
                      </span>
                      {/* On the part, not the group: the note belongs to one
                          real budget, and FTC can be over while FRC is not. */}
                      <OverspendNote budget={p} canEdit={canBudget} onSaved={load} />
                    </div>
                  ))}
                </div>
              )}
              {!r.isGroup && <OverspendNote budget={r} canEdit={canBudget} onSaved={load} />}
              {!r.isGroup && r.team_scope === SCOPE.BOTH && r.spentInScope !== r.spent && (
                <div style={{ marginTop: 6, fontSize: 12, color: 'var(--text-faint)' }}>
                  {t('sharedPotNote').replace('{v}', money(r.spentInScope))}
                </div>
              )}
              {canBudget && (
                <div style={{ marginTop: 12, display: 'flex', gap: 6 }}>
                  {/* Before the branch, so a budget split across programs gets it too.
                      The category is the same either way; only the AMOUNT is per-program,
                      so only editing and raising are per-part. */}
                  <Link className="btn btn-ghost btn-sm" to={expensesHref(r)}>{t('viewExpenses')}</Link>
                  {r.isGroup ? (
                    <span style={{ color: 'var(--text-faint)', fontSize: 12 }}>{t('editEachPart')}</span>
                  ) : (<>
                    {/* Editing the amount is what a lock stops; requesting a raise is
                        the sanctioned way through it, so that button appears exactly
                        when the other cannot. */}
                    {!locked && (
                      <button className="btn btn-ghost btn-sm" onClick={() => { setEditing(r); setOpen(true) }}>{t('edit')}</button>
                    )}
                    {locked && canPropose && (
                      <button className="btn btn-ghost btn-sm" onClick={() => setRaising(r)}>{t('requestRaise')}</button>
                    )}
                    {!locked && (
                      <button className="btn btn-ghost btn-sm btn-danger" onClick={() => del(r.id)}>{t('delete')}</button>
                    )}
                  </>)}
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="panel empty-cta">
          <p>{t('noBudgetsYet')}</p>
          {canBudget && <button className="btn btn-primary" onClick={() => { setEditing(null); setOpen(true) }}>+ {t('addFirst')}</button>}
        </div>
      )}

      {/* The page already knows every budget's label, including the program
          suffix, so the log does not have to re-derive it from ids. */}
      <RaiseLog rows={raises} onDecide={decideRaise} isMentor={isMentor}
        labelOf={(id) => {
          const b = budgets.find((x) => x.id === id)
          if (!b) return null
          const cat = b.category_id
            ? (lk.categoryName[b.category_id] || '—')
            : t('overall')
          return b.team_scope && b.team_scope !== 'both'
            ? `${cat} · ${b.team_scope.toUpperCase()}`
            : cat
        }} />

      {raising && (

        <BudgetRaise

          budget={raising}

          spent={raising.spent}

          isMentor={isMentor}

          onClose={() => setRaising(null)}

          onDone={(msg) => { setRaising(null); if (msg) toast.success(msg); invalidate('budgets'); load() }}

        />

      )}

      {open && (
        <BudgetForm
          editing={editing} seasonId={activeId} categoryTree={lk.categoryTree} existing={budgets}
          onClose={() => setOpen(false)} onSaved={() => { setOpen(false); toast.success(t('saved')); load() }}
        />
      )}
    </div>
  )
}

function BudgetForm({ editing, seasonId, categoryTree, existing, onClose, onSaved }) {
  const { t } = useI18n()
  const [categoryId, setCategoryId] = useState(editing?.category_id || '')
  const [amount, setAmount] = useState(editing?.amount || '')
  const [teamScope, setTeamScope] = useState(editing?.team_scope || 'both')
  const [calc, setCalc] = useState(() => (editing?.calc?.length ? editing.calc : [emptyCalcRow()]))
  const calcSum = calcTotal(calc)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  // One pot per category PER PROGRAM now, so the "already taken" test has to
  // include the program or it would block a legitimate second budget.
  const taken = new Set(existing.filter((b) => b.id !== editing?.id)
    .map((b) => `${b.category_id || '__overall__'}|${b.team_scope || 'both'}`))

  async function save() {
    if (!(Number(amount) >= 0)) { setErr(t('requiredField') + ': ' + t('amount')); return }
    setErr(''); setBusy(true)
    const payload = { season_id: seasonId, category_id: categoryId || null, amount: Number(amount), team_scope: teamScope, calc: cleanCalc(calc) }
    const res = editing
      ? await mutate('budgets', (q) => q.update(payload).eq('id', editing.id))
      : await mutate('budgets', (q) => q.insert(payload))
    setBusy(false)
    if (res.error) { setErr(res.error.message); return }
    onSaved()
  }

  return (
    <Modal
      title={t('setBudget')} onClose={onClose}
      footer={<>
        <button className="btn btn-ghost" onClick={onClose}>{t('cancel')}</button>
        <button className="btn btn-primary" onClick={save} disabled={busy}>{busy ? '…' : t('save')}</button>
      </>}
    >
      {/* The working behind the figure. Filling it in is optional; the amount
          stays authoritative either way, which is why "החל" is a button and
          not automatic — rounding a total up is a decision, not a mistake. */}
      <div className="field">
        <label>{t('budgetCalc')}</label>
        <p style={{ color: 'var(--text-faint)', fontSize: 12, margin: '0 0 6px' }}>{t('budgetCalcHint')}</p>
        {calc.map((r, i) => (
          <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <input placeholder={t('description')} value={r.label} style={{ flex: '2 1 10rem' }}
              onChange={(e) => setCalc(calc.map((x, ix) => (ix === i ? { ...x, label: e.target.value } : x)))} />
            <input type="number" step="any" placeholder={t('quantity')} value={r.qty} style={{ flex: '1 1 5rem' }}
              onChange={(e) => setCalc(calc.map((x, ix) => (ix === i ? { ...x, qty: e.target.value } : x)))} />
            <span style={{ color: 'var(--text-faint)' }}>×</span>
            <input type="number" step="any" placeholder="₪" value={r.unit} style={{ flex: '1 1 5rem' }}
              onChange={(e) => setCalc(calc.map((x, ix) => (ix === i ? { ...x, unit: e.target.value } : x)))} />
            <span className="mono" style={{ flex: '0 0 6rem', textAlign: 'end', color: 'var(--text-dim)' }}>
              {money(rowTotal(r))}
            </span>
            {calc.length > 1 && (
              <button type="button" className="btn btn-ghost btn-sm btn-danger"
                onClick={() => setCalc(calc.filter((_, ix) => ix !== i))}>✕</button>
            )}
          </div>
        ))}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-sm" onClick={() => setCalc([...calc, emptyCalcRow()])}>
            + {t('addRow')}
          </button>
          {calcSum > 0 && (
            <>
              <b className="mono">{t('total')}: {money(calcSum)}</b>
              <button type="button" className="btn btn-sm" onClick={() => setAmount(String(calcSum))}>
                {t('applyToAmount')}
              </button>
            </>
          )}
        </div>
      </div>

      <div className="field">
        <label>{t('teamScope')}</label>
        <TeamScopePicker value={teamScope} onChange={setTeamScope} />
        <p style={{ color: 'var(--text-faint)', fontSize: 12, margin: '4px 0 0' }}>{t('budgetScopeHint')}</p>
      </div>

      <div className="field">
        <label>{t('category')}</label>
        <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} disabled={!!editing}>
          <option value="" disabled={taken.has(`__overall__|${teamScope}`)}>{t('overall')}</option>
          {categoryTree.map((c) => (
            <option key={c.id} value={c.id} disabled={taken.has(`${c.id}|${teamScope}`)}>{catLabel(c)}</option>
          ))}
        </select>
        {categoryTree.length === 0 && <p style={{ color: 'var(--text-faint)', fontSize: 12, marginTop: 6 }}>{t('noCategoriesHint')}</p>}
      </div>
      <div className="field">
        <label>{t('budget')} (₪)</label>
        <input type="number" step="0.01" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </div>
      {err && <div className="err">{err}</div>}
    </Modal>
  )
}
