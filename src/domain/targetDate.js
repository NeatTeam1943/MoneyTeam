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
 * The earliest date this priority may be given, and whether it picks weeks.
 *
 * date_lead_days is how long it takes to actually get the thing, so it sets
 * the FLOOR: a priority of 3 days cannot be asked for sooner than three days
 * out. It was read as a ceiling — how far ahead you may pick — which let a
 * priority set to 60 days be asked for this week, the opposite of what the
 * number means (issue #18).
 *
 * There is no ceiling. A team may want something next season, and nothing
 * about a lead time says otherwise.
 *
 * With a weekly priority the floor moves to the start of the week the
 * earliest date falls in: asking for "the week of 20/12" when the earliest
 * possible day is the 26th is still satisfiable, on that week's last day.
 */
export function dateBounds(level, today = isoDate(new Date())) {
  const weekly = level?.date_granularity === 'week'
  const lead = level?.date_lead_days
  const hasLead = lead !== null && lead !== undefined && lead !== ''
  let min = hasLead ? addDays(today, Number(lead)) : today
  if (weekly) min = weekStart(min)
  return { min, max: null, weekly }
}

/** The value to store for what the person picked. */
export const snapToGranularity = (iso, level) =>
  (level?.date_granularity === 'week' ? weekStart(iso) : iso)

/** True when a date is earlier than this priority can deliver. Used to warn
 *  and to refuse a NEW choice, never to freeze a row that was saved before
 *  the floor moved past it — the floor walks forward every day. */
export function outsideWindow(iso, level, today = isoDate(new Date())) {
  if (!iso || !level) return false
  return iso < dateBounds(level, today).min
}

/** "26/12/2026", the earliest this priority can be asked for, or null when
 *  it sets no lead time and anything from today is fine. */
export function earliestLabel(level, today = isoDate(new Date())) {
  const lead = level?.date_lead_days
  if (lead === null || lead === undefined || lead === '' || Number(lead) === 0) return null
  const { min } = dateBounds(level, today)
  return `${min.slice(8, 10)}/${min.slice(5, 7)}/${min.slice(0, 4)}`
}

/** "03/01 – 09/01": the Sunday that starts a week and the Saturday that ends
 *  it, so what is being chosen reads as a span and not a single day. */
export function weekRangeLabel(sundayIso) {
  const end = addDays(sundayIso, 6)
  const dm = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
  return `${dm(sundayIso)} – ${dm(end)}`
}

/**
 * Has the target passed?
 *
 * For a weekly priority the stored date is the week's SUNDAY, so comparing
 * it to today marks the whole of the current week as late from Monday
 * morning — an item due "the week of 20/12" turning red on the 21st with
 * five days still to run. What has to pass is the END of the week.
 */
export function isOverdue(iso, level, today = isoDate(new Date())) {
  if (!iso) return false
  const end = level?.date_granularity === 'week' ? addDays(weekStart(iso), 6) : iso
  return end < today
}
