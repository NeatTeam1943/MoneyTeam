import { createContext, useContext, useEffect, useState, useCallback, useMemo, useRef } from 'react'
import { statusRules } from '../domain/constants'
import { supabase } from '../lib/supabase'
import { useAuth } from './AuthContext'
// Safe: main.jsx mounts I18nProvider outside LookupsProvider.
import { useI18n } from '../lib/i18n'

const LookupsContext = createContext(null)

const isActive = (r) => r.is_active !== false
const nameMap = (rows) => Object.fromEntries((rows || []).map((r) => [r.id, r.name]))

// Indented label for a hierarchical category: a tab-width indent per level plus
// a dash. (An earlier "└" prefix read like a Hebrew/Latin letter in RTL.)
export const catLabel = (c) => '\u00A0\u00A0\u00A0\u00A0'.repeat(c.depth) + (c.depth ? '– ' : '') + c.name

// Parent first, then its children, each with depth + full path ("robot › sensors")
function buildTree(cats) {
  const byParent = {}
  for (const c of cats) {
    const k = c.parent_id || '__root__'
    ;(byParent[k] = byParent[k] || []).push(c)
  }
  const out = []
  const walk = (parentKey, depth, prefix) => {
    for (const c of (byParent[parentKey] || []).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = prefix ? `${prefix} › ${c.name}` : c.name
      out.push({ ...c, depth, path })
      walk(c.id, depth + 1, path)
    }
  }
  walk('__root__', 0, '')
  return out
}

// id -> Set of that category and every category beneath it (for budget roll-up)
function buildDescendants(cats) {
  const kids = {}
  for (const c of cats) if (c.parent_id) (kids[c.parent_id] = kids[c.parent_id] || []).push(c.id)
  const memo = {}
  for (const c of cats) {
    const acc = new Set([c.id])
    const stack = [c.id]
    while (stack.length) {
      const cur = stack.pop()
      for (const k of kids[cur] || []) if (!acc.has(k)) { acc.add(k); stack.push(k) }
    }
    memo[c.id] = acc
  }
  return memo
}

// Reference data changes rarely, so it is fetched ONCE here and shared by every
// page. Previously each page ran its own copy of this hook — 6 queries on every
// tab switch — and rebuilt all derived objects on every render, which broke the
// downstream useMemos (new identities each time) and made the UI feel laggy.
export function LookupsProvider({ children }) {
  const { session, isParent } = useAuth()
  const { t } = useI18n()
  const [data, setData] = useState({ accounts: [], categories: [], sources: [], levels: [], vendors: [], templates: [], paymentMethods: [], statuses: [] })
  const [loading, setLoading] = useState(true)
  const loadedFor = useRef(null)

  const load = useCallback(async () => {
    // Names and queries in the same order — read back by position.
    const [a, c, s, p, v, tmpl, pm, sd] = await Promise.all([
      supabase.from('accounts').select('*').order('name'),
      supabase.from('categories').select('*').order('name'),
      supabase.from('income_sources').select('*').order('name'),
      supabase.from('priority_levels').select('*').order('rank'),
      supabase.from('vendors').select('*').order('name'),
      supabase.from('shopping_templates').select('*').order('name'),
      supabase.from('payment_methods').select('*').order('name'),
      // The shopping lifecycle itself: what each status is called, what it
      // counts as, and who may set it. Migration 63.
      supabase.from('shopping_statuses').select('*').order('rank').order('key'),
    ])
    // Keep previous values for any query that failed, so a transient error
    // never blanks the UI.
    setData((prev) => ({
      accounts:   a.error    ? prev.accounts   : (a.data || []),
      categories: c.error    ? prev.categories : (c.data || []),
      sources:    s.error    ? prev.sources    : (s.data || []),
      levels:     p.error    ? prev.levels     : (p.data || []),
      vendors:    v.error    ? prev.vendors    : (v.data || []),
      templates:  tmpl.error ? prev.templates  : (tmpl.data || []),
      paymentMethods: pm.error ? prev.paymentMethods : (pm.data || []),
      statuses: sd.error ? prev.statuses : (sd.data || []),
    }))
    setLoading(false)
  }, [])

  useEffect(() => {
    const uid = session?.user?.id || (isParent ? 'guest' : null)
    if (!uid) { setLoading(false); return }
    if (loadedFor.current === uid) return   // already loaded for this user
    loadedFor.current = uid
    setLoading(true)
    load()
  }, [session?.user?.id, isParent, load])

  const value = useMemo(() => {
    const { accounts, categories, sources, levels, vendors, templates, paymentMethods, statuses } = data
    const rules = statusRules(statuses)
    const descendants = buildDescendants(categories)
    return {
      accounts, categories, sources, levels, vendors, templates, paymentMethods, statuses, loading, reload: load,
      /**
       * How one shopping status should be drawn: its wording, its colour, and
       * whether a row in it is finished and greyed out.
       *
       * Always answers, even for a status with no row — a status the team has
       * never customised, or the moment before this table has loaded — so no
       * caller has to care whether the customisation exists. Only the look
       * comes from here; which statuses exist and who may set them stays in
       * the enum and in guard_shopping_status(), where it is enforced.
       */
      statusStyle: (status) => {
        const row = statuses.find((d) => d.key === status)
        return {
          label: row?.label || null,       // null = fall back to the app's wording
          color: row?.color || null,
          muted: !!row?.is_muted,
        }
      },
      /**
       * What to CALL a status on screen.
       *
       * The team's own wording first, then the app's translation for the
       * eight that ship with it, and only then the raw key.
       *
       * This lived as a private helper in Shopping.jsx, so every other place
       * that needed a status name reached for t(status) instead. That works
       * for the built-in eight, which have translation keys — and silently
       * prints the raw key for any status the team adds themselves, which is
       * the whole point of the statuses being editable. The name belongs
       * wherever the statuses are loaded, not in one page that happened to
       * need it first.
       */
      statusLabel: (status) => {
        const row = statuses.find((d) => d.key === status)
        return row?.label || t(status)
      },
      /**
       * The lifecycle's rules, as sets the app can ask.
       *
       * Derived from the table, falling back to the hard-coded answers while
       * it loads — see DEFAULT_STATUS_RULES for why the fallback is today's
       * correct answer rather than an empty set.
       */
      statusRules: rules,
      accountsActive: accounts.filter(isActive),
      sourcesActive: sources.filter(isActive),
      vendorsActive: vendors.filter(isActive),
      paymentMethodsActive: paymentMethods.filter(isActive),
      templatesActive: templates.filter(isActive),
      // Priorities and categories can be retired now (migration 67). The
      // UNFILTERED lists stay exactly as they were, because they are what
      // resolves a name: an item bought two seasons ago under a priority
      // since retired must still show that priority's name, not a blank.
      // Only the pickers for NEW entries use these.
      levelsActive: levels.filter(isActive),
      categoriesActive: categories.filter(isActive),
      categoryTree: buildTree(categories),
      categoryTreeActive: buildTree(categories.filter(isActive)),
      parentOf: Object.fromEntries(categories.map((c) => [c.id, c.parent_id])),
      descendantsOf: (id) => descendants[id] || new Set([id]),
      accountName: nameMap(accounts),
      categoryName: nameMap(categories),
      sourceName: nameMap(sources),
      levelName: nameMap(levels),
      catLabel,
    }
  }, [data, loading, load, t])

  return <LookupsContext.Provider value={value}>{children}</LookupsContext.Provider>
}

export const useLookupsContext = () => useContext(LookupsContext)
