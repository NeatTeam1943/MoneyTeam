import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useScenario } from '../lib/useScenario'
import { supabase, withTimeout } from '../lib/supabase'
import { fetchCached } from '../lib/seasonCache'
import { useAuth } from '../context/AuthContext'
import { useSeason } from '../context/SeasonContext'
import { useI18n } from '../lib/i18n'
import { useToast } from '../lib/toast'
import { useLookups } from '../lib/useLookups'
import { useTeamScope } from '../context/TeamScopeContext'
import { TeamScopeBadge } from '../components/TeamScope'
import SortControls from '../components/SortControls'
import { money, amountColor, signedColor, lineTotal, qtyOf } from '../lib/format'
import { projectAccounts, projectBudgets, newlyNegative, newlyOver as newlyOverOf } from '../domain/simulation'
import { sortRows } from '../domain/shopping'
import { goalImpact, goalsAfterPlan } from '../domain/goals'
import SavedSimulations from '../components/SavedSimulations'
import SimulationPrint from '../components/SimulationPrint'
import YearOutlook from '../components/YearOutlook'
import { yearOutlook } from '../domain/yearOutlook'


// What-if planner. It answers the question a mentor actually asks in front of
// a wish list: "if I approve this lot, what breaks?"
//
// Nothing here writes to the database — it takes today's real balances and
// budget burn, layers the selected wish-list items on top as if they had been
// bought, adds any income you say you expect, and shows where that lands.
// Deliberately simple arithmetic, not a forecast: no trend fitting, no
// guessing at future spend you have not listed.
export default function Simulation() {
  const { t } = useI18n()
  const { session } = useAuth()
  const uid = session?.user?.id
  const { activeId, active } = useSeason()
  const toast = useToast()
  const lk = useLookups()
  const ts = useTeamScope()

  const [items, setItems] = useState([])
  const [budgets, setBudgets] = useState([])
  const [opening, setOpening] = useState([])
  const [lines, setLines] = useState([])
  const [balances, setBalances] = useState([])
  const [goals, setGoals] = useState([])
  const [loading, setLoading] = useState(true)

  // Everything the user builds up is one object, kept in localStorage so a trip
  // to Transactions no longer wipes it. A Set does not survive JSON, so the
  // picked ids are stored as an array and adapted here.
  const EMPTY = { pickedIds: [], fundFrom: '', fundBy: {}, incomes: [], extras: [], guessPrice: {} }
  const [scenario, setScenario, clearScenario, scenarioDirty] = useScenario(activeId, EMPTY)

  // Arriving from "open in simulation" on the transaction form. Added as an
  // ad-hoc row, NOT saved as a transaction — the whole point is to see what the
  // purchase would do before committing to it.
  const [params, setParams] = useSearchParams()

  // Restores the TYPED parts only and leaves the list picks empty — the saved
  // row holds nothing else, on purpose.
  const loadSaved = (row) => {
    // `_pickedIds` is set by a re-apply, which has already worked out which
    // saved rows still exist. Opening WITHOUT re-applying restores the ids as
    // saved — the ones that are gone simply will not match anything on the
    // list, which is the honest result and costs nothing to show.
    const ids = row._pickedIds
      ?? (row.picked || []).map((p) => p.item_id).filter(Boolean)

    setScenario((sc) => ({
      ...sc,
      extras: row.extras || [],
      incomes: row.incomes || [],
      fundFrom: row.fund_from || sc.fundFrom,
      pickedIds: ids,
      // Per-item funding travels with the frozen rows.
      fundBy: Object.fromEntries((row.picked || [])
        .filter((p) => p.fund_account_id)
        .map((p) => [p.item_id, p.fund_account_id])),
      guessPrice: {},
    }))
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  // A shared link. Fetched once; if the row is gone the page just carries on
  // rather than showing an error for something the sender deleted.
  useEffect(() => {
    const id = params.get('sim')
    if (!id) return
    supabase.from('saved_simulations').select('*').eq('id', id).maybeSingle()
      .then(({ data }) => { if (data) loadSaved(data) })
    setParams(new URLSearchParams(), { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    const amount = Number(params.get('amount'))
    if (!(amount > 0)) return
    setScenario((sc) => ({
      ...sc,
      extras: [...(sc.extras || []), {
        id: `draft-${Date.now()}`,
        label: params.get('label') || '',
        amount,
        category_id: params.get('category') || null,
        team_scope: params.get('scope') || 'both',
        account_id: params.get('account') || null,
      }],
    }))
    // Cleared so a reload does not add the same row again.
    setParams(new URLSearchParams(), { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const picked = useMemo(() => new Set(scenario.pickedIds), [scenario.pickedIds])
  const setPicked = (next) => {
    const value = typeof next === 'function' ? next(new Set(scenario.pickedIds)) : next
    setScenario((sc) => ({ ...sc, pickedIds: [...value] }))
  }
  // Default account for anything newly picked. Individual rows can override it,
  // because one basket is often paid from more than one place — part from the
  // bank, part from store credit.
  const fundFrom = scenario.fundFrom
  const setFundFrom = (v) => setScenario((sc) => ({ ...sc, fundFrom: typeof v === 'function' ? v(sc.fundFrom) : v }))
  const fundBy = scenario.fundBy
  const setFundBy = (v) => setScenario((sc) => ({ ...sc, fundBy: typeof v === 'function' ? v(sc.fundBy) : v }))     // { [itemId]: accountId }
  const incomes = scenario.incomes
  const setIncomes = (v) => setScenario((sc) => ({ ...sc, incomes: typeof v === 'function' ? v(sc.incomes) : v }))   // [{ label, amount, account_id }]
  // Things that are not on the shopping list yet. The point of the page is to
  // decide whether they SHOULD be, so they have to be costable before they
  // exist as records.
  const extras = scenario.extras
  const setExtras = (v) => setScenario((sc) => ({ ...sc, extras: typeof v === 'function' ? v(sc.extras) : v }))     // [{ id, label, amount, category_id, team_scope, account_id }]

  async function load() {
    if (!activeId) { setLoading(false); return }
    try {
      const [it, bg, tl, bal, gl, op] = await withTimeout(Promise.all([
        fetchCached('shopping_items', { seasonId: activeId }),
        fetchCached('budgets', { seasonId: activeId }),
        supabase.from('ledger_lines_full').select('amount,budget_id,team_scope,category_id,season_id,tx_team_scope').eq('season_id', activeId),
        supabase.from('account_balances').select('*'),
        supabase.from('active_goals').select('id,name,target,reserved,team_scope,archived_at,target_date'),
        // Where the season started, so the projection is comparable against
        // it rather than floating on its own.
        supabase.rpc('season_opening_balances', { p_season_id: activeId }),
      ]))
      if (!it.error) setItems(it.data || [])
      if (!bg.error) setBudgets(bg.data || [])
      if (!tl.error) setLines(tl.data || [])
      if (!gl.error) setGoals(gl.data || [])
      if (!bal.error) setBalances(bal.data || [])
      if (!op.error) setOpening(op.data || [])
    } catch (e) {
      if (e.message === 'timeout') toast.error(t('loadTimedOut'))
    } finally { setLoading(false) }
  }
  useEffect(() => { if (uid) load(); else setLoading(false) }, [activeId, uid])   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (!fundFrom && lk.accountsActive.length) setFundFrom(lk.accountsActive[0].id) }, [lk.accountsActive, fundFrom])

  // Only things still genuinely outstanding can be "planned" — anything already
  // ordered or received is real spend and is already in the balances.
  const open = useMemo(() => items.filter(
    (r) => ts.matches(r.team_scope) && lk.statusRules.open.includes(r.status)
  ), [items, ts])

  // A price typed here is a guess for the scenario only — it is never written
  // back to the shopping item. Someone planning wants to ask "what if this
  // costs 400" without committing a number they do not have yet, and quietly
  // saving it would turn a guess into a quoted price.
  // Filters for the item table. Not part of the scenario: they change what you
  // are looking at, not what you are planning, and a saved filter would make a
  // returning user think items had vanished.
  const [fCategory, setFCategory] = useState('')
  const [fSearch, setFSearch] = useState('')
  // Sortable like the shopping list. Not part of the scenario: it changes what
  // you are looking at, not what you are planning.
  const [sort, setSort] = useState({ col: 'priority', dir: 'asc', then: 'name', thenDir: 'asc' })
  function toggleSort(col) {
    setSort((s0) => (s0.col === col
      ? { ...s0, col, dir: s0.dir === 'asc' ? 'desc' : 'asc' }
      : { ...s0, col, dir: 'asc' }))
  }

  const guessPrice = scenario.guessPrice || {}
  const setGuess = (id, v) =>
    setScenario((sc) => ({ ...sc, guessPrice: { ...(sc.guessPrice || {}), [id]: v } }))
  const cost = (r) => {
    const real = lineTotal(r)
    if (real > 0) return real
    const g = Number(guessPrice[r.id])
    return g > 0 ? g * qtyOf(r) : 0
  }
  // "priced" now includes anything given a guess, so a guessed row can be
  // picked and funded like any other.
  // Category picks up descendants, so choosing רובוט includes מנועים.
  const visible = useMemo(() => {
    const set = fCategory ? lk.descendantsOf(fCategory) : null
    const q = fSearch.trim().toLowerCase()
    return open.filter((r) => {
      if (set && !set.has(r.category_id)) return false
      if (!q) return true
      return [r.name, lk.categoryName[r.category_id], r.sku, r.vendor, r.notes]
        .some((v) => String(v || '').toLowerCase().includes(q))
    })
  }, [open, fCategory, fSearch, lk])

  // The same comparator the shopping list uses, so "sort by category" means the
  // same thing on both screens rather than two near-identical implementations.
  const sorted = useMemo(() => sortRows(visible, sort, {
    rankOf: Object.fromEntries(lk.levels.map((l) => [l.id, l.rank])),
    statusLabel: t,
  }), [visible, sort, lk.levels, t])

  const priced = useMemo(() => sorted.filter((r) => cost(r) > 0), [sorted, guessPrice])
  const unpriced = useMemo(() => sorted.filter((r) => cost(r) <= 0), [sorted, guessPrice])

  const selected = useMemo(() => open.filter((r) => picked.has(r.id)), [open, picked])
  const accountFor = (id) => fundBy[id] || fundFrom
  const scopedExtras = useMemo(() => extras.filter((e) => ts.matches(e.team_scope || 'both')), [extras, ts])
  const extrasSpend = useMemo(() => scopedExtras.reduce((s, e) => s + (Number(e.amount) || 0), 0), [scopedExtras])
  const plannedSpend = useMemo(
    () => selected.reduce((s, r) => s + cost(r), 0) + extrasSpend, [selected, extrasSpend])
  const plannedIncome = useMemo(() => incomes.reduce((s, r) => s + (Number(r.amount) || 0), 0), [incomes])

  const toggle = (id) => setPicked((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  const SortTh = ({ col, label, num }) => (
    <th onClick={() => toggleSort(col)} className={num ? 'num' : undefined}
      style={{ cursor: 'pointer' }}>
      {label}{sort.col === col ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}
    </th>
  )

  // Reserved money is neither a budget nor a request, so it is not added to
  // either total — it only changes what "available" means.
  const impact = useMemo(
    () => goalImpact(plannedSpend, balances.reduce((s0, b) => s0 + (Number(b.balance) || 0), 0),
      goals.filter((g) => ts.matches(g.team_scope))),
    [plannedSpend, balances, goals, ts])

  // Per goal, not just a total: planning is where someone chooses between a
  // purchase and a goal, and that choice needs the goals named.
  const goalsNow = useMemo(
    () => goals.filter((g) => ts.matches(g.team_scope) && !g.archived_at),
    [goals, ts])
  const goalOutlook = useMemo(
    () => goalsAfterPlan(goalsNow, balances.reduce((s0, b) => s0 + (Number(b.balance) || 0), 0), plannedSpend),
    [goalsNow, balances, plannedSpend])

  const pickAll = () => setPicked(new Set(priced.map((r) => r.id)))
  const pickNone = () => setPicked(new Set())
  /**
   * Add or remove a whole priority, without disturbing the rest.
   *
   * This used to REPLACE the selection outright, so picking a second
   * priority silently cleared the first — there was no way to simulate
   * "everything critical plus everything high", which is the ordinary
   * question this screen exists to answer.
   *
   * Clicking a level that is already fully picked removes it again, so the
   * buttons behave like the toggles they look like.
   */
  const idsAtLevel = (levelId) =>
    priced.filter((r) => r.priority_level_id === levelId).map((r) => r.id)

  const levelFullyPicked = (levelId) => {
    const ids = idsAtLevel(levelId)
    return ids.length > 0 && ids.every((id) => picked.has(id))
  }

  const pickByLevel = (levelId) => setPicked((s) => {
    const n = new Set(s)
    const ids = idsAtLevel(levelId)
    // Nothing at this level is pickable (all unpriced, or none exist):
    // leave the selection alone rather than appearing to do something.
    if (!ids.length) return n
    if (ids.every((id) => n.has(id))) ids.forEach((id) => n.delete(id))
    else ids.forEach((id) => n.add(id))
    return n
  })

  // ---- projected account balances -----------------------------------------
  const projectedAccounts = useMemo(() => projectAccounts({
    balances, incomes, picked: selected, extras: scopedExtras,
    accountFor, defaultAccount: fundFrom,
  }), [balances, incomes, selected, scopedExtras, fundBy, fundFrom])   // eslint-disable-line react-hooks/exhaustive-deps

  const totalAfter = projectedAccounts.reduce((s, a) => s + a.after, 0)

  // The year-end picture WITH the plan applied. This is the case that
  // justified building it: a simulation that adds expected sponsorship
  // changes where the season lands, and nothing else here showed that —
  // the other figures all stop at today's balance.
  const goingNegative = newlyNegative(projectedAccounts)

  // ---- projected budget burn ----------------------------------------------
  const budgetCat = useMemo(() => Object.fromEntries(budgets.map((b) => [b.id, b.category_id])), [budgets])
  const budgetForCategory = (categoryId) => (budgets.find((b) => b.category_id === categoryId) || {}).id || null

  const projectedBudgets = useMemo(() => projectBudgets({
    // The WHOLE list, deliberately. Filtering here used to hide the other
    // program's budgets from resolution as well as from the screen, so their
    // spending fell through onto the nearest shared pot — a shared budget
    // reported FTC purchases as its own the moment an FRC filter was on.
    // The program filter now only decides which rows are shown.
    budgets,
    isVisible: (b) => ts.matches(b.team_scope),
    lines,
    picked: selected,
    extras: scopedExtras,
    budgetCategory: budgetCat,
    inScopeFor: (b) => {
      const set = b.category_id ? lk.descendantsOf(b.category_id) : null
      return (cid) => (b.category_id ? (cid && set.has(cid)) : true)
    },
    labelFor: (b) => (b.category_id ? (lk.categoryName[b.category_id] || t('uncategorized')) : t('overall'))
      + ((b.team_scope && b.team_scope !== 'both') ? ` · ${b.team_scope.toUpperCase()}` : ''),
    // Same ownership model as the Budgets page — without it each program's pot
    // reports the whole category's spend.
    parentOf: lk.parentOf,
  }).sort((a, b) => (a.label === t('overall') ? -1 : 0) - (b.label === t('overall') ? -1 : 0) || b.after - a.after),
    [budgets, lines, selected, scopedExtras, budgetCat, lk, t, ts])

  const newlyOver = newlyOverOf(projectedBudgets, projectedBudgets.ownership)

  // Items whose category has no budget at all — easy to miss, and they quietly
  // consume cash without showing up against any line.
  const unbudgeted = useMemo(
    () => [...selected, ...scopedExtras].filter((r) => !budgetForCategory(r.category_id)),
    [selected, scopedExtras, budgets])   // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * What will actually leave the accounts between now and year end.
   *
   * Not "every unspent budget shekel PLUS everything ticked". A purchase you
   * tick usually comes out of a budget that is itself sitting in "budgeted and
   * not yet spent", so adding the two charged the same money twice and made
   * the projection look far worse than the plan really is — by the full value
   * of every budgeted item in the basket.
   *
   * Per budget it is whichever is larger: the plan, or the allowance still
   * unspent. Spending inside a budget CONSUMES the allowance; it does not add
   * to it. Floored at zero, because a budget already overspent commits nothing
   * further and a negative would credit the projection for going over.
   */
  const budgetOutflow = useMemo(
    () => projectedBudgets.reduce(
      (s, b) => s + Math.max(0, b.planned, b.amount - b.spent), 0),
    [projectedBudgets])

  /**
   * Planned spending with no budget behind it. This one really is on top:
   * nothing in `budgetOutflow` has accounted for it, and it still leaves the
   * account. It is the same list the page already warns about below.
   */
  const unbudgetedSpend = useMemo(
    () => unbudgeted.reduce((s, r) => s + (r.amount != null ? Number(r.amount) || 0 : cost(r)), 0),
    [unbudgeted])   // eslint-disable-line react-hooks/exhaustive-deps

  const outlook = useMemo(() => yearOutlook({
    opening: (opening || []).reduce((s, b) => s + (Number(b.balance) || 0), 0),
    balanceNow: balances.reduce((s, b) => s + (Number(b.balance) || 0), 0),
    // Worked out per budget rather than from the totals, so a ticked purchase
    // is not charged twice — see budgetOutflow.
    committed: budgetOutflow,
    plannedIncome,
    // Only the part no budget covers; the rest is already inside committed.
    plannedSpend: unbudgetedSpend,
    // Real money already on its way — a post-dated cheque — on top of whatever
    // the simulation itself invents. Outside the balance by design, but inside
    // the year-end projection, because by then it has cleared.
    expectedIncome: balances.reduce((s, b) => s + (Number(b.expected) || 0), 0),
  }), [opening, balances, budgetOutflow, unbudgetedSpend, plannedIncome])

  const addExtra = () => setExtras([...extras, {
    id: `x${Date.now()}`, label: '', amount: '', category_id: '', team_scope: 'both', account_id: fundFrom,
  }])
  const setExtra = (i, k, v) => setExtras(extras.map((r, idx) => idx === i ? { ...r, [k]: v } : r))
  const removeExtra = (i) => setExtras(extras.filter((_, idx) => idx !== i))

  const addIncome = () => setIncomes([...incomes, { label: '', amount: '', account_id: fundFrom }])
  const setIncome = (i, k, v) => setIncomes(incomes.map((r, idx) => idx === i ? { ...r, [k]: v } : r))
  const removeIncome = (i) => setIncomes(incomes.filter((_, idx) => idx !== i))

  if (loading) return <div className="panel empty">{t('loading')}</div>

  return (
    <div>
      {/* The printed document. Not this view with its controls hidden —
          a separate one, because the screen is for BUILDING a plan and
          the page is for reading its conclusion. */}
      <SimulationPrint
        seasonName={active?.name}
        selected={selected}
        extras={extras}
        incomes={incomes}
        plannedSpend={plannedSpend}
        plannedIncome={plannedIncome}
        totalAfter={totalAfter}
        outlook={outlook}
        projectedAccounts={projectedAccounts}
        goingNegative={goingNegative}
        newlyOver={newlyOver}
        goalOutlook={goalOutlook}
        costOf={cost}
      />

      <div className="sim-print-hide">
      <p style={{ color: 'var(--text-faint)', fontSize: 13, marginTop: 0 }}>{t('simulationHint')}</p>

      {/* One line, not a panel. The previous version was a full bordered box
          with a heading and a paragraph — an explanation the size of a warning,
          for a thing that is working correctly. */}
      {/* Only on paper. A shared PDF without the season and the date is a page
          of numbers nobody can place — the same reason every export carries a
          provenance sheet. */}
      <div className="print-only" style={{ marginBottom: 14 }}>
        <div style={{ fontSize: 12, letterSpacing: '.08em', color: '#666' }}>NEAT TEAM 1943</div>
        <div style={{ fontSize: 20, fontWeight: 700 }}>{t('simulation')} · {active?.name || ''}</div>
        <div style={{ fontSize: 12, color: '#666' }}>
          {new Date().toLocaleDateString('he-IL')}
        </div>
      </div>

      <div className="no-print">

        <SavedSimulations
          seasonId={activeId}
          scenario={scenario}
          onLoad={loadSaved}
          liveItems={items}
          balances={balances}
        />
      </div>

      {scenarioDirty && (
        <p style={{
          display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap',
          margin: '0 0 12px', fontSize: 12, color: 'var(--text-faint)',
        }}>
          <span title={t('scenarioKeptHint')}>{t('scenarioKept')}</span>
          <button className="btn btn-ghost btn-sm" onClick={clearScenario}>{t('scenarioClear')}</button>
        </p>
      )}

      <div className="stats">
        <Stat k={t('plannedSpend')} v={money(plannedSpend)} c="var(--out)" />
        <Stat k={t('plannedIncome')} v={money(plannedIncome)} c="var(--in)" />
        <Stat k={t('projectedTotal')} v={money(totalAfter)} c={amountColor(totalAfter)} />
        <Stat k={t('itemsPicked')} v={`${selected.length}/${priced.length}`} c="var(--text)" />
        {/* Shown whenever goals exist, not only once something is reserved.
            A goal with a target and nothing set aside yet is the normal
            starting state, and hiding the figure there meant the screen said
            nothing about goals precisely when someone was deciding what to
            reserve. */}
        {goalsNow.length > 0 && (
          <Stat k={t('availableAfterGoals')} v={money(impact.available)}
            c={impact.intrudes ? 'var(--danger)' : 'var(--ok)'} />
        )}
      </div>

      {(goingNegative.length > 0 || newlyOver.length > 0 || unbudgeted.length > 0 || impact.intrudes) && (
        <div className="panel panel-pad" style={{ borderColor: 'var(--danger)', marginTop: 14 }}>
          <div className="section-title" style={{ marginTop: 0, color: 'var(--danger)' }}>{t('whatBreaks')}</div>
          <ul style={{ margin: 0, paddingInlineStart: 18, fontSize: 13, lineHeight: 1.9 }}>
            {goingNegative.map((a) => <li key={a.id}>{t('accountGoesNegative').replace('{a}', a.name).replace('{v}', money(a.after))}</li>)}
            {newlyOver.map((b) => <li key={b.id}>{t('budgetGoesOver').replace('{b}', b.label).replace('{v}', money(b.after - b.amount))}</li>)}
            {unbudgeted.length > 0 && <li>{t('itemsWithNoBudget').replace('{n}', unbudgeted.length)}</li>}
            {/* One more thing this plan costs, so it belongs in the same
                list as the other consequences rather than a banner. */}
            {impact.intrudes && <li>{t('planHitsGoals').replace('{v}', money(impact.intrusion))}</li>}
            {/* One more thing this plan costs, in the same list as the rest —
                not a banner of its own. */}
          </ul>
        </div>
      )}

      {/* Goals as they stand after the plan. Reservations are reduced in
          list order, not pro rata: if money runs short someone picks which
          goal waits, and spreading the shortfall evenly would be a decision
          nobody made. */}
      {goalsNow.length > 0 && (
        <>
          <div className="section-title">{t('goalsAfterPlan')}</div>
          <div className="panel table-wrap">
            <table className="data">
              <thead><tr>
                <th>{t('name')}</th>
                <th className="num">{t('target')}</th>
                <th className="num">{t('reserved')}</th>
                <th className="num">{t('afterPlan')}</th>
                <th className="num">{t('shortBy')}</th>
              </tr></thead>
              <tbody>
                {goalOutlook.rows.map((g) => (
                  <tr key={g.id}>
                    <td>{g.name}</td>
                    <td className="num mono">{money(g.target)}</td>
                    <td className="num mono">{money(g.reservedBefore)}</td>
                    <td className="num mono" style={{ color: g.lost > 0 ? 'var(--danger)' : undefined }}>
                      {money(g.reservedAfter)}{g.lost > 0 ? ` (-${money(g.lost)})` : ''}</td>
                    <td className="num mono" style={{ color: g.metAfter ? 'var(--ok)' : undefined }}>
                      {g.metAfter ? '✓' : money(g.shortAfter)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* The figure that answers "could we also start saving for X". */}
          <p style={{ fontSize: 13, color: 'var(--text-dim)', margin: '8px 0 16px' }}>
            {t('unclaimedAfterPlan').replace('{v}', money(goalOutlook.unclaimed))}</p>
        </>
      )}

      <div className="section-title">{t('projectedBalances')}</div>
      <div className="panel table-wrap">
        <table className="data">
          <thead><tr>
            <th>{t('account')}</th>
            <th className="num">{t('current')}</th>
            <th className="num">{t('change')}</th>
            <th className="num">{t('projected')}</th>
          </tr></thead>
          <tbody>
            {projectedAccounts.map((a) => (
              <tr key={a.id}>
                <td>{a.name}</td>
                <td className="num mono" style={{ color: amountColor(a.before) }}>{money(a.before)}</td>
                <td className="num mono" style={{ color: a.delta ? signedColor(a.delta) : 'var(--text-faint)' }}>
                  {a.delta ? (a.delta > 0 ? '+' : '') + money(a.delta) : '—'}
                </td>
                <td className="num mono" style={{ color: amountColor(a.after), fontWeight: 700 }}>{money(a.after)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="section-title">{t('expectedIncome')}</div>
      <div className="panel panel-pad">
        {incomes.map((r, i) => (
          <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 8, flexWrap: 'wrap' }}>
            <input placeholder={t('description')} value={r.label} onChange={(e) => setIncome(i, 'label', e.target.value)} style={{ flex: '2 1 160px' }} />
            <input type="number" step="0.01" min="0" placeholder="₪" value={r.amount} onChange={(e) => setIncome(i, 'amount', e.target.value)} style={{ flex: '1 1 120px' }} />
            <select value={r.account_id} onChange={(e) => setIncome(i, 'account_id', e.target.value)} style={{ flex: '1 1 150px' }}>
              {lk.accountsActive.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <button className="btn btn-ghost btn-sm btn-danger" onClick={() => removeIncome(i)}>✕</button>
          </div>
        ))}
        <button className="btn btn-sm" onClick={addIncome}>+ {t('addIncomeRow')}</button>
      </div>

      <div className="section-title">{t('projectedBudgets')}</div>
      <div className="panel table-wrap">
        <table className="data">
          <thead><tr>
            <th className="num">{t('budget')}</th>
            <th className="num">{t('spent')}</th>
            <th className="num">{t('planned')}</th>
            <th className="num">{t('projected')}</th>
            <th className="num">{t('remaining')}</th>
            <th className="num">%</th>
          </tr></thead>
          <tbody>
            {projectedBudgets.map((b) => (
              <tr key={b.id} style={b.nowOver ? { background: 'rgba(224,56,76,.06)' } : undefined}>
                <td>{b.label}{b.nowOver && !b.wasOver && <span className="pill" style={{ marginInlineStart: 6, background: 'rgba(224,56,76,.14)', color: 'var(--danger)' }}>{t('newlyOver')}</span>}</td>
                <td className="num mono">{money(b.spent)}</td>
                <td className="num mono" style={{ color: b.planned ? 'var(--out)' : 'var(--text-faint)' }}>{b.planned ? money(b.planned) : '—'}</td>
                <td className="num mono" style={{ fontWeight: 700 }}>{money(b.after)}</td>
                <td className="num mono" style={{ color: amountColor(b.remaining) }}>{money(b.remaining)}</td>
                <td className="num mono" style={{ color: b.pct > 100 ? 'var(--danger)' : 'var(--text-faint)' }}>{b.amount > 0 ? Math.round(b.pct) + '%' : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!projectedBudgets.length && <div className="empty">{t('noBudgetsYet')}</div>}
      </div>

      <div className="section-title">{t('adHocItems')}</div>
      <div className="panel panel-pad">
        <p style={{ color: 'var(--text-faint)', fontSize: 13, marginTop: 0 }}>{t('adHocHint')}</p>
        {extras.map((r, i) => (
          <div key={r.id} style={{ display: 'flex', gap: 6, marginBottom: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input placeholder={t('description')} value={r.label}
              onChange={(e) => setExtra(i, 'label', e.target.value)} style={{ flex: '2 1 12rem' }} />
            <input type="number" step="0.01" min="0" placeholder="₪" value={r.amount}
              onChange={(e) => setExtra(i, 'amount', e.target.value)} style={{ flex: '1 1 7rem' }} />
            <select value={r.category_id} onChange={(e) => setExtra(i, 'category_id', e.target.value)} style={{ flex: '1 1 10rem' }}>
              <option value="">{t('uncategorized')}</option>
              {lk.categoryTree.map((c) => <option key={c.id} value={c.id}>{c.path || c.name}</option>)}
            </select>
            <select value={r.team_scope} onChange={(e) => setExtra(i, 'team_scope', e.target.value)} style={{ flex: '0 1 7rem' }}>
              <option value="both">{t('scope_both')}</option>
              <option value="frc">{t('scope_frc')}</option>
              <option value="ftc">{t('scope_ftc')}</option>
            </select>
            <select value={r.account_id || fundFrom} onChange={(e) => setExtra(i, 'account_id', e.target.value)} style={{ flex: '1 1 9rem' }}>
              {lk.accountsActive.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <button className="btn btn-ghost btn-sm btn-danger" onClick={() => removeExtra(i)}>✕</button>
          </div>
        ))}
        <button className="btn btn-sm" onClick={addExtra}>+ {t('addAdHoc')}</button>
      </div>

      {/* Above the item list and below the projections it summarises. The
          list is long, so anything after it is effectively hidden; at the
          top it sat before the figures it depends on. */}
      <YearOutlook outlook={outlook} isSimulation />

      <div className="section-title">{t('pickItems')}</div>
      <div className="toolbar">
        {/* The filter state and logic existed but nothing rendered these,
            so there was no way to pick a category — the feature was
            unreachable rather than missing. */}
        <select value={fCategory} onChange={(e) => setFCategory(e.target.value)}>
          <option value="">{t('category')}: {t('all')}</option>
          {lk.categoryTree.map((c) => (
            <option key={c.id} value={c.id}>{c.path || c.name}</option>
          ))}
        </select>
        <input value={fSearch} onChange={(e) => setFSearch(e.target.value)}
          placeholder={t('searchShopping')}
          style={{ flex: '1 1 9rem', minWidth: '7rem' }} />
        {(fSearch || fCategory) && (
          <button className="btn btn-ghost btn-sm"
            onClick={() => { setFSearch(''); setFCategory('') }}>✕</button>
        )}
        <SortControls sort={sort} setSort={setSort} columns={[
          { col: 'name', label: t('name') },
          { col: 'category', label: t('category') },
          { col: 'priority', label: t('priority') },
          { col: 'est_price', label: t('unitPrice') },
          { col: 'total', label: t('total') },
        ]} />
        <select value={fundFrom} onChange={(e) => { setFundFrom(e.target.value); setFundBy({}) }}
          title={t('defaultFundHint')}>
          {lk.accountsActive.map((a) => <option key={a.id} value={a.id}>{t('defaultFund')}: {a.name}</option>)}
        </select>
        {/* window.print(): the browser's own PDF export. Every phone has it,
            the output has selectable text, and it costs no dependency. */}
        <button className="btn btn-sm" onClick={() => window.print()}>{t('shareAsPdf')}</button>
        <button className="btn btn-sm" onClick={pickAll}>{t('selectAll')}</button>
        <button className="btn btn-sm" onClick={pickNone}>{t('selectNone')}</button>
        {/* Active state: with the buttons able to combine, "which priorities
            am I looking at" is no longer answerable from the table alone. */}
        {lk.levels.map((l) => {
          const on = levelFullyPicked(l.id)
          const n = idsAtLevel(l.id).length
          return (
            <button key={l.id} className={'btn btn-sm' + (on ? ' btn-primary' : '')}
              aria-pressed={on} disabled={!n}
              title={n ? undefined : t('noRows')}
              onClick={() => pickByLevel(l.id)}>
              {l.name}{n ? ` (${n})` : ''}
            </button>
          )
        })}
      </div>

      <div className="panel table-wrap">
        <table className="data">
          <thead><tr>
            <th></th>
            <SortTh col="name" label={t('name')} />
            <th>{t('teamScope')}</th>
            <SortTh col="category" label={t('category')} />
            <SortTh col="priority" label={t('priority')} />
            <SortTh col="est_price" label={t('unitPrice')} num />
            <th className="num">{t('unitCount')}</th>
            <SortTh col="total" label={t('total')} num />
            <th>{t('fundFrom')}</th>
          </tr></thead>
          <tbody>
            {/* Priced first, then the ones still waiting for a number — they
                have to be ON the table for a price to be typed into them, and
                putting them last keeps the ready-to-plan rows at the top. */}
            {[...priced, ...unpriced].map((r) => (
              <tr key={r.id} style={picked.has(r.id) ? { background: 'rgba(255,145,0,.07)' } : undefined}>
                <td><input type="checkbox" checked={picked.has(r.id)} onChange={() => toggle(r.id)} style={{ width: 'auto' }} /></td>
                <td>{r.name}</td>
                <td><TeamScopeBadge scope={r.team_scope} /></td>
                <td>{lk.categoryName[r.category_id] || '—'}</td>
                <td>{lk.levelName[r.priority_level_id] || '—'}</td>
                <td className="num mono">
                  {lineTotal(r) > 0 ? money(r.est_price) : (
                    // No price on the item: offer one for the scenario only.
                    <input type="number" step="0.01" placeholder={t('guess')}
                      value={guessPrice[r.id] ?? ''}
                      onChange={(e) => setGuess(r.id, e.target.value)}
                      style={{ width: '5.5rem' }} />
                  )}
                </td>
                <td className="num">{qtyOf(r)}</td>
                <td className="num mono">{money(cost(r))}</td>
                <td>
                  {/* Only meaningful once the row is actually in the plan. */}
                  <select value={accountFor(r.id)} disabled={!picked.has(r.id)}
                    onChange={(e) => setFundBy({ ...fundBy, [r.id]: e.target.value })}
                    style={{ minWidth: '8rem', opacity: picked.has(r.id) ? 1 : .45 }}>
                    {lk.accountsActive.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!priced.length && <div className="empty">{t('noPricedItems')}</div>}
      </div>

      {unpriced.length > 0 && (
        <p style={{ color: 'var(--text-faint)', fontSize: 13 }}>
          {t('unpricedExcluded').replace('{n}', unpriced.length)}
        </p>
      )}
      </div>
    </div>
  )
}

function Stat({ k, v, c }) {
  return (
    <div className="stat panel">
      <div className="k">{k}</div>
      <div className="v" style={{ color: c }}>{v}</div>
    </div>
  )
}
