import { useI18n } from '../lib/i18n'
import { useLookups } from '../lib/useLookups'
import { describeFilter } from '../domain/shoppingFilter'

/**
 * What a saved filter actually matches, in the team's own words.
 *
 * Until now a saved filter was a name and nothing else, so the only way to
 * learn what one did was to apply it and look. A filter whose name stopped
 * matching its contents, or one naming a category somebody has since deleted,
 * looked exactly like a working one.
 *
 * A stored value that no longer resolves is shown struck through rather than
 * left out: the shopping list drops it silently, so leaving it out here would
 * reproduce the very blindness this is meant to end.
 */
export default function FilterSummary({ payload }) {
  const { t } = useI18n()
  const lk = useLookups()
  const parts = describeFilter(payload, lk)

  if (!parts.length) {
    return <span style={{ color: 'var(--text-dim)' }}>{t('filterMatchesEverything')}</span>
  }

  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: '0.25rem 0.75rem', fontSize: 13 }}>
      {parts.map((p, pi) => (
        <span key={p.key}>
          {/* A visible separator, not just the flex gap: the gap disappears
              when the text is copied or read aloud, and "אושרדחיפות" is not
              what anyone wrote. */}
          {pi > 0 && <span style={{ color: 'var(--text-dim)' }}>· </span>}
          <span style={{ color: 'var(--text-dim)' }}>{t(p.label)}: </span>
          {/* Only the fixed choices and the sort column are translation keys.
              A multi-select's values are already the names the team gave
              them — running those through t() would turn "אושר" into a miss
              and print the key back at them. */}
          {p.values.map((v, i) => (
            <span key={`v${i}`}>
              {i > 0 && ', '}
              {p.literal
                ? `"${v}"`
                : p.sortCol
                  ? `${t(v)} ${p.dir === 'desc' ? '↓' : '↑'}`
                  : p.translateValues ? t(v) : v}
            </span>
          ))}
          {p.missing.map((v, i) => (
            <span key={`m${i}`} style={{ color: 'var(--danger)', textDecoration: 'line-through' }}
              title={t('filterRefMissing')}>
              {(p.values.length || i > 0) && ', '}{v}
            </span>
          ))}
        </span>
      ))}
    </span>
  )
}
