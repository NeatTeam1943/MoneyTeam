/**
 * The saved-filter payload is described in two places. They must agree.
 *
 * Shopping.jsx's currentFilter() decides what goes INTO a saved filter.
 * domain/shoppingFilter.js's FILTER_FIELDS decides what Settings shows and
 * what its editor writes back. If the list grows a new filter and this file
 * is not updated, the editor does not know the key exists: it rebuilds the
 * payload without it, so opening a saved filter in Settings and pressing save
 * would silently strip a constraint the filter was created with. The filter
 * keeps its name and quietly starts matching more rows than it did.
 *
 * That failure is invisible — no error, no crash, just a filter that stopped
 * meaning what it said — which is why it is checked here rather than trusted.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8')

let problems = 0
const fail = (msg, detail) => {
  problems++
  console.log(`  ${msg}`)
  if (detail) console.log(`         ${detail}`)
}

// --- what the shopping list writes -----------------------------------------
const shopping = read('src/pages/Shopping.jsx')
const m = shopping.match(/const currentFilter = \(\) => \(\{([\s\S]*?)\}\)/)
if (!m) {
  fail('currentFilter() NOT FOUND in Shopping.jsx',
       'the saved-filter payload cannot be checked without it')
} else {
  // `statuses: fStatuses` and the shorthand `q` are both keys.
  const written = new Set(
    m[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => (s.includes(':') ? s.slice(0, s.indexOf(':')) : s).trim())
      .filter((s) => /^[a-zA-Z_$][\w$]*$/.test(s)),
  )

  // --- what the editor knows about ------------------------------------------
  const defs = read('src/domain/shoppingFilter.js')
  const known = new Set([...defs.matchAll(/\{\s*key:\s*'([^']+)'/g)].map((x) => x[1]))

  for (const k of written) {
    if (!known.has(k)) {
      fail(`SAVED FILTER KEY "${k}" IS NOT IN FILTER_FIELDS`,
           'Settings would drop it when a filter is edited and saved')
    }
  }
  for (const k of known) {
    if (!written.has(k)) {
      fail(`FILTER_FIELDS DESCRIBES "${k}", WHICH THE LIST NEVER SAVES`,
           'the editor would offer a control that does nothing')
    }
  }

  if (!problems) {
    console.log(`  filter payload agrees in both places (${written.size} keys)`)
  }
}

process.exit(problems ? 1 : 0)
