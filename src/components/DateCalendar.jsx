import { useState } from 'react'
import Chevron from './Chevron'
import { useI18n } from '../lib/i18n'
import { isoDate, addDays, weekStart } from '../domain/targetDate'

/**
 * A month calendar for picking a target date.
 *
 * It replaces a dropdown of dates. A list can only exist where the choices
 * are finite, and a lead time has no last date — but more than that, a date
 * is a thing people pick off a grid, not out of a menu (issue #18).
 *
 * `weekly` makes only Sundays clickable. That was the alternative to letting
 * someone click any day and moving the choice to a Sunday afterwards, and it
 * is the better one: nothing has to be corrected after the fact, so the
 * calendar never appears to argue with the person using it. The rest of the
 * chosen week is shown shaded, so what was picked still reads as a week.
 *
 * `min` is the earliest date the priority can deliver. Everything before it
 * is disabled rather than hidden, so the reason the first half of the month
 * is unavailable stays visible.
 */
export default function DateCalendar({ value, min, weekly, onPick }) {
  const { t } = useI18n()
  const today = isoDate(new Date())
  const floor = min || today

  // Open on the month of the current choice, else the first month that has
  // anything selectable in it.
  const [cursor, setCursor] = useState(() => {
    const seed = value || floor
    return { y: Number(seed.slice(0, 4)), m: Number(seed.slice(5, 7)) - 1 }
  })

  const monthIso = (y, m, d) =>
    `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`

  const first = new Date(cursor.y, cursor.m, 1)
  const daysInMonth = new Date(cursor.y, cursor.m + 1, 0).getDate()
  const lead = first.getDay()              // Sunday = 0, and the week starts Sunday here
  const cells = [...Array(lead).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1)]

  const monthNames = [t('jan'), t('feb'), t('mar'), t('apr'), t('may'), t('jun'),
    t('jul'), t('aug'), t('sep'), t('oct'), t('nov'), t('dec')]
  const dayNames = [t('sun'), t('mon'), t('tue'), t('wed'), t('thu'), t('fri'), t('sat')]

  const step = (n) => {
    const d = new Date(cursor.y, cursor.m + n, 1)
    setCursor({ y: d.getFullYear(), m: d.getMonth() })
  }

  // Going back past the floor's month would show nothing but disabled days.
  const floorMonth = { y: Number(floor.slice(0, 4)), m: Number(floor.slice(5, 7)) - 1 }
  const canGoBack = cursor.y > floorMonth.y || (cursor.y === floorMonth.y && cursor.m > floorMonth.m)

  const selectedWeek = weekly && value ? weekStart(value) : null
  const inSelectedWeek = (iso) =>
    !!selectedWeek && iso >= selectedWeek && iso <= addDays(selectedWeek, 6)

  return (
    <div className="cal">
      <div className="cal-head">
        <button type="button" className="cal-nav" onClick={() => step(-1)}
          disabled={!canGoBack} aria-label={t('prevMonth')}><Chevron dir="right" /></button>
        <span className="cal-title">{monthNames[cursor.m]} {cursor.y}</span>
        <button type="button" className="cal-nav" onClick={() => step(1)}
          aria-label={t('nextMonth')}><Chevron dir="left" /></button>
      </div>

      <div className="cal-grid cal-dow">
        {dayNames.map((d, i) => (
          <span key={i} className={i === 0 && weekly ? 'cal-dow-on' : undefined}>{d}</span>
        ))}
      </div>

      <div className="cal-grid">
        {cells.map((d, i) => {
          if (d === null) return <span key={`b${i}`} />
          const iso = monthIso(cursor.y, cursor.m, d)
          const dow = new Date(cursor.y, cursor.m, d).getDay()
          const tooSoon = iso < floor
          // In weekly mode a week is picked by its Sunday, so only Sundays
          // take a click. Nothing is snapped afterwards because nothing can
          // be picked that would need snapping.
          const disabled = tooSoon || (weekly && dow !== 0)
          const chosen = weekly ? iso === selectedWeek : iso === value
          const cls = [
            'cal-day',
            disabled ? 'is-off' : '',
            chosen ? 'is-on' : '',
            !chosen && inSelectedWeek(iso) ? 'is-wk' : '',
            iso === today ? 'is-today' : '',
          ].filter(Boolean).join(' ')
          return (
            <button key={iso} type="button" className={cls} disabled={disabled}
              aria-pressed={chosen} aria-label={iso}
              onClick={() => onPick(iso)}>{d}</button>
          )
        })}
      </div>

      {value && (
        <button type="button" className="cal-clear" onClick={() => onPick('')}>
          {t('clearDate')}
        </button>
      )}
    </div>
  )
}
