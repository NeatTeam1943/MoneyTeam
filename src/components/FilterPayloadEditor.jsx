import { useI18n } from '../lib/i18n'
import { useLookups } from '../lib/useLookups'
import MultiSelect from '../components/MultiSelect'
import { FILTER_FIELDS, SORT_COLUMNS, optionsFor, emptyFor, describeFilter } from '../domain/shoppingFilter'

/**
 * Edit what a saved filter matches, from Settings.
 *
 * Every control is generated from FILTER_FIELDS, the same description the
 * shopping list is checked against, so a filter added to the list cannot
 * reach here as a control that does nothing — or worse, be dropped on save.
 *
 * A stored value that no longer resolves is kept and shown rather than
 * quietly discarded: if a category was deleted, the person editing should
 * decide whether to remove the reference, not have it removed for them
 * between opening the form and pressing save.
 */
export default function FilterPayloadEditor({ value, onChange }) {
  const { t } = useI18n()
  const lk = useLookups()
  const payload = value && typeof value === 'object' ? value : {}

  const set = (key, v) => onChange({ ...payload, [key]: v })
  const broken = describeFilter(payload, lk).filter((d) => d.missing.length)

  return (
    <div style={{ display: 'grid', gap: '0.75rem' }}>
      {broken.length > 0 && (
        <div className="err" style={{ fontSize: 13 }}>
          {t('filterRefMissing')}:{' '}
          {broken.map((b) => `${t(b.label)} — ${b.missing.join(', ')}`).join(' · ')}
        </div>
      )}

      {FILTER_FIELDS.map((f) => {
        const v = payload[f.key] ?? emptyFor(f.kind)

        if (f.kind === 'multi') {
          const opts = optionsFor(f.source, lk)
          const known = new Set(opts.map((o) => String(o.value)))
          // Dangling values get an option of their own so they stay visible
          // and removable instead of vanishing from the control.
          const stale = (Array.isArray(v) ? v : [])
            .filter((x) => !known.has(String(x)))
            .map((x) => ({ value: x, label: `${x} (${t('filterRefMissing')})` }))
          return (
            <label key={f.key} style={{ display: 'grid', gap: '0.25rem' }}>
              <span style={{ fontSize: 13, color: 'var(--text-dim)' }}>{t(f.label)}</span>
              <MultiSelect
                label={t(f.label)}
                options={[...opts, ...stale]}
                selected={Array.isArray(v) ? v : []}
                onChange={(next) => set(f.key, next)}
              />
            </label>
          )
        }

        if (f.kind === 'choice') {
          return (
            <label key={f.key} style={{ display: 'grid', gap: '0.25rem' }}>
              <span style={{ fontSize: 13, color: 'var(--text-dim)' }}>{t(f.label)}</span>
              <select value={v || ''} onChange={(e) => set(f.key, e.target.value)}>
                <option value="">{t('all')}</option>
                {f.choices.map((c) => <option key={c.value} value={c.value}>{t(c.label)}</option>)}
              </select>
            </label>
          )
        }

        if (f.kind === 'text') {
          return (
            <label key={f.key} style={{ display: 'grid', gap: '0.25rem' }}>
              <span style={{ fontSize: 13, color: 'var(--text-dim)' }}>{t(f.label)}</span>
              <input value={typeof v === 'string' ? v : ''}
                onChange={(e) => set(f.key, e.target.value)} />
            </label>
          )
        }

        // sort
        const sort = v && typeof v === 'object' ? v : {}
        return (
          <label key={f.key} style={{ display: 'grid', gap: '0.25rem' }}>
            <span style={{ fontSize: 13, color: 'var(--text-dim)' }}>{t(f.label)}</span>
            <span style={{ display: 'flex', gap: '0.5rem' }}>
              <select value={sort.col || ''}
                onChange={(e) => set(f.key, e.target.value ? { col: e.target.value, dir: sort.dir || 'asc' } : null)}>
                <option value="">—</option>
                {SORT_COLUMNS.map((c) => <option key={c.col} value={c.col}>{t(c.label)}</option>)}
              </select>
              <select value={sort.dir || 'asc'} disabled={!sort.col}
                onChange={(e) => set(f.key, { col: sort.col, dir: e.target.value })}>
                <option value="asc">↑</option>
                <option value="desc">↓</option>
              </select>
            </span>
          </label>
        )
      })}
    </div>
  )
}
