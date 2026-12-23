import { useEffect, useMemo, useState } from 'react'
import Stat from '../components/Stat'
import { resolveBudget } from '../domain/budgetResolver'
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts'
import { supabase, withTimeout } from '../lib/supabase'
import { useRefreshOnReturn } from '../lib/useRefreshOnReturn'
import { useAuth } from '../context/AuthContext'
import { useSeason } from '../context/SeasonContext'
import { useI18n } from '../lib/i18n'
import { useToast } from '../lib/toast'
import { useLookups } from '../lib/useLookups'
import { money, lineTotal, qtyOf, readableOn, tint } from '../lib/format'
import { exportShopping } from '../lib/export'
import Modal from '../components/Modal'
import ShoppingForm from '../components/ShoppingForm'
import TransactionForm from '../components/TransactionForm'
import { useTeamScope } from '../context/TeamScopeContext'
import { TeamScopeBadge } from '../components/TeamScope'
import SortControls from '../components/SortControls'
import MultiSelect from '../components/MultiSelect'
import DetailPanel from '../components/DetailPanel'
import { filterRows, sortRows, currentNoteFor } from '../domain/shopping'
import { splitByExclusivity } from '../lib/teamScope'
import { SHOPPING_STATUS, allowedStatusesFor, defaultShoppingStatuses, statusChangeNeedsReason } from '../domain/constants'
import { isoDate, isOverdue, weekRangeLabel } from '../domain/targetDate'
import ReasonPrompt from '../components/ReasonPrompt'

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


export default function Shopping() {
  const { t } = useI18n()
  const { canAddShopping, canChangeStatus, canDeleteAnyShopping, canTransact, isMentor, isFinanceLead, session } = useAuth()
  // Anyone who can act on a selection gets tick boxes — buying is not the only
  // reason to select rows any more.
  const canSelect = canTransact || canChangeStatus
  const uid = session?.user?.id
  const { activeId, active } = useSeason()
  const toast = useToast()
  const lk = useLookups()
  // The lifecycle as the team has defined it (migration 63). Falls back to the
  // built-in answers until the table has loaded, so first paint is correct
  // rather than empty.
  const rules = lk.statusRules
  const ts = useTeamScope()
  const [rows, setRows] = useState([])
  const [budgets, setBudgets] = useState([])
  const [members, setMembers] = useState([])
  const [lines, setLines] = useState([])
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [detail, setDetail] = useState(null)
  // The pending change waiting on a reason: { field, ids, from, to, what }.
  // Nothing is written until the note is given, so Cancel leaves the rows
  // exactly as they were rather than changing them and losing the note.
  const [asking, setAsking] = useState(null)
  const [notes, setNotes] = useState([])

  /**
   * The reason that still APPLIES to a row, as opposed to its history.
   *
   * A note records what the value was changed TO. While the item is still at
   * that value the note explains the state it is in now, so it belongs on the
   * row where the person working through the list will see it. The moment the
   * item moves on, the note stops describing anything current and drops out of
   * the list — it is still on the item, under the history, which is where you
   * go to ask "why did this bounce around".
   *
   * Status and priority are tracked separately: an item can be both parked for
   * a reason AND marked WIP for a different one, and collapsing the two would
   * show the wrong sentence next to one of them.
   */
  const noteFor = (row, field) => currentNoteFor(row, notes, field)
  const [editing, setEditing] = useState(null)
  const [showForm, setShowForm] = useState(false)
  const [selected, setSelected] = useState(() => new Set())
  const [buyOpen, setBuyOpen] = useState(false)
  // Defaults to everything still in flight. A list you open to see what is
  // outstanding should not open full of items that already arrived.
  /**
   * What the list shows before anyone touches the filter: everything the team
   * has not marked as finished. Seeded from the defaults because this runs
   * before the statuses have loaded; once they arrive, a filter nobody has
   * touched is re-seeded from the real list, so a status the team added shows
   * up without them having to go and tick it.
   */
  const [fStatuses, setFStatuses] = useState(() => defaultShoppingStatuses())
  const [statusFilterTouched, setStatusFilterTouched] = useState(false)
  useEffect(() => {
    if (statusFilterTouched || !lk.statuses.length) return
    setFStatuses(defaultShoppingStatuses(rules))
  }, [lk.statuses, rules, statusFilterTouched])
  const [fPriority, setFPriority] = useState([])
  const [fCategory, setFCategory] = useState([])
  const [fScopes, setFScopes] = useState([])
  const [fHasPrice, setFHasPrice] = useState('')
  const [fVendor, setFVendor] = useState([])
  const [savedFilters, setSavedFilters] = useState([])
  const [namingFilter, setNamingFilter] = useState(false)
  const [filterName, setFilterName] = useState('')
  // Remembered per browser, not per account: it is a view preference, it has
  // no business in anyone else's session, and a round trip to decide whether
  // to draw a chart would be slower than drawing it.
  const [showCharts, setShowCharts] = useState(() => {
    try { return localStorage.getItem('mt.shopping.charts') === '1' } catch { return false }
  })
  useEffect(() => {
    try { localStorage.setItem('mt.shopping.charts', showCharts ? '1' : '0') } catch { /* private mode */ }
  }, [showCharts])

  /**
   * A status's wording and its chip colour, as the team set them.
   *
   * Falls back to the app's own translation when nothing was customised, so
   * both languages keep working and a fresh database looks exactly as it did
   * before any of this was editable.
   */
  const statusLabel = (status) => lk.statusLabel(status)
  const todayIso = isoDate(new Date())
  /**
   * The row's own background, from the status colour.
   *
   * Returns undefined when the status has no colour, so the row keeps
   * whatever the stylesheet gives it — including the striping and hover that
   * an inline background would otherwise override on every row at once.
   */
  const rowStyle = (status, done) => {
    const bg = tint(lk.statusStyle(status).color)
    if (done) return { opacity: 0.5, background: bg || 'var(--panel-2)' }
    return bg ? { background: bg } : undefined
  }

  const statusChip = (status) => {
    const c = lk.statusStyle(status).color
    // A colour set by hand needs a readable foreground, and the team picks
    // only one of the two. White on a light pick would be unreadable, so the
    // text colour is chosen from the background's own brightness.
    return c ? { background: c, borderColor: c, color: readableOn(c) } : undefined
  }

  const rankOf = useMemo(() => Object.fromEntries(lk.levels.map((l) => [l.id, l.rank])), [lk.levels])

  /**
   * Saved filters: the same handful of views the list is worked through every
   * week — what is waiting on a mentor, what FRC still needs, what has no
   * price yet — each of which meant setting three dropdowns from scratch.
   *
   * The search text IS part of one. It was left out at first, on the argument
   * that a search term is what you want right now while a filter is how you
   * look — which turned out to be wrong in use: "everything from this one
   * supplier" and "all the bolts" are exactly the views worth keeping, and
   * both live in the search box. A saved filter that quietly dropped half of
   * what was on screen was the result.
   */
  const currentFilter = () => ({
    statuses: fStatuses, priority: fPriority, category: fCategory,
    hasPrice: fHasPrice, vendor: fVendor, q, sort,
  })

  const applyFilter = (payload) => {
    const p = payload && typeof payload === 'object' ? payload : {}
    // Every field falls back to its empty value, so a filter saved before a
    // new dropdown existed clears that dropdown rather than leaving whatever
    // happened to be set — otherwise applying a filter would give different
    // results depending on what was on screen first.
    setFStatuses(Array.isArray(p.statuses) ? p.statuses : [])
    setFPriority(Array.isArray(p.priority) ? p.priority : [])
    setFCategory(Array.isArray(p.category) ? p.category : [])
    setFHasPrice(typeof p.hasPrice === 'string' ? p.hasPrice : '')
    setFVendor(Array.isArray(p.vendor) ? p.vendor : [])
    // Cleared when the saved filter has none, like every other field — a
    // filter saved before the search text was part of one must not leave a
    // stray term behind and quietly show fewer rows than it should.
    setQ(typeof p.q === 'string' ? p.q : '')
    if (p.sort && typeof p.sort === 'object') setSort(p.sort)
  }

  // A dialog rather than prompt(): the rest of the app asks for things in a
  // Modal, and prompt() on a phone is a system box some browsers suppress
  // outright — a save that silently does nothing is worse than no button.
  async function saveCurrentFilter(name) {
    const clean = (name || '').trim()
    if (!clean) return
    const { error } = await supabase.from('shopping_filters')
      .insert({ name: clean, payload: currentFilter(), created_by: session?.user?.id || null })
    if (error) { toast.error(error.message); return }
    setNamingFilter(false)
    setFilterName('')
    toast.success(t('saved'))
    load()
  }


  /**
   * The template's name and every answer stored on the item, as detail rows.
   *
   * Values can be a string, a number, or an array when the field was a
   * multi-select — the same shapes the form writes — so they are flattened
   * the same way the form composes them.
   */
  const specRows = (item) => {
    const name = lk.templates?.find((tp) => tp.id === item.template_id)?.name
    const spec = item.spec && typeof item.spec === 'object' ? item.spec : null
    const entries = spec
      ? Object.entries(spec).filter(([, v]) => !(v == null || v === '' || (Array.isArray(v) && !v.length)))
      : []
    const rows = []
    if (name) rows.push({ label: t('template'), value: name })
    for (const [label, v] of entries) {
      rows.push({ label, value: Array.isArray(v) ? v.join(', ') : String(v) })
    }
    // An item filled in before answers were stored structurally has only the
    // composed line. Better the sentence than nothing at all.
    if (!entries.length && item.description) {
      rows.push({ label: t('details'), value: item.description, style: { whiteSpace: 'pre-wrap' } })
    }
    return rows
  }


  async function load() {
    if (!activeId) { setLoading(false); return }
    if (rows.length === 0) setLoading(true)   // only spinner when nothing is showing yet
    try {
      // NAMES AND QUERIES MUST STAY IN STEP: these are read back by position,
      // and a pair swapped here is silent — both sides are arrays of objects,
      // so the wrong one simply yields undefined fields. That exact mistake
      // cost the reports page its balance for a release.
      const [items, bg, tl, mb, nt, sf] = await withTimeout(Promise.all([
        supabase.from('shopping_items').select('*').eq('season_id', activeId),
        supabase.from('budgets').select('*').eq('season_id', activeId),
        supabase.from('ledger_lines_full').select('amount,budget_id,team_scope,category_id,season_id,tx_team_scope').eq('season_id', activeId),
        // Who raised each request. Any member may read this table, and the
        // id on a shopping row IS the auth uid, so the join is a lookup.
        supabase.from('members').select('id,full_name,email'),
        // Every reason for this season's items, in one query rather than one
        // per row. The list shows the CURRENT reason inline and the item shows
        // the whole history, and both read this.
        supabase.from('shopping_change_notes').select('*')
          .order('created_at', { ascending: false }),
        // Saved filters, alphabetical — see the Settings panel for why there
        // is no hand-set order.
        supabase.from('shopping_filters').select('*').eq('is_active', true)
          .order('name'),
      ]))
      if (!items.error) setRows(items.data || [])
      if (!nt.error) setNotes(nt.data || [])
      if (!bg.error) setBudgets(bg.data || [])
      if (!tl.error) setLines(tl.data || [])
      if (!mb.error) setMembers(mb.data || [])
      if (!sf.error) setSavedFilters(sf.data || [])
    } catch (e) {
      if (e.message === 'timeout') toast.error(t('loadTimedOut'))
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    if (session?.user?.id) load()
    else setLoading(false)   // not signed in yet — don't sit on a spinner forever
  }, [activeId, uid])

  // Re-fetch on returning to the tab so a request Chrome dropped in the
  // background gets a fresh attempt — silent, since load() above won't show
  // a spinner while data is already on screen.
  useRefreshOnReturn(load, { enabled: !!(activeId && uid), deps: [activeId, uid] })

  // The FRC/FTC checklist is applied here, once — every chart, the table and
  // the export all read from `enriched`, so none of them can drift out of sync
  // with what the top bar says is being shown.
  const memberName = useMemo(
    () => Object.fromEntries(members.map((m) => [m.id, m.full_name || m.email || ''])),
    [members])

  const enriched = useMemo(() => rows.filter((r) => ts.matches(r.team_scope)).map((r) => ({
    ...r,
    categoryName: lk.categoryName[r.category_id] || '',
    priorityName: lk.levelName[r.priority_level_id] || '',
    // So free-text search can match "אושר" or "ממתין", which are on screen
    // but were not in any searchable field.
    statusLabel: lk.statusLabel(r.status),
    // Who to ask about this row. Searchable too, so "who asked for this"
    // is answered from the same box as everything else.
    ownerName: memberName[r.created_by] || '',
  })), [rows, lk.categoryName, lk.levelName, ts, t, memberName])

  // Expense lines carry their scope on the parent transaction.
  const scopedLines = useMemo(() => lines.filter((l) => ts.matches(l.tx_team_scope)), [lines, ts])

  // `then` is the tie-breaker: sorting by category alone left rows inside each
  // category in arrival order, which is where a long list stops being scannable.
  const [sort, setSort] = useState({ col: 'priority', dir: 'asc', then: 'name', thenDir: 'asc' })
  function toggleSort(col) {
    // Spread `s` first: the old version built a fresh object with only col and
    // dir, so every click on a column header silently discarded the secondary
    // sort. The dropdown looked ignored because the value was being deleted.
    setSort((s) => (s.col === col
      ? { ...s, col, dir: s.dir === 'asc' ? 'desc' : 'asc' }
      : { ...s, col, dir: 'asc' }))
  }
  const th = (col, label) => (
    <th onClick={() => toggleSort(col)} style={{ cursor: 'pointer' }}>{label}{sort.col === col ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}</th>
  )

  // Filtering, searching and sorting live in src/domain/shopping.js — pure,
  // and pinned by scripts/golden-master-shopping-sim.mjs across every column,
  // both directions and several search terms.
  const filtered = useMemo(
    () => sortRows(
      filterRows(enriched, {
        search: q,
        statuses: fStatuses,
        priority: fPriority,
        // Picking a parent category is expected to include its children; the
        // subtree is expanded here so the filter itself needs no tree.
        // Each pick brings its own subtree, then they are merged — so choosing
        // רובוט and מדים gives everything under either, not their intersection.
        categories: fCategory.length
          ? new Set(fCategory.flatMap((id) => [...lk.descendantsOf(id)]))
          : null,
        scopes: fScopes,
        hasPrice: fHasPrice,
        vendors: fVendor,
      }),
      sort,
      { rankOf, statusLabel: t }),
    [enriched, fStatuses, fPriority, fCategory, fScopes, fHasPrice, fVendor, q, rankOf, sort, t, lk])

  // "requested" = still wanted (not received / cancelled)
  // OPEN, not BUYABLE: this feeds the "still outstanding by category" chart,
  // which sits under the outstanding total — and two figures that disagree on
  // the same screen are worse than either being wrong on its own.
  const open = useMemo(() => enriched.filter((r) => rules.open.includes(r.status)), [enriched, rules])

  // Same direct/parent toggle as the Dashboard's "by category" chart —
  // 'direct' never rolls a child (e.g. אוכל) into its parent (תחרויות);
  // 'parent' sums every category into its top-level ancestor.
  const [categoryGrouping, setCategoryGrouping] = useState('direct')
  const topAncestorName = useMemo(() => {
    const byId = Object.fromEntries(lk.categories.map((c) => [c.id, c]))
    const cache = {}
    return (id) => {
      if (!id) return null
      if (cache[id]) return cache[id]
      let cur = byId[id]
      if (!cur) return lk.categoryName[id] || null
      while (cur.parent_id && byId[cur.parent_id]) cur = byId[cur.parent_id]
      cache[id] = cur.name
      return cur.name
    }
  }, [lk.categories, lk.categoryName])
  const groupKey = (categoryId, fallbackName) =>
    (categoryGrouping === 'parent' ? topAncestorName(categoryId) : fallbackName) || t('overall')

  // ALL-TIME: every item ever requested, by category (every status included)
  const byCategoryAll = useMemo(() => {
    const m = {}
    for (const r of enriched) { const k = groupKey(r.category_id, r.categoryName); m[k] = (m[k] || 0) + lineTotal(r) }
    return Object.entries(m).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value)
  }, [enriched, categoryGrouping, topAncestorName])

  // STILL OUTSTANDING: only items not yet paid for — the team's `is_buyable`
  const byCategoryOpen = useMemo(() => {
    const m = {}
    for (const r of open) { const k = groupKey(r.category_id, r.categoryName); m[k] = (m[k] || 0) + lineTotal(r) }
    return Object.entries(m).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value)
  }, [open, categoryGrouping, topAncestorName])

  const byStatus = useMemo(() => {
    const m = {}
    for (const r of enriched) { const k = lk.statusLabel(r.status); m[k] = (m[k] || 0) + lineTotal(r) }
    return Object.entries(m).map(([name, value]) => ({ name, value }))
  }, [enriched, t])

  // ACTUAL spend by category — from expense lines (real prices), not estimates
  const budgetCat = useMemo(() => Object.fromEntries(budgets.map((b) => [b.id, b.category_id])), [budgets])
  const actualByCategory = useMemo(() => {
    const m = {}
    for (const l of scopedLines) {
      // Line category first, budget category as the fallback for pre-21 rows
      // — same reason as the ledger filter: what a line was FOR is no longer
      // the same question as which pot paid for it.
      const catId = l.category_id || budgetCat[l.budget_id]
      const k = groupKey(catId, lk.categoryName[catId])
      m[k] = (m[k] || 0) + Number(l.amount)
    }
    return Object.entries(m).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value)
  }, [scopedLines, budgetCat, lk.categoryName, t, categoryGrouping, topAncestorName])

  async function del(id) {
    if (!confirm(t('confirmDelete'))) return
    const { error } = await supabase.from('shopping_items').delete().eq('id', id)
    // The row-level policy is the real guard, so a refusal has to be shown
    // rather than swallowed — before this, a blocked delete looked like a
    // successful one until the list reloaded unchanged.
    if (error) { toast.error(error.message); return }
    toast.success(t('deleted')); load()
  }

  /**
   * Raise the same request again.
   *
   * Copies what describes the ITEM — name, link, part number, supplier, price,
   * quantity, category, program, priority — and deliberately not what describes
   * the last time it was bought: no status, no transaction, no notes. It comes
   * back as a fresh pending request, which is what "we need this again" means.
   *
   * created_by is left to its default, so the duplicate belongs to whoever
   * pressed the button, not to whoever raised the original. They are the person
   * to ask about it now.
   */
  async function duplicate(r) {
    const { error } = await supabase.from('shopping_items').insert({
      season_id: activeId,
      name: r.name,
      description: r.description,
      url: r.url,
      urls: r.urls || [],
      sku: r.sku,
      vendor: r.vendor,
      est_price: r.est_price,
      quantity: r.quantity,
      category_id: r.category_id,
      team_scope: r.team_scope,
      priority_level_id: r.priority_level_id,
      // `status` is omitted on purpose rather than set to a literal: the
      // column's own default is 'pending_approval', so a duplicate follows
      // whatever that default becomes instead of pinning a value here that
      // would silently drift out of step with it.
    })
    if (error) { toast.error(error.message); return }
    toast.success(t('duplicated')); load()
  }

  /**
   * Apply a change to some rows and, when one was asked for, record why.
   *
   * The note is written AFTER the change succeeds. The other order would leave
   * a reason on the record for something that never happened, which is worse
   * than no reason: it reads as history.
   */
  async function apply({ field, ids, to, from, note }) {
    const column = field === 'priority' ? 'priority_level_id' : 'status'
    const { error } = await supabase.from('shopping_items')
      .update({ [column]: to || null }).in('id', ids)
    if (error) { toast.error(error.message); return false }
    if (note) {
      const { error: noteErr } = await supabase.from('shopping_change_notes').insert(
        ids.map((item_id) => ({ item_id, field, from_value: from ?? null, to_value: to ?? null, note })))
      // The change itself went through, so this is not a failure of the
      // action — but a reason that silently vanished is exactly the thing
      // this feature exists to prevent, so it is said out loud.
      if (noteErr) toast.error(t('reasonNotSaved') + ': ' + noteErr.message)
    }
    toast.success(t('saved'))
    return true
  }

  /** Make the change, or ask why first. `what` is the sentence shown in the box. */
  async function change({ field, ids, from, to, what, needsReason }) {
    if (!ids.length) return
    if (needsReason) { setAsking({ field, ids, from, to, what }); return }
    if (await apply({ field, ids, to, from })) load()
  }

  function changeStatus(id, status) {
    const row = enriched.find((r) => r.id === id)
    return change({
      field: 'status', ids: [id], from: row?.status, to: status,
      what: `${row?.name || ''} · ${lk.statusLabel(row?.status || '')} ← ${lk.statusLabel(status)}`,
      needsReason: statusChangeNeedsReason(row?.status, status, rules),
    })
  }

  /** Inline priority change. Which levels demand a reason is a flag on the
   *  level itself (migration 52) rather than a list of names in here — the
   *  team renames and adds levels, and a name matched in code would break the
   *  first time they did. */
  function changePriority(id, levelId) {
    const row = enriched.find((r) => r.id === id)
    const lvl = lk.levels.find((l) => l.id === levelId)
    return change({
      field: 'priority', ids: [id], from: row?.priority_level_id, to: levelId,
      what: `${row?.name || ''} · ${t('priority')} ← ${lvl?.name || '—'}`,
      needsReason: !!lvl?.requires_reason,
    })
  }

  /** Bulk priority, over every selected row. Unlike status there is no
   *  per-row restriction to respect: anyone who may triage may re-prioritise
   *  anything. */
  function bulkPriority(levelId) {
    const lvl = lk.levels.find((l) => l.id === levelId)
    const ids = selectedItems.map((r) => r.id)
    if (!ids.length) return
    if (!lvl?.requires_reason
      && !confirm(t('confirmBulkPriority').replace('{n}', ids.length).replace('{s}', lvl?.name || '—'))) return
    return change({
      field: 'priority', ids, from: null, to: levelId,
      what: `${t('priority')} ← ${lvl?.name || '—'}`,
      needsReason: !!lvl?.requires_reason,
    })
  }

  // Bulk status change. The DB trigger guard_shopping_status already refuses
  // this for anyone who is not a mentor, so the button is a convenience gate,
  // not the security boundary.
  async function bulkStatus(status) {
    // Only the rows this person may move — see bulkSettable. The count in the
    // confirmation is that number, not the selection size, so nobody confirms
    // "change 6 items" and gets 4.
    const ids = bulkSettable.map((r) => r.id)
    if (!ids.length) return
    // A reason is needed if the move is backwards for ANY of the selected
    // rows. They can be in different statuses, and asking once for the whole
    // batch is the point of a bulk action.
    const needsReason = bulkSettable.some((r) => statusChangeNeedsReason(r.status, status, rules))
    if (!needsReason && !confirm(t('confirmBulkStatus').replace('{n}', ids.length).replace('{s}', lk.statusLabel(status)))) return
    await change({
      field: 'status', ids, from: null, to: status,
      what: `${t('status')} ← ${lk.statusLabel(status)}`, needsReason,
    })
    if (!needsReason) clearSelection()
  }

  function onBought() {
    // save_expense (RPC) already linked the items and set them to "ordered"
    setBuyOpen(false)
    setSelected(new Set())
    toast.success(t('saved'))
    load()
  }

  // The same resolver the transaction form uses, with the row's PROGRAM taken
  // into account. The old version matched on category alone, so a category with
  // separate FRC and FTC pots got whichever happened to come first in the
  // array — arbitrary, and wrong half the time. It also never walked up to a
  // parent budget, so a child category with no pot of its own resolved to
  // nothing at all.
  const budgetFor = (categoryId, scope = 'both') =>
    resolveBudget(categoryId, scope, budgets, lk.parentOf).budget?.id || ''
  const toggleSel = (id) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  function buyOne(item) { setSelected(new Set([item.id])); setBuyOpen(true) }

  // Selecting rows, then filtering them out of view, used to strand them:
  // the tick box was gone but the id stayed in the set, so the count kept
  // climbing with no way to clear it. Selection is now pruned to whatever is
  // actually on screen, and "clear" is always reachable.
  const selectAllFiltered = () => setSelected(new Set(filtered.map((r) => r.id)))
  const clearSelection = () => setSelected(new Set())

  const budgetOptions = useMemo(() => budgets.map((b) => ({
    id: b.id,
    category_id: b.category_id,
    team_scope: b.team_scope || 'both',
    // The program is part of the budget's identity now — two categories with
    // the same name can be different pots, so the label has to say which.
    label: (b.category_id ? (lk.categoryTree.find((c) => c.id === b.category_id)?.path || lk.categoryName[b.category_id] || '—') : t('overall'))
      + ((b.team_scope && b.team_scope !== 'both') ? ` · ${b.team_scope.toUpperCase()}` : ''),
  })), [budgets, lk.categoryTree, lk.categoryName, t])

  const selectedItems = useMemo(() => filtered.filter((r) => selected.has(r.id)), [filtered, selected])
  const buyableItems = useMemo(
    () => selectedItems.filter((r) => rules.buyable.includes(r.status)),
    [selectedItems])

  // Which of the selected rows this person may actually move, and the statuses
  // they may all be moved to. Both matter: a single UPDATE covering a row the
  // trigger refuses aborts the WHOLE statement, so a mentor-approved row in the
  // selection would otherwise make a finance lead's bulk change fail entirely
  // rather than skip that row.
  const bulkSettable = useMemo(
    () => selectedItems.filter((r) => allowedStatusesFor({ isMentor, isFinanceLead }, r.status, rules).length),
    [selectedItems, isMentor, isFinanceLead])
  const bulkTargets = useMemo(() => {
    if (!bulkSettable.length) return []
    return bulkSettable
      .map((r) => allowedStatusesFor({ isMentor, isFinanceLead }, r.status, rules))
      .reduce((acc, list) => acc.filter((s) => list.includes(s)))
  }, [bulkSettable, isMentor, isFinanceLead])
  const allFilteredSelected = filtered.length > 0 && filtered.every((r) => selected.has(r.id))
  const buyPrefill = useMemo(() => {
    if (!buyableItems.length) return null
    const vendors = [...new Set(buyableItems.map((i) => i.vendor).filter(Boolean))]
    // If every item being bought carries the same marker, the purchase inherits
    // it; a mixed basket is a shared purchase.
    const scopes = [...new Set(buyableItems.map((i) => i.team_scope || 'both'))]
    return {
      type: 'expense',
      vendor: vendors.length === 1 ? vendors[0] : '',
      team_scope: scopes.length === 1 ? scopes[0] : 'both',
      lines: buyableItems.map((it) => ({
        budget_id: budgetFor(it.category_id, it.team_scope || 'both'),
        amount: it.est_price ? lineTotal(it) : '',
        shopping_item_id: it.id,
        description: it.name,
        // The row already says which category and which program it belongs to.
        // Leaving these blank made the buyer re-pick, per line, what the list
        // had recorded when the request was raised — and re-picking from memory
        // is how a line ends up charged to the wrong program.
        category_id: it.category_id || '',
        team_scope: it.team_scope || 'both',
      })),
    }
  }, [buyableItems, budgets])

  function doExport() {
    exportShopping(filtered, { seasonName: active?.name, scope: { all: ts.all, frc: ts.frc, ftc: ts.ftc } })
  }

  // Outstanding requests on screen: the total, the split, and how many items.
  const openTotals = useMemo(() => {
    const open = enriched.filter((r) => rules.open.includes(r.status) && ts.matches(r.team_scope))
    return {
      total: open.reduce((s, r) => s + lineTotal(r), 0),
      count: open.length,
      split: splitByExclusivity(open, (r) => lineTotal(r), ts),
    }
  }, [enriched, ts])

  return (
    <div>
      {/* The list had no totals at all — you could see the rows and the charts
          but never what the outstanding requests came to. */}
      {openTotals.total > 0 && (
        <div className="stats" style={{ marginBottom: 18 }}>
          <Stat k={t('requestedOpen')} v={money(openTotals.total)} />
          {openTotals.split && (
            <>
              <Stat k={t('requestOnlyFor').replace('{p}', openTotals.split.program.toUpperCase())}
                v={money(openTotals.split.exclusive)} />
              <Stat k={t('requestShared')} v={money(openTotals.split.shared)} c="var(--text-dim)" />
            </>
          )}
          <Stat k={t('itemsOpen')} v={String(openTotals.count)} c="var(--text-dim)" />
        </div>
      )}
      {/* Shut by default. The charts are worth looking at occasionally and are
          in the way the rest of the time: on a phone they pushed the actual
          list most of a screen down, every single visit. Opening is one tap
          and the choice is remembered, so anyone who does want them keeps
          them. */}
      <div className="disclosure-row">
      <button className="disclosure" aria-expanded={showCharts}
        onClick={() => setShowCharts(!showCharts)}>
        <span className="disclosure-caret" aria-hidden="true">{showCharts ? '\u25BE' : '\u25B8'}</span>
        {t('charts')}
      </button>
      </div>

      {showCharts && (<>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
        <div className="tabs" style={{ marginBottom: 0 }}>
          <button className={'tab' + (categoryGrouping === 'direct' ? ' active' : '')} onClick={() => setCategoryGrouping('direct')}>{t('directOnly')}</button>
          <button className={'tab' + (categoryGrouping === 'parent' ? ' active' : '')} onClick={() => setCategoryGrouping('parent')}>{t('groupByParent')}</button>
        </div>
      </div>
      <div className="charts">
        <div className="panel panel-pad">
          <div className="section-title" style={{ marginTop: 0 }}>{t('requestedAllByCategory')}</div>
          <div className="chart-box-short" style={{ direction: 'ltr' }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={byCategoryAll} layout="vertical" margin={{ left: 8, right: 16 }}>
                <XAxis type="number" tick={axis} allowDecimals={false} /><YAxis type="category" dataKey="name" tick={axis} width={130} interval={0} />
                <Tooltip contentStyle={tip} formatter={(v) => money(v)} />
                <Bar dataKey="value" fill="#ff9100" radius={[0, 3, 3, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
        <div className="panel panel-pad">
          <div className="section-title" style={{ marginTop: 0 }}>{t('requestedByStatus')}</div>
          <div className="chart-box-short" style={{ direction: 'ltr' }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={byStatus} margin={{ left: 8, right: 8 }}>
                <CartesianGrid stroke="var(--line)" vertical={false} />
                <XAxis dataKey="name" tick={axis} /><YAxis tick={axis} width={60} allowDecimals={false} />
                <Tooltip contentStyle={tip} formatter={(v) => money(v)} />
                <Bar dataKey="value" fill="#1100ff" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
        <div className="panel panel-pad">
          <div className="section-title" style={{ marginTop: 0 }}>{t('actualByCategory')}</div>
          <div className="chart-box-short" style={{ direction: 'ltr' }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={actualByCategory} layout="vertical" margin={{ left: 8, right: 16 }}>
                <XAxis type="number" tick={axis} allowDecimals={false} /><YAxis type="category" dataKey="name" tick={axis} width={130} interval={0} />
                <Tooltip contentStyle={tip} formatter={(v) => money(v)} />
                <Bar dataKey="value" fill="#12a150" radius={[0, 3, 3, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
        <div className="panel panel-pad">
          <div className="section-title" style={{ marginTop: 0 }}>{t('requestedByCategory')}</div>
          <div className="chart-box-short" style={{ direction: 'ltr' }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={byCategoryOpen} layout="vertical" margin={{ left: 8, right: 16 }}>
                <XAxis type="number" tick={axis} allowDecimals={false} /><YAxis type="category" dataKey="name" tick={axis} width={130} interval={0} />
                <Tooltip contentStyle={tip} formatter={(v) => money(v)} />
                <Bar dataKey="value" fill="#e0384c" radius={[0, 3, 3, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
      </>)}

      <div className="toolbar" style={{ marginTop: 18 }}>
        {/* A dropdown like the others, not chips. Three filters that behave
            three different ways is harder to use than one that behaves one
            way, and a row of chips beside two dropdowns reads as an
            accident. The per-status COUNT survives the move — it is what
            tells you whether a status is worth ticking before you tick it. */}
        <MultiSelect
          label={t('status')}
          options={rules.selectable.map((st) => ({
            value: st,
            label: statusLabel(st),
            count: enriched.filter((r) => r.status === st).length,
          }))}
          selected={fStatuses}
          onChange={(v) => { setStatusFilterTouched(true); setFStatuses(v) }}
        />
        <MultiSelect
          label={t('priority')}
          options={lk.levels.map((l) => ({ value: l.id, label: l.name }))}
          selected={fPriority}
          onChange={setFPriority}
        />
        <MultiSelect
          label={t('category')}
          options={lk.categoryTree.map((c) => ({ value: c.id, label: c.path || c.name }))}
          selected={fCategory}
          onChange={setFCategory}
        />
        {/* Only once there is something to pick. An empty dropdown labelled
            "saved filters" is a question with no answers. */}
        {savedFilters.length > 0 && (
          <select value="" onChange={(e) => {
            const f = savedFilters.find((x) => x.id === e.target.value)
            if (f) applyFilter(f.payload)
          }}>
            <option value="">{t('savedFilters')}</option>
            {savedFilters.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        )}
        {/* Same people who curate them in Settings — see migration 60. */}
        {(isMentor || isFinanceLead) && (
          <button className="btn btn-sm"
            onClick={() => { setFilterName(''); setNamingFilter(true) }}>{t('saveFilter')}</button>
        )}
        {/* Only the maintained suppliers, as asked. A freehand name is
            reachable through the search box; listing every one ever typed
            would make this dropdown longer than the list it filters. */}
        <MultiSelect
          label={t('vendor')}
          options={lk.vendorsActive.map((v) => ({ value: v.name, label: v.name }))}
          selected={fVendor}
          onChange={setFVendor}
        />
        <select value={fHasPrice} onChange={(e) => setFHasPrice(e.target.value)}>
          <option value="">{t('price')}: {t('all')}</option>
          <option value="yes">{t('withPrice')}</option>
          <option value="no">{t('withoutPrice')}</option>
        </select>
        {/* Tie-breaker for the primary sort: category alone left rows
            inside each category in arrival order. */}
        <SortControls sort={sort} setSort={setSort} columns={[
          { col: 'name', label: t('name') },
          { col: 'category', label: t('category') },
          { col: 'priority', label: t('priority') },
          { col: 'status', label: t('status') },
          { col: 'est_price', label: t('unitPrice') },
          { col: 'total', label: t('total') },
        ]} />
        <div className="spacer" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('searchShopping')}
          style={{ flex: '1 1 14rem', minWidth: '10rem' }} />
        {q && <button className="btn btn-ghost btn-sm" onClick={() => setQ('')}>✕</button>}
        {canSelect && (
          <button className="btn btn-sm" onClick={allFilteredSelected ? clearSelection : selectAllFiltered}>
            {allFilteredSelected ? t('selectNone') : t('selectAllFiltered')}
          </button>
        )}
        {canSelect && selectedItems.length > 0 && (

          <>

            <button className="btn btn-sm" onClick={clearSelection}>{t('selectNone')} ({selectedItems.length})</button>

            {/* What the selection comes to. Ticking rows to decide what to

                buy is pointless without the number the decision turns on. */}

            <span className="mono" style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>

              {t('selectedTotal')}: {money(selectedItems.reduce((sum, r) => sum + lineTotal(r), 0))}

            </span>

          </>

        )}
        {canChangeStatus && selectedItems.length > 0 && bulkTargets.length > 0 && (
          <select value="" onChange={(e) => { if (e.target.value) bulkStatus(e.target.value) }}>
            <option value="">{t('bulkSetStatus')} ({bulkSettable.length})</option>
            {bulkTargets.map((st) => <option key={st} value={st}>{statusLabel(st)}</option>)}
          </select>
        )}
        {canChangeStatus && selectedItems.length > 0 && lk.levels.length > 0 && (
          <select value="" onChange={(e) => { if (e.target.value) bulkPriority(e.target.value) }}>
            <option value="">{t('bulkSetPriority')} ({selectedItems.length})</option>
            {lk.levelsActive.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        )}
        {canTransact && buyableItems.length > 0 && <button className="btn btn-primary" onClick={() => setBuyOpen(true)}>{t('buySelected')} ({buyableItems.length})</button>}
        <button className="btn" onClick={doExport}>{t('exportShopping')}</button>
        {canAddShopping && <button className="btn btn-primary" onClick={() => { setEditing(null); setShowForm(true) }}>+ {t('add')}</button>}
      </div>

      {loading ? (
        <div className="panel empty">{t('loading')}</div>
      ) : filtered.length ? (
        <div className="panel table-wrap">
          <table className="data">
            <thead>
              <tr>
                {canSelect && <th><input type="checkbox" style={{ width: 'auto' }}
                  checked={allFilteredSelected}
                  onChange={() => (allFilteredSelected ? clearSelection() : selectAllFiltered())}
                  title={t('selectAllFiltered')} /></th>}
                {th('priority', t('priority'))}{th('target_date', t('targetDate'))}{th('name', t('name'))}<th>{t('teamScope')}</th><th>{t('sku')}</th>{th('category', t('category'))}
                {th('vendor', t('vendor'))}{th('est_price', t('estPrice'))}{th('quantity', t('quantity'))}{th('status', t('status'))}
                <th>{t('url')}</th>{th('ownerName', t('requestedBy'))}{(canAddShopping || canTransact) && <th>{t('actions')}</th>}
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => {
                const lvl = lk.levels.find((l) => l.id === r.priority_level_id)
                /**
                 * Finished, and therefore greyed out.
                 *
                 * Which statuses count is now the team's to decide (migration
                 * 63) rather than two names written into this line. Seeded to
                 * received and cancelled, so nothing moved when it became
                 * editable.
                 */
                const st = lk.statusStyle(r.status)
                const done = st.muted
                const canBuy = canTransact && rules.buyable.includes(r.status)
                // The status colour tints the whole row, not just the chip:
                // scanning a long list, the row is what the eye follows.
                // Faint enough to read over, and layered as rgba so it works
                // on both themes. A closed status still greys and fades as
                // before; when it also has a colour, the tint shows through
                // the fade rather than replacing it.
                return (
                  <tr key={r.id} style={rowStyle(r.status, done)}>
                    {canSelect && <td><input type="checkbox" checked={selected.has(r.id)} onChange={() => toggleSel(r.id)} style={{ width: 'auto' }} title={canBuy ? '' : t('notBuyable')} /></td>}
                    <td>
                      {canChangeStatus ? (
                        // Carries the level's colour, like the badge a student
                        // sees. Making this editable had quietly taken the
                        // colour away from exactly the people who triage by
                        // it — the tint IS how you read the column at a
                        // glance, and a row of identical grey boxes is not a
                        // fair trade for being able to change it in place.
                        <select value={r.priority_level_id || ''} onChange={(e) => changePriority(r.id, e.target.value)}
                          className="priority-select"
                          style={lvl ? {
                            background: (lvl.color || '#8a8aa0') + '22',
                            borderColor: (lvl.color || '#8a8aa0') + '66',
                            color: lvl.color || 'var(--text)',
                          } : undefined}>
                          <option value="">—</option>
                          {lk.levelsActive.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                          {/* A retired priority on an existing row stays in
                              its own dropdown. Without this the select would
                              show blank for a value the row really holds, and
                              the first touch would overwrite it. */}
                          {lvl && !lk.levelsActive.some((l) => l.id === lvl.id) && (
                            <option value={lvl.id}>{lvl.name}</option>
                          )}
                        </select>
                      ) : (
                        lvl ? <span className="pill" style={{ background: (lvl.color || '#8a8aa0') + '22', color: lvl.color || '#5b6472' }}>{lvl.name}</span> : '—'
                      )}
                    </td>
                    {/* When the team wants it by (issue #11). A weekly
                        priority stores the week's Sunday, so it is labelled
                        as a week rather than shown as a bare date that looks
                        like a specific day. Past dates are marked, since a
                        target that has gone by is the thing worth seeing. */}
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {r.target_date ? (
                        <span style={isOverdue(r.target_date, lvl, todayIso) ? { color: 'var(--danger)' } : undefined}>
                          {/* A span, not a bare Sunday. "שבוע של 2026-12-20"
                              reads as one specific day; the range says what
                              is actually being promised, and matches the
                              wording of the picker in the form. */}
                          {lvl?.date_granularity === 'week'
                            ? weekRangeLabel(r.target_date)
                            : r.target_date}
                        </span>
                      ) : '—'}
                    </td>
                    <td className="desc-cell">
                      <button type="button" className="link-cell clamp-2" title={r.name}
                        onClick={() => setDetail(r)}>{r.name}</button>
                      {/* Why it is where it is. Under the name rather than in
                          a column of its own: a reason is a sentence, and a
                          sentence in a table column either wraps the row to
                          three lines or gets cut to nothing. */}
                      {['status', 'priority'].map((field) => {
                        const n = noteFor(r, field)
                        if (!n) return null
                        return (
                          <div key={field} className="row-reason" title={n.note}>
                            <span className="row-reason-tag">
                              {field === 'priority' ? t('priority') : t('status')}
                            </span>
                            {n.note}
                          </div>
                        )
                      })}
                    </td>
                    <td><TeamScopeBadge scope={r.team_scope} /></td>
                    <td className="mono" style={{ color: 'var(--text-dim)' }}>{r.sku || '—'}</td>
                    <td>{r.categoryName || '—'}</td>
                    <td>{r.vendor || '—'}</td>
                    <td className="num">{r.est_price != null ? money(r.est_price) : '—'}</td>
                    <td className="num">{r.quantity}</td>
                    <td>
                      {(() => {
                        // What this person may move THIS row to. A finance lead
                        // gets the triage statuses, and nothing at all once a
                        // mentor has approved it — the trigger refuses either
                        // way, and an option the database rejects is worse than
                        // no option.
                        const targets = allowedStatusesFor({ isMentor, isFinanceLead }, r.status, rules)
                        if (!targets.length) return <span className="badge" style={statusChip(r.status)}>{statusLabel(r.status)}</span>
                        return (
                          <select value={r.status} onChange={(e) => changeStatus(r.id, e.target.value)} style={{ width: 'auto', padding: '4px 8px', fontSize: 13 }}>
                            {/* The current value has to be listed even when it is
                                not a permitted target, or the select would show
                                a different status than the row actually has. */}
                            {[...new Set([r.status, ...targets])].map((s) => (
                              <option key={s} value={s} disabled={!targets.includes(s)}>{statusLabel(s)}</option>
                            ))}
                          </select>
                        )
                      })()}
                    </td>
                    <td>
                      {(() => {
                        const links = r.urls?.length ? r.urls : (r.url ? [r.url] : [])
                        if (!links.length) return '—'
                        return (
                          <span style={{ display: 'inline-flex', flexDirection: 'column', gap: 2 }}>
                            {links.map((u, i) => (
                              <a key={u + i} href={u} target="_blank" rel="noreferrer" style={{ whiteSpace: 'nowrap' }}>
                                {links.length > 1 ? `${t('openLink')} ${i + 1} ↗` : `${t('openLink')} ↗`}
                              </a>
                            ))}
                          </span>
                        )
                      })()}
                    </td>
                    <td style={{ color: 'var(--text-dim)', fontSize: 12, whiteSpace: 'nowrap' }}>
                      {r.ownerName || '—'}
                    </td>
                    {(canAddShopping || canTransact) && (
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {canBuy && <button className="btn btn-sm" onClick={() => buyOne(r)}>{t('buy')}</button>}
                        {canAddShopping && <button className="btn btn-ghost btn-sm" onClick={() => { setEditing(r); setShowForm(true) }}>{t('edit')}</button>}
                        {/* Re-raise something bought before. Open to anyone who may add a
                            row, since that is exactly what it does. */}
                        {canAddShopping && (
                          <button className="btn btn-ghost btn-sm" onClick={() => duplicate(r)}>
                            {t('duplicate')}
                          </button>
                        )}
                        {/* Mirrors the row-level policy instead of guessing at it: a mentor;
                            a finance lead, on any row not yet bought; or the person who raised
                            it, on the same condition. A button the database then refuses is
                            worse than no button. */}
                        {(isMentor || (canDeleteAnyShopping && !r.transaction_id)
                          || (r.created_by === uid && !r.transaction_id)) && (
                          <button className="btn btn-ghost btn-sm btn-danger" onClick={() => del(r.id)}>
                            {t('delete')}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="panel empty-cta">
          <p>{t('noItemsYet')}</p>
          {canAddShopping && <button className="btn btn-primary" onClick={() => { setEditing(null); setShowForm(true) }}>+ {t('addFirst')}</button>}
        </div>
      )}

      {buyOpen && buyPrefill && (
        <TransactionForm
          initial={buyPrefill} seasonId={activeId}
          accounts={lk.accountsActive} categories={lk.categories} sources={lk.sourcesActive} budgets={budgetOptions} vendors={lk.vendorsActive}
          onClose={() => setBuyOpen(false)} onSaved={onBought}
        />
      )}
      {asking && (
        <ReasonPrompt
          what={asking.what}
          count={asking.ids.length}
          onClose={() => setAsking(null)}
          onConfirm={async (note) => {
            const ok = await apply({ ...asking, note })
            setAsking(null)
            if (ok) { clearSelection(); load() }
          }}
        />
      )}
      {namingFilter && (
        <Modal
          title={t('saveFilter')}
          onClose={() => setNamingFilter(false)}
          confirmClose={false}
          footer={<>
            <button className="btn btn-ghost" onClick={() => setNamingFilter(false)}>{t('cancel')}</button>
            <button className="btn btn-primary" disabled={!filterName.trim()}
              onClick={() => saveCurrentFilter(filterName)}>{t('save')}</button>
          </>}
        >
          <div className="field">
            <label>{t('filterName')}</label>
            <input value={filterName} autoFocus placeholder={t('filterNameHint')}
              onChange={(e) => setFilterName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && filterName.trim()) saveCurrentFilter(filterName) }} />
          </div>
          {/* What is about to be saved, so nobody has to remember what the
              dropdowns behind the dialog were set to. */}
          <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 4 }}>
            {t('filterSavesHint')}
          </div>
        </Modal>
      )}

      {detail && (
        <DetailPanel
          title={detail.name}
          onClose={() => setDetail(null)}
          canEdit={canAddShopping}
          onEdit={() => { setEditing(detail); setDetail(null); setShowForm(true) }}
          rows={[
            { label: t('teamScope'), value: <TeamScopeBadge scope={detail.team_scope} /> },
            // The full path, not just the leaf: "מנועים" alone does not say
            // which parent it sits under when several trees have similar names.
            { label: t('category'),
              value: lk.categoryTree.find((c) => c.id === detail.category_id)?.path
                || detail.categoryName || '—' },
            { label: t('sku'), value: detail.sku, mono: true },
            { label: t('vendor'), value: detail.vendor },
            { label: t('unitPrice'), value: detail.est_price != null ? money(detail.est_price) : null, mono: true },
            { label: t('unitCount'), value: qtyOf(detail), mono: true },
            { label: t('shippingCost'),
              value: detail.shipping_cost != null ? money(detail.shipping_cost) : null, mono: true },
            { label: t('priceUsd'),
              value: detail.price_usd != null ? `$${Number(detail.price_usd).toLocaleString('en-US', { minimumFractionDigits: 2 })}` : null,
              mono: true },
            { label: t('total'), value: money(lineTotal(detail)), mono: true },
            { label: t('priority'), value: detail.priorityName },
            { label: t('status'), value: statusLabel(detail.status) },
            {
              label: t('links'),
              value: (() => {
                const ls = detail.urls?.length ? detail.urls : (detail.url ? [detail.url] : [])
                if (!ls.length) return null
                return (
                  <span style={{ display: 'inline-flex', flexDirection: 'column', gap: 3 }}>
                    {ls.map((u, i) => <a key={u + i} href={u} target="_blank" rel="noreferrer">{u}</a>)}
                  </span>
                )
              })(),
            },
            /**
             * What was filled into the ready-made form.
             *
             * These answers were only ever visible by opening the item for
             * EDITING — so the one view meant for reading an item showed
             * everything except the part someone had actually been asked to
             * write. On a request raised from a template that is most of the
             * request.
             *
             * Read back from the item's own `spec` rather than from the
             * template as it stands today: a template whose fields were
             * changed or removed afterwards must not erase what was answered
             * at the time.
             */
            ...specRows(detail),
            { label: t('notes'), value: detail.notes, style: { whiteSpace: 'pre-wrap' } },
          ]}
          footer={(() => { const history = notes.filter((n) => n.item_id === detail.id); return history.length > 0 && (
            // Why this item was sent back, cancelled or re-prioritised. It
            // lives HERE rather than in the list: the list is for working
            // through, and a column of explanations would push the rows that
            // matter off the screen. Newest first, because the last thing that
            // happened is the thing you opened this to find out.
            <div style={{ marginTop: 16, borderTop: '1px solid var(--line)', paddingTop: 12 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-dim)', marginBottom: 8 }}>
                {t('changeHistory')}
              </div>
              {history.map((n) => (
                <div key={n.id} style={{ marginBottom: 10 }}>
                  <div style={{ fontSize: 12, color: 'var(--text-faint)' }}>
                    {new Date(n.created_at).toLocaleDateString('he-IL')}
                    {' · '}{n.field === 'priority' ? t('priority') : t('status')}
                    {n.to_value ? ` ← ${n.field === 'status' ? t(n.to_value) : (lk.levelName?.[n.to_value] || '—')}` : ''}
                    {memberName[n.created_by] ? ` · ${memberName[n.created_by]}` : ''}
                  </div>
                  <div style={{ whiteSpace: 'pre-wrap' }}>{n.note}</div>
                </div>
              ))}
            </div>
          ) })()}
        />
      )}

      {showForm && (
        <ShoppingForm
          editing={editing} seasonId={activeId}
          categoryTree={lk.categoryTreeActive} vendorsActive={lk.vendorsActive} levels={lk.levelsActive} templates={lk.templatesActive}
          onClose={() => setShowForm(false)}
          onSaved={() => { setShowForm(false); toast.success(t('saved')); load() }}
        />
      )}
    </div>
  )
}