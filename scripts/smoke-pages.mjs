/**
 * Mount every page once, in jsdom, with empty data.
 *
 * This exists because the shopping list shipped with `value=` where
 * MultiSelect expects `selected=`. The bundle built, eslint passed, every
 * check in verify.sh passed, and the page white-screened on mount: nothing
 * we had looks at whether a component can actually render.
 *
 * Empty data is deliberate. It is the state every page passes through on
 * first paint, before any query returns, and it is where "undefined.length"
 * lives. A page that survives this is not proven correct; a page that fails
 * it is certainly broken.
 */
import { JSDOM } from 'jsdom'
import * as esbuild from 'esbuild'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const STUB = path.join(root, 'scripts/smoke-stubs.js')
const stubbed = ['lib/supabase', 'context/AuthContext', 'context/SeasonContext',
  'context/TeamScopeContext', 'lib/toast',
  'lib/useRefreshOnReturn']

const PAGES = fs.readdirSync(path.join(root, 'src/pages'))
  .filter((f) => /\.jsx$/.test(f)).map((f) => f.replace(/\.jsx$/, '')).sort()

const entry = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { LookupsProvider } from './src/context/LookupsContext'
import { I18nProvider } from './src/lib/i18n'
import { MemoryRouter } from 'react-router-dom'
import { ThemeProvider } from './src/context/ThemeContext'
${PAGES.map((p, i) => `import P${i} from './src/pages/${p}'`).join('\n')}
const PAGES = ${JSON.stringify(PAGES)}
const COMPONENTS = [${PAGES.map((_, i) => `P${i}`).join(', ')}]
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const failures = []
for (let i = 0; i < COMPONENTS.length; i++) {
  const el = document.createElement('div'); document.body.appendChild(el)
  const root = createRoot(el)
  let err = null
  const onErr = (e) => { err = e.error || e.reason || e }
  window.addEventListener('error', onErr)
  try {
    await act(async () => {
      root.render(React.createElement(MemoryRouter, null,
        React.createElement(ThemeProvider, null,
          React.createElement(I18nProvider, null,
            React.createElement(LookupsProvider, null,
              React.createElement(COMPONENTS[i]))))))
    })
  } catch (e) { err = e }
  window.removeEventListener('error', onErr)
  try { await act(async () => root.unmount()) } catch { /* teardown */ }
  el.remove()
  if (err) failures.push([PAGES[i], err.message || String(err)])
}
globalThis.__SMOKE__ = failures
`
fs.writeFileSync(path.join(root, '.smoke-entry.jsx'), entry)

const plugin = { name: 'stub', setup(b) {
  b.onResolve({ filter: /.*/ }, (args) => {
    if (!args.importer) return
    const abs = path.resolve(path.dirname(args.importer), args.path)
    if (stubbed.some((k) => abs.endsWith('/src/' + k))) return { path: STUB }
    return
  })
} }

await esbuild.build({
  entryPoints: [path.join(root, '.smoke-entry.jsx')], bundle: true, format: 'esm',
  platform: 'node', outfile: path.join(root, '.smoke-bundle.mjs'), jsx: 'automatic',
  plugins: [plugin], loader: { '.js': 'jsx', '.png': 'dataurl', '.jpg': 'dataurl', '.svg': 'dataurl' }, logLevel: 'error',
  // Only our own source is bundled; packages load from node_modules at
  // runtime, so a CJS dependency deep in the export path stays loadable.
  packages: 'external',
})

const dom = new JSDOM('<!doctype html><html><body></body></html>',
  { url: 'https://smoke.test/', pretendToBeVisual: true })
for (const k of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'SVGElement',
  'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage',
  'MutationObserver'])
  if (dom.window[k] !== undefined) globalThis[k] = dom.window[k]
globalThis.ResizeObserver ||= class { observe() {} unobserve() {} disconnect() {} }
globalThis.matchMedia ||= () => ({ matches: false, addEventListener() {}, removeEventListener() {} })

// React logs expected act/console noise; keep real failures only.
const realErr = console.error
console.error = (...a) => { if (!/not configured to support act|error occurred in the/.test(String(a[0]))) realErr(...a) }

await import(path.join(root, '.smoke-bundle.mjs'))
console.error = realErr
const failures = globalThis.__SMOKE__ || []
for (const f of [path.join(root, '.smoke-entry.jsx'), path.join(root, '.smoke-bundle.mjs')])
  fs.rmSync(f, { force: true })

if (failures.length) {
  console.log(`  ${failures.length} page(s) crash on mount:`)
  for (const [p, m] of failures) console.log(`    ${p}: ${m}`)
  process.exit(1)
}
console.log(`  ${PAGES.length} pages mounted: ${PAGES.join(', ')}`)
