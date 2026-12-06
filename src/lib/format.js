const ils = new Intl.NumberFormat('he-IL', { style: 'currency', currency: 'ILS', maximumFractionDigits: 2 })

// `+ 0` collapses negative zero. Without it, a value that rounds to -0 prints
// as "-0.00" — a deficit that does not exist. Belt and braces alongside
// roundMoney; this is the last point before a number reaches a person.
//
// The NO-BREAK space Intl puts between the digits and the ₪ (U+00A0) is
// replaced with an ordinary one. It is the only safe place the string can wrap:
// with the no-break space the whole thing had to stay on one line, so in a
// narrow card it overflowed and the ₪ was rendered outside the card entirely.
// Forcing CSS to break "anywhere" instead would let it split mid-number —
// "111,5 / 47.90" is worse than ugly, it is misreadable. Breaking before the
// symbol gives "111,547.90" then "₪", which nobody can misread.
export const money = (n) => ils.format((Number(n) || 0) + 0).replace(/\u00A0/g, ' ')
export const num = (n) => new Intl.NumberFormat('he-IL', { maximumFractionDigits: 2 }).format(Number(n || 0))

// A negative figure should read as negative at a glance — an account in
// overdraft or a budget blown past its limit is the thing you most need to
// see, and a minus sign alone is easy to miss in a wall of numbers.
// Compares on the rounded value, so a figure that is only negative below the
// agora is not painted as an overdraft.
export const amountColor = (n) => (((Number(n) || 0) + 0) < 0 ? 'var(--danger)' : 'var(--text)')
export const signedColor = (n) => (((Number(n) || 0) + 0) < 0 ? 'var(--danger)' : 'var(--ok)')

// `quantity || 1` looked harmless until the 2027 import brought in rows with a
// deliberate quantity of 0 ("on the list, not decided yet") — 0 is falsy, so
// every one of them was silently costed as a single unit. Only a missing
// quantity should default to 1; an explicit 0 means 0.
/**
 * Re-exported, not reimplemented.
 *
 * These two lived here as a second copy of the same arithmetic that
 * domain/money.js already had, character for character. Nothing was wrong
 * with either — until a shipping cost had to be added to "what a shopping
 * line is worth", at which point one copy would have learned about it and the
 * other would have gone on quietly returning the old number, in whichever
 * pages happened to import the loser. The money audit exists because that
 * already happened once with the balance arithmetic.
 */
export { quantityOf as qtyOf, lineTotalOf as lineTotal } from '../domain/money'

export const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('he-IL', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '')

// month key + label for grouping charts
export const monthKey = (d) => (d ? new Date(d).toISOString().slice(0, 7) : '')

export const TX_TYPES = ['income', 'expense', 'transfer', 'in_kind']

export const typePill = {
  income: 'pill pill-in',
  expense: 'pill pill-out',
  transfer: 'pill pill-transfer',
  in_kind: 'pill pill-inkind',
}

export const typeColor = {
  income: '#1100ff',
  expense: '#ff9100',
  transfer: '#8a8aa0',
  in_kind: '#b06bff',
}

// Signed effect of a transaction on the "net" figure (in-kind counted separately)
export const signedNet = (t) => {
  if (t.type === 'income') return Number(t.amount)
  if (t.type === 'expense') return -Number(t.amount)
  return 0 // transfers net to zero; in_kind excluded from cash net
}

/**
 * Black or white text, whichever can actually be read on `bg`.
 *
 * The team picks one colour for a status chip, not two, so the foreground has
 * to be derived. Perceived brightness is not the average of the channels —
 * green looks far lighter than blue at the same value — so the usual sRGB
 * luminance weights are used.
 *
 * The choice is made by MEASURING both candidates and taking the better one,
 * not by comparing the background to a brightness threshold. A threshold was
 * the first attempt and it failed on exactly the colours a team picks for a
 * status: orange, red and mid-grey all landed on the wrong side of it and got
 * white text at 2.3:1, 3.8:1 and 3.1:1 — a rule, and unreadable.
 *
 * Accepts #rgb, #rrggbb and rgb(...). Anything it cannot parse falls back to
 * the app's own text colour rather than guessing.
 */
export function readableOn(bg) {
  const s = String(bg || '').trim()
  let r, g, b
  const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].replace(/./g, (c) => c + c) : hex[1]
    r = parseInt(h.slice(0, 2), 16); g = parseInt(h.slice(2, 4), 16); b = parseInt(h.slice(4, 6), 16)
  } else {
    const m = s.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i)
    if (!m) return 'var(--text)'
    ;[, r, g, b] = m.map(Number)
  }
  if ([r, g, b].some((v) => !Number.isFinite(v))) return 'var(--text)'
  const lin = (c) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }
  const L = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
  // Contrast ratio against each candidate; the better one wins.
  const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  const DARK = 0.00548   // #111
  return ratio(L, DARK) >= ratio(L, 1) ? '#111' : '#fff'
}

/**
 * Parse a CSS colour into [r, g, b], or null if it is not one we can read.
 *
 * Shared with readableOn() so a colour that gets a readable foreground and a
 * colour that gets a row tint are never two different ideas of what the
 * string means.
 */
function rgbOf(value) {
  const s = String(value || '').trim()
  const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].replace(/./g, (c) => c + c) : hex[1]
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
  }
  const m = s.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i)
  if (!m) return null
  const rgb = [Number(m[1]), Number(m[2]), Number(m[3])]
  return rgb.every((v) => Number.isFinite(v)) ? rgb : null
}

/**
 * The same colour, faint enough to sit behind text.
 *
 * Returned as rgba so it layers over whatever the panel already is: the app
 * has a light and a dark theme, and a tint mixed against a fixed white would
 * turn into a pale smear on the dark one. Alpha this low shifts the
 * background by a few per cent, which reads as a tint and leaves the text
 * contrast essentially where the theme put it.
 */
export function tint(value, alpha = 0.14) {
  const rgb = rgbOf(value)
  if (!rgb) return null
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`
}
