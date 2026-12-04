/**
 * Required props, checked where the component is USED.
 *
 * The shopping list shipped with `value=` on a MultiSelect that reads
 * `selected=`. The component now defaults that prop, so the page no longer
 * white-screens — which also means the mount test can no longer see the
 * mistake. The filter would simply sit there showing "all" and silently
 * ignore every vendor the user ticked. This check is what catches it.
 *
 * Listed per component, and deliberately small: props whose absence makes the
 * component lie rather than break.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const REQUIRED = {
  MultiSelect: ['options', 'selected', 'onChange'],
  SortControls: ['sort', 'setSort', 'columns'],
}

const walk = (d, a = []) => {
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f)
    if (fs.statSync(p).isDirectory()) walk(p, a)
    else if (/\.jsx?$/.test(f)) a.push(p)
  }
  return a
}

const problems = []
let checked = 0
for (const file of walk(path.join(root, 'src'))) {
  const text = fs.readFileSync(file, 'utf8')
  for (const [name, props] of Object.entries(REQUIRED)) {
    // Self-closing usages only; these components take no children.
    const re = new RegExp(`<${name}\\b([\\s\\S]*?)/>`, 'g')
    let m
    while ((m = re.exec(text))) {
      checked++
      const body = m[1]
      // A spread may supply anything, so don't second-guess it.
      if (/\{\s*\.\.\./.test(body)) continue
      const line = text.slice(0, m.index).split('\n').length
      for (const p of props) {
        if (!new RegExp(`\\b${p}=`).test(body)) {
          problems.push(`${path.relative(root, file)}:${line}  <${name}> is missing ${p}=`)
        }
      }
    }
  }
}

if (problems.length) {
  console.log(`  ${problems.length} problem(s):`)
  for (const p of problems) console.log(`    ${p}`)
  process.exit(1)
}
console.log(`  ${checked} component usage(s) checked`)
