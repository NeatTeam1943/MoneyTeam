// Strings that contradict what the code now does.
//
// Twice now a feature has shipped correctly while the sentence beside it still
// described the old behaviour — the unpriced-items hint told people their items
// were excluded, on a screen that had just been given a box to include them.
// A build check cannot judge wording in general, so this pins the specific
// claims that a code change would falsify.
import fs from 'fs'
const { readdirSync } = fs

const i18n = fs.readFileSync('src/lib/i18n.jsx', 'utf8')
const src = (p) => fs.readFileSync(p, 'utf8')

const rules = [
  {
    key: 'unpricedExcluded',
    // The claim is only honest if there is NO way to price an item in place.
    falsifiedBy: () => /guessPrice\[r\.id\] \?\?/.test(src('src/pages/Simulation.jsx')),
    says: /לא נכללים|are excluded/,
    why: 'the simulation lets an estimate be typed, so unpriced items CAN be included',
  },
]

// Goals are not season-scoped. Filtering them by season made a goal disappear
// when the season picker moved while the money it reserved was still held, and
// re-creating it per season reserved the same shekel twice. Cheap to reintroduce
// by copying a nearby query, so it is asserted rather than remembered.
const goalQueries = ['src/pages/Goals.jsx', 'src/pages/Dashboard.jsx',
  'src/pages/Reports.jsx', 'src/pages/Simulation.jsx']
let seasonScoped = 0
for (const p of goalQueries) {
  const text = src(p)
  const re = /savings_goals'\)[^\n]*\.eq\('season_id'/g
  for (const m of text.matchAll(re)) {
    seasonScoped++
    console.log(`  SEASON-SCOPED GOAL QUERY in ${p}`)
    console.log('         goals span seasons; filtering by season hides live reservations')
  }
}

let bad = seasonScoped
for (const r of rules) {
  const m = [...i18n.matchAll(new RegExp(`${r.key}: '([^']*)'`, 'g'))].map((x) => x[1])
  if (!m.length) continue
  if (!r.falsifiedBy()) continue
  for (const text of m) {
    if (r.says.test(text)) {
      bad++
      console.log(`  STALE  ${r.key}: "${text}"`)
      console.log(`         ${r.why}`)
    }
  }
}

// A stat value must not carry an inline fontSize. Inline styles beat every
// stylesheet rule, so one `fontSize: 26` silently disabled all the responsive
// sizing — which is why the figures kept overflowing their cards on a phone no
// matter what the CSS said. It cost several rounds to find.
let inlineSize = 0
for (const f of readdirSync('src/pages').filter((x) => x.endsWith('.jsx'))) {
  const text = src(`src/pages/${f}`)
  for (const _m of text.matchAll(/className=[^>]{0,80}"v"[^>]{0,120}?fontSize:\s*\d+/g)) {
    inlineSize++
    console.log(`  INLINE fontSize on a stat value in src/pages/${f}`)
    console.log('         it overrides every responsive rule; size belongs in index.css')
  }
}

// A budget lock freezes the AMOUNT. It must never reach the spending path:
// "we have decided the budget" is not "no more spending" — it is the point at
// which the budget starts doing its job. Cheap to break by adding a
// `budgets_locked` check to the wrong screen, so it is asserted.
let lockLeak = 0
const spendPaths = ['src/pages/Transactions.jsx', 'src/pages/Shopping.jsx',
  'src/pages/Simulation.jsx', 'src/pages/Dashboard.jsx', 'src/pages/Reports.jsx',
  'src/components/TransactionForm.jsx']
for (const p of spendPaths) {
  let text
  try { text = src(p) } catch { continue }
  if (text.includes('budgets_locked')) {
    lockLeak++
    console.log(`  LOCK LEAKED INTO THE SPENDING PATH: ${p}`)
    console.log('         a lock freezes budget amounts, not spending or reporting')
  }
}

// An export must not carry a field the screen hides from that reader. The
// database masks payer_display to '***' for non-mentors, so this one is about
// noise rather than a leak — but the same pattern with an UNMASKED field would
// be a real leak, and this is the place to catch it.
let unguardedPayer = 0
for (const _m of src('src/lib/export.js').matchAll(/^\s*Payer:/gm)) {
  unguardedPayer++
  console.log('  UNGUARDED Payer COLUMN in src/lib/export.js')
  console.log('         gate it on meta.canSeePayer — the screen hides it from non-mentors')
}

// Pages a guest can reach must not query member-only tables unbranched. A
// guest is the `anon` role and PostgREST answers 401 — which shows up as an
// empty page, not an error, so it is invisible without opening the network
// tab. That is exactly how the guest budgets page stayed broken through
// three rounds of looking in the wrong place.
const GUEST_PAGES = ['src/pages/Dashboard.jsx', 'src/pages/Transactions.jsx',
  'src/pages/Budgets.jsx']
const MEMBER_ONLY = ['budgets', 'transaction_lines', 'ledger_lines_full',
  'shopping_items', 'savings_goals', 'active_goals']
let unbranched = 0
for (const p of GUEST_PAGES) {
  let text
  try { text = src(p) } catch { continue }
  const lines = text.split('\n')
  // Everything after an `if (isParent) return` is already unreachable for a
  // guest. Without tracking that, the check flags correct code — which is
  // worse than not checking, because a noisy check gets ignored.
  const earlyReturn = lines.findIndex((l) => /if \(isParent\)\s*return/.test(l))
  const cutoff = earlyReturn === -1 ? Infinity : earlyReturn

  for (let i = 0; i < lines.length; i++) {
    if (i > cutoff) break
    const line = lines[i]
    const m = line.match(/from\('([a-z_]+)'\)/)
    if (!m || !MEMBER_ONLY.includes(m[1])) continue
    // Branched if isParent is on the same line (a ternary), the line is the
    // else-half of one, or a guard opened just above it.
    if (/isParent/.test(line) || /^\s*:/.test(line)) continue
    if (lines.slice(Math.max(0, i - 3), i).some((l) => /if \(!isParent\)/.test(l))) continue
    unbranched++
    console.log(`  UNBRANCHED ${m[1]} QUERY in ${p}`)
    console.log('         a guest is anon and gets 401 — branch it to the _guest view')
  }
}

// A guest has no session, so a page keyed on `session.user.id` alone never
// loads for them — it renders empty with no error anywhere, which is exactly
// how the budgets page looked correct in the network tab and blank on screen.
// The two pages that always worked derive uid with a 'guest' fallback; any
// guest-reachable page must do the same.
let bareUid = 0
for (const p of GUEST_PAGES) {
  let text
  try { text = src(p) } catch { continue }
  const m = text.match(/const uid = [^\n]+/)
  if (m && !/isParent/.test(m[0])) {
    bareUid++
    console.log(`  uid WITHOUT A GUEST FALLBACK in ${p}`)
    console.log("         use: session?.user?.id || (isParent ? 'guest' : null)")
  }
}


// Shopping statuses live in ONE list. Three files had grown their own copy of
// ['pending_approval', 'approved', ...] — the form's dropdown, the page's
// filter, and the budget roll-up — so adding a status to the enum left it
// absent from two dropdowns and uncounted in the funding gap, with nothing
// failing. Adding a status is rare enough that the next person will not
// remember where the copies are, so the copies are not allowed.
//
// Only the four values NOTHING ELSE uses are matched. 'approved', 'pending',
// 'received' and 'cancelled' are also budget-raise and transaction-approval
// states, and matching those flagged six correct lines on the first run — a
// check that fires on correct code gets ignored, which is worse than no check.
// Any copy of the full list necessarily contains 'pending_approval' and
// 'ordered', so the narrow rule still catches the thing worth catching.
const STATUS_LITERALS = /'(wish|pending_approval|waiting_finance|waiting_sponsor|ordered)'/
let statusCopy = 0
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(`${dir}/${e.name}`)
    : /\.jsx?$/.test(e.name) ? [`${dir}/${e.name}`] : [])
for (const f of walk('src')) {
  if (f === 'src/domain/constants.js' || f === 'src/lib/i18n.jsx') continue
  const lines = src(f).split('\n')
  for (let i = 0; i < lines.length; i++) {
    // A status named in a comment is prose, not a second source of truth —
    // and one of them explains why the literal is absent from the code below.
    const code = lines[i].replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '')
    if (!STATUS_LITERALS.test(code)) continue
    statusCopy++
    console.log(`  HARD-CODED SHOPPING STATUS in ${f}:${i + 1}`)
    console.log('         use SHOPPING_STATUS / SELECTABLE_STATUSES / BUYABLE_STATUSES / OPEN_STATUSES')
  }
}


// A custom property that is used but never defined. CSS does not warn: the
// declaration is simply invalid at computed-value time, so the property falls
// back to its initial value — `background: var(--brand)` becomes transparent.
// That is how the calculator button shipped as a white glyph on a white page,
// and how the = key disappeared from the keypad in the light theme, with the
// build, the lint and every other check passing. A fallback — var(--x, #fff)
// — is safe and is not flagged.
const css = src('src/index.css')
//
// Definitions are read from :root ONLY, not from the whole file. A variable
// defined solely inside [data-theme="neat"] is undefined in the light theme —
// which is the same white-on-white failure, visible in one theme and not the
// other. Taking any definition anywhere let exactly that case through: it
// reported a pass with --on-orange deleted from :root and left in the dark
// block. The theme block is for OVERRIDES; the base must carry every name.
const rootBlock = css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {')))
const defined = new Set([...rootBlock.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]))
// Names the dark theme adds on top. Legitimate inside a rule that only
// applies when that theme is on — --blue-text is exactly that, and flagging
// it would be flagging correct code.
const themed = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]))
let undef = 0
const seen = new Set()
for (const f of ['src/index.css', ...walk('src')]) {
  const lines = src(f).replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).split('\n')
  for (let i = 0; i < lines.length; i++) {
    // A variable NAMED in a comment is prose — including the comment that
    // explains why a broken one was removed.
    const code = lines[i].replace(/\/\/.*$/, '')
    // Which selector is this line inside? Walk back to the nearest `{`,
    // taking two lines above it as well so a multi-line selector list is
    // read whole.
    let sel = ''
    for (let j = i; j >= 0; j--) {
      if (lines[j].includes('{')) { sel = lines.slice(Math.max(0, j - 2), j + 1).join(' '); break }
    }
    const inThemedRule = sel.includes('[data-theme=')
    const ok = inThemedRule ? themed : defined
    for (const m of code.matchAll(/var\((--[a-z0-9-]+)\s*\)/g)) {
      if (ok.has(m[1]) || seen.has(m[1] + f)) continue
      seen.add(m[1] + f)
      undef++
      console.log(`  UNDEFINED CSS VARIABLE ${m[1]} in ${f}:${i + 1}`)
      console.log('         nothing defines it — the declaration is dropped and the value falls back')
    }
  }
}


// The finance lead's rule is written twice: in guard_shopping_status()
// (migration 51), which is the boundary, and in domain/constants.js, which
// decides what the UI offers. They have to agree. If the SQL is stricter you
// ---------------------------------------------------------------------------
//  Where the migrations live.
//
//  They sat in the repo root and then moved into sql/. Both checks below read
//  them, and both read them from the root — one by name, inside a try/catch
//  that turned a missing file into an empty string, and one with a readdir
//  that simply came back empty. Neither said anything: the finance-lead
//  comparison skipped itself and the column check compared the UI against a
//  table with no columns, so both reported success while testing nothing.
//
//  So the folder is searched for, and NOT FINDING IT IS A FAILURE. A check
//  that quietly stops checking is worse than no check at all, because it
//  keeps the reassurance.
// ---------------------------------------------------------------------------
const MIGRATIONS_DIR = (() => {
  for (const dir of ['sql', 'migrations', 'db', '.']) {
    try {
      if (readdirSync(dir).some((f) => /^\d+_.*\.sql$/.test(f))) return dir
    } catch { /* not there */ }
  }
  console.log('  NO MIGRATIONS FOUND in sql/, migrations/, db/ or the repo root.')
  console.log('         Two checks below read them; without them they would pass')
  console.log('         while comparing nothing. Point MIGRATIONS_DIR at the folder.')
  process.exit(1)
})()
const migrationFiles = readdirSync(MIGRATIONS_DIR)
  .filter((f) => /^\d+_.*\.sql$/.test(f))
  .sort((a, b) => parseInt(a, 10) - parseInt(b, 10))
const migration = (name) => src(`${MIGRATIONS_DIR}/${name}`)

// get buttons the database refuses; if the JS is stricter you get a quiet hole
// where the UI is the only thing stopping someone, and this app sends PATCHes
// straight to PostgREST.
let ruleDrift = 0
/**
 * The shopping lifecycle must stay DATA on both sides.
 *
 * This check used to compare two hard-coded lists — FINANCE_LEAD_STATUSES in
 * constants.js against the literal `new.status not in (...)` in the trigger —
 * because the same rule was written twice and the copies could drift.
 *
 * Migration 63 removed the duplication: both sides now read the columns
 * `finance_lead_may_set` and `is_mentor_decided`, so there is no list to
 * compare. The invariant worth guarding changed shape with it, and the check
 * had to change rather than be deleted: what matters now is that NEITHER side
 * goes back to naming statuses. A hard-coded list would start overriding the
 * team's own settings the moment they add a status, silently, in whichever of
 * the two places was edited.
 */
const guardSql = (() => {
  // Anchored on the opening paren: guard_shopping_statuseS() is a different
  // function (the rails on the status LIST), and it contains this one's name
  // as a substring. Without the paren, migration 64 was picked up as though
  // it redefined the per-item guard, and the check reported that the rule had
  // stopped reading its columns when it had not moved at all.
  const named = migrationFiles.filter((f) => /function public\.guard_shopping_status\(/.test(src(`${MIGRATIONS_DIR}/${f}`)))
  if (!named.length) {
    ruleDrift++
    console.log(`  guard_shopping_status() NOT FOUND in ${MIGRATIONS_DIR}/`)
    console.log('         the status permission rule cannot be checked without it')
    return ''
  }
  // The last migration to define it wins, as it does when they are run in order.
  return src(`${MIGRATIONS_DIR}/${named[named.length - 1]}`)
})()

if (guardSql) {
  const fn = guardSql.slice(guardSql.indexOf('function public.guard_shopping_status('))
  const body = fn.slice(0, fn.indexOf('$$;') + 3)

  for (const col of ['finance_lead_may_set', 'is_mentor_decided']) {
    if (!body.includes(col)) {
      ruleDrift++
      console.log(`  guard_shopping_status() NO LONGER READS ${col}`)
      console.log('         the trigger decides by data; if it stopped, it is deciding by')
      console.log('         something the Settings screen cannot change.')
    }
  }
  // A list of status names inside the guard means the rule was hard-coded again.
  const literals = [...body.matchAll(/in\s*\(\s*'[a-z_]+'\s*(?:,\s*'[a-z_]+'\s*)+\)/g)]
  if (literals.length) {
    ruleDrift++
    console.log('  guard_shopping_status() NAMES STATUSES DIRECTLY')
    console.log(`         ${literals[0][0].replace(/\s+/g, ' ')}`)
    console.log('         The team can add and remove statuses, so a list here would')
    console.log('         silently ignore whatever they set. Read the flag columns.')
  }

  // And the same on the JavaScript side.
  const consts = src('src/domain/constants.js')
  for (const gone of ['FINANCE_LEAD_STATUSES', 'MENTOR_DECIDED_STATUSES', 'OPEN_STATUSES', 'BUYABLE_STATUSES']) {
    if (new RegExp(`export const ${gone}\\b`).test(consts)) {
      ruleDrift++
      console.log(`  ${gone} IS HARD-CODED AGAIN in constants.js`)
      console.log('         these come from shopping_statuses now; a frozen list here')
      console.log('         would override whatever the team sets in Settings.')
    }
  }
  if (!/export function statusRules\(/.test(consts)) {
    ruleDrift++
    console.log('  statusRules() IS MISSING from constants.js')
    console.log('         it is what turns the status table into the sets the app asks for.')
  }
}


// A handler that takes arguments, wired straight to an event prop.
//
// React calls it with the click EVENT as the first argument. So
//   async function save(note) { ... }   <button onClick={save}>
// runs with `note` set to a SyntheticEvent — which is truthy, so a
// `if (!note)` guard silently passes, and anything that stores `note` stores
// an HTMLButtonElement. That shipped once: it skipped the "why?" prompt
// entirely AND then failed with "Converting circular structure to JSON".
// Nothing caught it — not the build, not the lint, not any check here.
const EVENT_PROPS = /\bon(Click|Change|Submit|Blur|Focus|Input|KeyDown|KeyUp)=\{([A-Za-z_$][\w$]*)\}/g
let handlerArgs = 0
for (const f of walk('src')) {
  const text = src(f)
  // Comments describe the bug; they are not the bug. The fix for this very
  // check's first finding is explained in a comment containing the broken
  // form, and it flagged itself.
  const lines = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).split('\n')
  for (let i = 0; i < lines.length; i++) {
    const code = lines[i].replace(/\/\/.*$/, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    for (const m of code.matchAll(EVENT_PROPS)) {
      const name = m[2]
      // Does that name name a function that declares a parameter?
      const decl = new RegExp(
        `(?:async\\s+)?function\\s+${name}\\s*\\(\\s*([A-Za-z_$][\\w$]*)`
        + `|const\\s+${name}\\s*=\\s*(?:async\\s*)?\\(\\s*([A-Za-z_$][\\w$]*)`)
      const d = text.match(decl)
      if (!d) continue
      const firstParam = d[1] || d[2]
      // A handler whose first parameter IS the event is correct and common —
      // `async function submit(e)` wired to onSubmit does the preventDefault.
      // Flagging those made the check fire on correct code, which gets a check
      // ignored. Only a parameter that means something ELSE is the bug.
      if (/^_?(e|ev|evt|event)$/.test(firstParam)) continue
      handlerArgs++
      console.log(`  HANDLER WITH A PARAMETER PASSED DIRECTLY in ${f}:${i + 1} (${name})`)
      console.log(`         React passes the event as its first argument — use onX={() => ${name}()}`)
    }
  }
}


// A lookup OBJECT called as if it were a function.
//
// This file is full of name maps — categoryName, accountName, budgetLabel,
// levelName — built with Object.fromEntries and read with brackets. Writing
// `budgetLabel(id)` instead of `budgetLabel[id]` is a TypeError that takes
// the page down, and nothing catches it: the name is defined, so the linter
// is happy, and the build has no types to check it against.
//
// It shipped. It survived because it sat behind a `||` whose left side was
// always truthy, and fired the first time a row reached the right side.
const LOOKUP_DECL = /const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:useMemo\(\s*\(\)\s*=>\s*)?Object\.fromEntries\(/g
let calledMaps = 0
for (const f of walk('src')) {
  const text = src(f)
  const names = [...text.matchAll(LOOKUP_DECL)].map((m) => m[1])
  if (!names.length) continue
  const lines = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).split('\n')
  for (let i = 0; i < lines.length; i++) {
    const code = lines[i].replace(/\/\/.*$/, '')
    for (const n of names) {
      // `name(` — but not `name` followed by a bracket, and not its own
      // declaration line.
      if (!new RegExp(`(?<![\\w$.])${n}\\s*\\(`).test(code)) continue
      if (new RegExp(`const\\s+${n}\\s*=`).test(code)) continue
      calledMaps++
      console.log(`  LOOKUP OBJECT CALLED AS A FUNCTION in ${f}:${i + 1} (${n})`)
      console.log(`         it is built with Object.fromEntries — read it as ${n}[key]`)
    }
  }
}


// ---------------------------------------------------------------------------
//  A column the UI reads must exist in EVERY view the UI reads it from.
//
//  Four separate bugs have now come from a view whose column list went stale
//  behind a new column (migrations 13, 25, 33, 54, 56). The last one is the
//  reason this check exists and the one the other checks would never have
//  caught: transactions_view is `select t.*` and picked the new column up on
//  its next rebuild, while transactions_guest lists its columns ON PURPOSE —
//  that list is what keeps a parent from seeing payer names and receipts. A
//  list that exists to withhold things also withholds the things you meant to
//  add, in silence: the client asked for `select *`, got every column the view
//  had, and `row.amounts_private` came back undefined. `undefined && …` is
//  falsy, so the privacy mask simply never fired and nothing reported a thing.
//
//  The rule: for every column of public.transactions that the UI reads by
//  name, that column must appear in every transaction view the UI queries —
//  unless it is on WITHHELD below, which is the explicit list of things a
//  guest is not allowed to see. Forgetting to classify a new column fails the
//  build, which is the safe direction: the decision gets made deliberately
//  instead of being discovered on a phone months later.
// ---------------------------------------------------------------------------

// Deliberately absent from the guest view. Each of these is a thing a parent
// with no sign-in has no business reading — not an oversight.
const WITHHELD = new Set([
  'payer_name',      // whose payment this was
  'notes',           // free text, written for the team
  'receipt_url', 'receipt_urls',
  'approval', 'proposed_by', 'decided_by', 'decided_at', 'decision_note',
  'created_at', 'created_by', 'updated_at',
  // Only controls whether payer_name is displayed, and payer_name is itself
  // withheld above — a guest has nothing for this flag to act on, so adding
  // it to their view would widen what they can read for no benefit.
  'hide_payer',
])

// Columns of public.transactions, read out of the migrations themselves.
const allSql = migrationFiles.map((f) => src(`${MIGRATIONS_DIR}/${f}`)).join('\n')
const txColumns = new Set()
{
  const create = allSql.match(/create table (?:if not exists )?public\.transactions\s*\(([\s\S]*?)\n\);/)
  if (create) {
    for (const line of create[1].split('\n')) {
      // Any identifier is allowed as the type, so a custom enum
      // ("type transaction_type not null") counts as a column. What is
      // excluded instead is a line that OPENS or CONTINUES a constraint —
      // without that, the second line of a multi-line check ("and amount > 0")
      // parses as a column called "and".
      const m = line.match(/^\s*([a-z_][a-z0-9_]*)\s+([a-z_][a-z0-9_]*)/i)
      const STOP = /^(and|or|not|check|primary|foreign|unique|constraint|references|exclude|like|using|with|case|when|then|else|end|select|from|where|join|on)$/i
      if (m && !STOP.test(m[1]) && !STOP.test(m[2]) && !/[<>=!]/.test(line.split(/\s+/)[2] || '')) {
        txColumns.add(m[1])
      }
    }
  }
  // One `alter table` can add several columns in a single statement, so the
  // statement is taken whole and every name inside it collected — matching
  // only the first `add column` quietly missed four of them.
  for (const stmt of allSql.matchAll(/alter table (?:only )?public\.transactions\b([\s\S]*?);/gi)) {
    for (const col of stmt[1].matchAll(/add column\s+(?:if not exists\s+)?([a-z_][a-z0-9_]*)/gi)) {
      txColumns.add(col[1])
    }
  }
}

// The views the app reads transactions from, and the columns each exposes.
// A `t.*` view carries everything, so it is never the problem.
const viewColumns = new Map()
for (const m of allSql.matchAll(/create view public\.(transactions\w*|ledger_transactions)\s+(?:with \([^)]*\)\s+)?as\s+select([\s\S]*?)from public\.transactions/gi)) {
  const [, view, body] = m
  if (/\bt\.\*/.test(body)) { viewColumns.set(view, null); continue }   // everything
  const cols = new Set([...body.matchAll(/\bt\.([a-z_][a-z0-9_]*)/gi)].map((x) => x[1]))
  viewColumns.set(view, cols)   // later definitions overwrite earlier ones
}

// Which of those views the UI actually queries.
const queried = new Set()
for (const f of walk('src')) {
  for (const m of src(f).matchAll(/from\(\s*(?:[^)]*?\?\s*)?['"]([a-z_]+)['"]\s*(?::\s*['"]([a-z_]+)['"]\s*)?\)/g)) {
    for (const n of [m[1], m[2]]) if (n && viewColumns.has(n)) queried.add(n)
  }
}

// Which transaction columns the UI reads by name.
const readByUi = new Set()
for (const f of walk('src')) {
  const text = src(f)
  for (const col of txColumns) {
    if (new RegExp(`[.?]\\s*${col}\\b`).test(text)) readByUi.add(col)
  }
}

let missingCols = 0
for (const view of [...queried].sort()) {
  const cols = viewColumns.get(view)
  if (cols === null) continue                     // select t.*
  for (const col of [...readByUi].sort()) {
    if (WITHHELD.has(col) || cols.has(col)) continue
    missingCols++
    console.log(`  COLUMN MISSING FROM A VIEW THE UI READS: ${view} has no ${col}`)
    console.log(`         the UI reads row.${col}, so it comes back undefined there.`)
    console.log(`         Add t.${col} to the view, or put ${col} in WITHHELD in this`)
    console.log(`         script if a guest is deliberately not allowed to see it.`)
  }
}

// --- a status name must come from the team's table, not from t() ----------
// The statuses are editable (migration 63), so only the eight that ship with
// the app have translation keys. t(someStatus) therefore WORKS on every
// built-in status and silently prints the raw key for every status the team
// adds — the failure only shows up on data no fixture has. Issue #12.
//
// Both forms matter. The obvious one is t(row.status). The one that actually
// shipped was t(s), inside a .map() over a list of statuses, where nothing
// about the name `s` says what it holds — so the variable name cannot be
// what this looks for. Instead, any t() on a short identifier is flagged
// when the code just before it is iterating statuses.
//
// lk.statusLabel() falls back to t() for the built-ins, so there is no case
// left where calling t() on a status is the right thing to do.
const STATUS_CONTEXT = /\b(targets|bulkTargets|statusTargets|selectable|statuses|\.status)\b/
let statusViaT = 0
const flagStatusT = (f, text, index, snippet) => {
  const line = text.slice(0, index).split('\n').length
  statusViaT++
  console.log(`  STATUS NAME FROM t(): ${f}:${line}  ${snippet}`)
  console.log('         prints the raw key for any status the team added themselves.')
  console.log('         Use lk.statusLabel(...) — it falls back to t() for the built-ins.')
}

for (const f of walk('src')) {
  // The fallback to t() legitimately lives in statusLabel itself.
  if (f === 'src/context/LookupsContext.jsx') continue
  const text = src(f)

  // t(row.status) / t(status)
  for (const m of text.matchAll(/\bt\(\s*(?:[A-Za-z_$][\w$]*\.)?status\b\s*(?:\|\|[^)]*)?\)/g)) {
    flagStatusT(f, text, m.index, m[0])
  }
  // t(s) and friends, where the surrounding code is iterating statuses.
  for (const m of text.matchAll(/\bt\(\s*([A-Za-z_$][\w$]{0,2})\s*\)/g)) {
    const before = text.slice(Math.max(0, m.index - 400), m.index)
    if (STATUS_CONTEXT.test(before)) flagStatusT(f, text, m.index, m[0])
  }
}

// --- adding a column to transactions means rebuilding its view -------------
// Postgres expands `*` when a view is CREATED and freezes the column list.
// `select t.*` therefore does NOT pick up a column added later: the column
// exists, the app writes it, and every read comes back undefined with nothing
// failing to say so. The column-vs-view rule below skips `t.*` views for
// exactly the wrong reason — it assumes they always have everything.
//
// What matters is ORDER. A column added before the view was last rebuilt is
// fine, because that rebuild picked it up; only a column added after the last
// rebuild is missing. Checking "adds a column => rebuilds in the same file"
// flagged four historical migrations that migration 54 had already fixed, and
// a check that cries wolf is one nobody reads.
//
// Caught when income_source_other and hide_payer were added in migration 65
// and reached no screen at all.
let unrebuiltView = 0
{
  const ordered = [...migrationFiles].sort(
    (a, b) => (parseInt(a, 10) || 0) - (parseInt(b, 10) || 0))
  const rebuildsView = (text) =>
    /create\s+(or replace\s+)?view\s+public\.transactions_view/i.test(text)
  const addsColumn = (text) =>
    /alter table\s+public\.transactions\b[\s\S]{0,400}?add column/i.test(text)

  let lastRebuild = -1
  ordered.forEach((f, i) => { if (rebuildsView(src(`${MIGRATIONS_DIR}/${f}`))) lastRebuild = i })

  ordered.forEach((f, i) => {
    if (i <= lastRebuild) return
    if (!addsColumn(src(`${MIGRATIONS_DIR}/${f}`))) return
    unrebuiltView++
    console.log(`  COLUMN ADDED TO transactions AFTER THE LAST VIEW REBUILD: ${f}`)
    console.log('         transactions_view is `select t.*`, which Postgres froze when the')
    console.log(`         view was last created (${ordered[lastRebuild] || 'never'}) — the new column`)
    console.log('         reads as undefined in the UI. Recreate the view in this migration.')
  })
}

// ---------------------------------------------------------------------------
// Bidi-mirrored characters in rendered text
//
// The whole app is RTL. Every arrow-shaped character one naturally reaches
// for — < > \u2039 \u203a \u00ab \u00bb — carries the Unicode Bidi_Mirrored
// property, so the browser FLIPS it when it sits in RTL text. A \u203a written
// in the markup reaches the screen pointing left. This is invisible in the
// source and invisible in review, and on screen it reads as the buttons being
// in the wrong order rather than as a character problem, which sends whoever
// fixes it to the wrong place. The month arrows in DateCalendar hit exactly
// this. Arrows get drawn as SVG paths, which have no such property.
//
// Only text between JSX tags is checked: these characters are fine in
// comparisons, in arrow functions, and in JSX syntax itself.
// ---------------------------------------------------------------------------
const MIRRORED = '\u2039\u203a\u00ab\u00bb\u276c\u276d\u2770\u2771'
let mirroredGlyph = 0
for (const f of walk('src')) {
  if (f === 'src/lib/i18n.jsx') continue
  const lines = src(f).split('\n')
  for (let i = 0; i < lines.length; i++) {
    const code = lines[i].replace(/\/\/.*$/, '')
    for (const m of code.matchAll(/>([^<>{}\n]*)</g)) {
      const hit = [...m[1]].find((c) => MIRRORED.includes(c))
      if (!hit) continue
      mirroredGlyph++
      console.log(`  BIDI-MIRRORED CHARACTER ${JSON.stringify(hit)} in ${f}:${i + 1}`)
      console.log('         it renders flipped in this RTL app. Draw the arrow as an SVG path.')
    }
  }
}

bad += inlineSize + lockLeak + unguardedPayer + unbranched + bareUid + statusCopy + undef + ruleDrift + handlerArgs + calledMaps + missingCols + statusViaT + unrebuiltView + mirroredGlyph
console.log(bad ? `\n  ${bad} problem(s)` : '  no stale strings')
process.exit(bad ? 1 : 0)
