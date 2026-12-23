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

export const addDays = (iso, n) => {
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

/**
 * The weeks a weekly priority may be given, each as its Sunday.
 *
 * A weekly priority used to be offered as an ordinary date input: a day
 * calendar, on which someone picked a Wednesday and watched it jump to the
 * Sunday afterwards. The control said "pick a day" and the system meant
 * "pick a week", and the snap looked like the field correcting them.
 *
 * `<input type="week">` is not the answer either — its weeks are ISO, which
 * start on MONDAY, so week 3 would run Mon–Sun while everything else here
 * runs Sun–Sat. The two would disagree by a day at both ends.
 *
 * Returns [] for a daily priority, so the caller renders a date input.
 */
export function weekOptions(level, today = isoDate(new Date()), cap = 52) {
  const { min, max, weekly } = dateBounds(level, today)
  if (!weekly) return []
  const out = []
  let cur = weekStart(min)
  // No window means no limit, which still cannot mean an endless list.
  const last = max ? weekStart(max) : addDays(weekStart(min), 7 * (cap - 1))
  while (cur <= last && out.length < cap) {
    out.push(cur)
    cur = addDays(cur, 7)
  }
  return out
}

/** "03/01 – 09/01": the Sunday that starts a week and the Saturday that ends
 *  it, so what is being chosen is a span and not a single day. */
export function weekRangeLabel(sundayIso) {
  const end = addDays(sundayIso, 6)
  const dm = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
  return `${dm(sundayIso)} – ${dm(end)}`
}

/**
 * Has the target passed?
 *
 * For a weekly priority the stored date is the week's SUNDAY, so comparing it
 * to today marks the whole of the current week as late from Monday morning —
 * an item due "the week of 20/12" turned red on 21/12 with five days still to
 * run. What has to pass is the END of the week, not its start.
 */
export function isOverdue(iso, level, today = isoDate(new Date())) {
  if (!iso) return false
  const end = level?.date_granularity === 'week' ? addDays(weekStart(iso), 6) : iso
  return end < today
}

/** Beyond this many days a list stops being a control and becomes a wall of
 *  options; the calendar is better for a window that wide. */
export const DAY_LIST_CAP = 60

/**
 * The days a daily priority may be given.
 *
 * A date input with min/max is advisory, not binding: the native picker on
 * Android offers a keyboard entry that walks straight past both, which is how
 * a date three weeks outside the window got chosen and then flagged in red.
 * Offering only the allowed days removes the question.
 *
 * Returns [] when there is no window (nothing to restrict) or when the window
 * is too wide to list, and the caller falls back to a date input.
 */
export function dayOptions(level, today = isoDate(new Date())) {
  const { min, max, weekly } = dateBounds(level, today)
  if (weekly || !max) return []
  const out = []
  let cur = min
  while (cur <= max && out.length <= DAY_LIST_CAP) {
    out.push(cur)
    cur = addDays(cur, 1)
  }
  return out.length > DAY_LIST_CAP ? [] : out
}

/** "23/12/2026 – 27/12/2026", or null when the priority sets no window. */
export function rangeLabel(level, today = isoDate(new Date())) {
  const { min, max } = dateBounds(level, today)
  if (!max) return null
  const dmy = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`
  return `${dmy(min)} – ${dmy(max)}`
}
