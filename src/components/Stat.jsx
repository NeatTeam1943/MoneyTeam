/**
 * One figure on a card: a label and a value.
 *
 * This existed three times over — in Dashboard, Reports and Shopping — as
 * near-identical private copies that had already drifted: two spelled the
 * class "stat panel" and one "panel stat", one defaulted the colour and the
 * others left it undefined, and only one had learned about the `small`
 * variant. None of that was visible from any single file.
 *
 * A fourth copy was about to be written for the transactions screen. One
 * component instead, so a fix to how a figure is drawn reaches every screen
 * that draws one.
 *
 * @param k      the label
 * @param v      the value, already formatted
 * @param c      optional colour for the value
 * @param small  a denser variant for a long row of cards. A class, not an
 *               inline font size: size belongs to the stylesheet, which can
 *               see the viewport. An inline size here used to override every
 *               responsive rule and overflow the cards on a phone.
 */
export default function Stat({ k, v, c, small = false }) {
  return (
    <div className="stat panel">
      <div className="k">{k}</div>
      <div className={'v' + (small ? ' v-small' : '')}
        style={{ color: c || 'var(--text)' }}>{v}</div>
    </div>
  )
}
