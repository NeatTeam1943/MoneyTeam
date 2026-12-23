/**
 * How a shopping item's target date is chosen, per priority (issue #11).
 *
 * The rules live here rather than in the form because the list, the form and
 * the settings help all have to agree about what a priority's window means.
 * The database snaps weekly dates to Sunday on write (migration 66); these
 * are the same rules applied before the round trip, so the picker offers only
 * what will survive it.
 */

/** Local YYYY-MM-DD. toISOString() is UTC, and Israel is ahead of it, so
 *  before 02:00 local that returns YESTERDAY — which would offer a minimum
 *  date in the past for the first two hours of every day. */
export function isoDate(d) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** The Sunday that starts the week the date falls in. Matches the database's
 *  `d - extract(dow from d)` exactly; Sunday because the week starts then
 *  here, where date_trunc('week') would give Monday. */
export function weekStart(iso) {
  if (!iso) return iso
  const d = new Date(`${iso}T00:00:00`)
  if (Number.isNaN(d.getTime())) return iso
  d.setDate(d.getDate() - d.getDay())
  return isoDate(d)
}

const addDays = (iso, n) => {
  const d = new Date(`${iso}T00:00:00`)
  d.setDate(d.getDate() + n)
  return isoDate(d)
}

/**
 * The picker's bounds for a priority, and whether it picks weeks.
 *
 * `max` is null when the priority sets no window — an unset window is "no
 * limit", which is why 0 cannot be the default: 0 means "today only" and is
 * a real answer someone may want.
 *
 * With a weekly priority the bounds are widened to whole weeks: `min` drops
 * to the Sunday of this week so the current week can be chosen at all, and `max`
 * rises to the Saturday of the last week the window reaches, so the final
 * week is not half-offered.
 */
export function dateBounds(level, today = isoDate(new Date())) {
  const weekly = level?.date_granularity === 'week'
  const window = level?.date_window_days
  const hasWindow = window !== null && window !== undefined && window !== ''
  let min = today
  let max = hasWindow ? addDays(today, Number(window)) : null
  if (weekly) {
    min = weekStart(today)
    if (max) max = addDays(weekStart(max), 6)
  }
  return { min, max, weekly }
}

/** The value to store for what the person picked. */
export const snapToGranularity = (iso, level) =>
  (level?.date_granularity === 'week' ? weekStart(iso) : iso)

/** True when a date sits outside what this priority allows to be picked
 *  TODAY. Used to warn, never to block: a date saved last month can fall
 *  outside today's window through nothing but the passage of time, and the
 *  database deliberately does not enforce the window for that reason. */
export function outsideWindow(iso, level, today = isoDate(new Date())) {
  if (!iso || !level) return false
  const { min, max } = dateBounds(level, today)
  if (iso < min) return true
  return !!max && iso > max
}
