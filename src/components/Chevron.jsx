// A drawn arrow, not a typed one.
//
// Every arrow-shaped character one reaches for — < > ‹ › « » — carries the
// Unicode Bidi_Mirrored property, so the browser flips it inside RTL text.
// That makes such a character point the opposite way from how it reads in the
// source, and the two places this app used one had landed on opposite sides
// of the trap: the calendar's month arrows were written to point the right way
// and rendered backwards, while the receipt pager was written backwards and
// rendered correctly. Either way the glyph was deciding, not the author.
//
// An SVG path has no mirrored property. It points where it is drawn, in any
// direction of text, which is the only reason to prefer it here.
export default function Chevron({ dir }) {
  const d = dir === 'right' ? 'M8 4l6 6-6 6' : 'M12 4l-6 6 6 6'
  return (
    <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"
      fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  )
}
