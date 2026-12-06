/**
 * What a saved shopping-list filter contains — defined once.
 *
 * The payload is written by the shopping list (currentFilter()) and, now,
 * also read and edited from Settings. Two screens describing the same
 * document is exactly how the status rules drifted before migration 63, so
 * the shape lives here and both sides read it. scripts/check-filter-fields.mjs
 * fails the build if the list starts writing a key this file does not know
 * about: otherwise the editor would quietly drop it on save, and a filter
 * would come back meaning something different from what was saved.
 *
 * `kind` says how a value is edited and shown:
 *   multi  — an array of ids or keys, chosen from `source`
 *   choice — one value from a fixed list
 *   text   — free text
 *   sort   — { col, dir }
 */

export const FILTER_FIELDS = [
  { key: 'statuses', kind: 'multi', source: 'statuses', label: 'status' },
  { key: 'priority', kind: 'multi', source: 'levels', label: 'priority' },
  { key: 'category', kind: 'multi', source: 'categories', label: 'category' },
  { key: 'vendor', kind: 'multi', source: 'vendors', label: 'vendor' },
  { key: 'hasPrice', kind: 'choice', label: 'price',
    choices: [{ value: 'yes', label: 'withPrice' }, { value: 'no', label: 'withoutPrice' }] },
  { key: 'q', kind: 'text', label: 'searchTerm' },
  { key: 'sort', kind: 'sort', label: 'sortBy' },
]

/**
 * The columns the list can sort by, with the translation key each one is
 * shown under. The raw column names are what the payload stores; `est_price`
 * has no key of its own, so printing the stored value would have shown the
 * team "est_price" where every other row reads in Hebrew.
 */
export const SORT_COLUMNS = [
  { col: 'name', label: 'name' },
  { col: 'category', label: 'category' },
  { col: 'priority', label: 'priority' },
  { col: 'status', label: 'status' },
  { col: 'est_price', label: 'unitPrice' },
  { col: 'total', label: 'total' },
]

/** The empty value for each kind — what "this filter does not constrain X" is. */
export const emptyFor = (kind) =>
  kind === 'multi' ? [] : kind === 'sort' ? null : ''

/**
 * Every option list a filter can draw on, as { value, label } pairs.
 *
 * Each source names the column the PAYLOAD stores, which is not always the id:
 * statuses are stored by `key` and vendors by `name`, because that is what the
 * shopping list puts in the payload. Resolving by the wrong column is how a
 * perfectly valid filter would be reported as broken.
 */
export function optionsFor(source, lk) {
  const list = (xs) => (Array.isArray(xs) ? xs : [])
  switch (source) {
    case 'statuses':
      return list(lk?.statuses).map((s) => ({ value: s.key, label: s.label || s.key }))
    case 'levels':
      return list(lk?.levels).map((l) => ({ value: l.id, label: l.name }))
    case 'categories':
      return list(lk?.categories).map((c) => ({ value: c.id, label: c.name }))
    case 'vendors':
      return list(lk?.vendorsActive ?? lk?.vendors).map((v) => ({ value: v.name, label: v.name }))
    default:
      return []
  }
}

/**
 * What this filter actually matches, in the words the team sees.
 *
 * Returns one entry per constraint the filter sets; a filter that constrains
 * nothing returns []. `missing` carries the stored values that no longer
 * resolve to anything — a category that was deleted, a status that was
 * renamed. Those are the reason this exists: the shopping list drops an
 * unknown value silently, so a filter can keep its name and its confident
 * look while matching nothing at all, and from Settings there was no way to
 * tell. Naming them is the difference between "this filter is empty" and
 * "this filter is broken".
 */
export function describeFilter(payload, lk) {
  const p = payload && typeof payload === 'object' ? payload : {}
  const out = []

  for (const f of FILTER_FIELDS) {
    const v = p[f.key]

    if (f.kind === 'multi') {
      if (!Array.isArray(v) || !v.length) continue
      const opts = optionsFor(f.source, lk)
      const byValue = new Map(opts.map((o) => [String(o.value), o.label]))
      const names = []
      const missing = []
      for (const raw of v) {
        const hit = byValue.get(String(raw))
        if (hit === undefined) missing.push(String(raw))
        else names.push(hit)
      }
      out.push({ key: f.key, label: f.label, values: names, missing })
      continue
    }

    if (f.kind === 'choice') {
      if (!v) continue
      const hit = (f.choices || []).find((c) => c.value === v)
      out.push({
        key: f.key, label: f.label,
        values: hit ? [hit.label] : [],
        missing: hit ? [] : [String(v)],
        translateValues: true,
      })
      continue
    }

    if (f.kind === 'text') {
      if (typeof v !== 'string' || !v.trim()) continue
      out.push({ key: f.key, label: f.label, values: [v.trim()], missing: [], literal: true })
      continue
    }

    if (f.kind === 'sort') {
      if (!v || typeof v !== 'object' || !v.col) continue
      const hit = SORT_COLUMNS.find((c) => c.col === v.col)
      out.push({
        key: f.key, label: f.label,
        values: hit ? [hit.label] : [],
        missing: hit ? [] : [String(v.col)],
        dir: v.dir === 'desc' ? 'desc' : 'asc', sortCol: true,
      })
    }
  }

  return out
}

/** True when the filter names something that no longer exists. */
export const filterIsBroken = (payload, lk) =>
  describeFilter(payload, lk).some((d) => d.missing.length > 0)
