import { useI18n } from '../lib/i18n'
import { money } from '../lib/format'

/**
 * Where the season started, stands, and is heading.
 *
 * The four figures belong together: an opening balance on its own says nothing,
 * and a projection without the opening beside it gives no sense of direction.
 * Read left to right it is a sentence — started here, here now, this much is
 * promised, so this is where it lands.
 *
 * In a simulation the projection also carries the planned income and spend,
 * which is the case that makes it worth building: a plan adding sponsorship
 * changes the year-end figure, and nothing else on the page showed that.
 */
/**
 * One signed step in the chain, drawn only when it is not zero.
 *
 * The sign and the digits are ONE isolated run: split apart, the bidi
 * algorithm moves the sign to the far end of the number and "+1,400.00" is
 * printed as "1,400.00+", which reads as something else entirely.
 */
function Step({ when, label, negative = false }) {
  const v = Number(when) || 0
  if (v === 0) return null
  const down = negative ? v > 0 : v < 0
  return (
    <>
      <div className="outlook-arrow" aria-hidden="true">←</div>
      <div>
        <span>{label}</span>
        <b className="mono" dir="ltr">
          {`${down ? '\u2212' : '+'}${money(Math.abs(v))}`}
        </b>
      </div>
    </>
  )
}

export default function YearOutlook({ outlook, isSimulation = false }) {
  const { t } = useI18n()
  if (!outlook) return null

  const negative = outlook.projected < 0

  return (
    <div className="panel panel-pad year-outlook">
      <div className="section-title" style={{ marginTop: 0 }}>{t('yearOutlook')}</div>

      <div className="outlook-row">
        <div>
          <span>{t('openingAtStart')}</span>
          <b className="mono">{money(outlook.opening)}</b>
        </div>
        {/* ← not →. The eye travels right-to-left here, so an arrow drawn
            rightward points back at the step already read. */}
        <div className="outlook-arrow" aria-hidden="true">←</div>
        <div>
          <span>{t('balanceToday')}</span>
          <b className="mono">{money(outlook.balanceNow)}</b>
        </div>
        {/* Every step that moves the number gets a line, and only the steps
            that are not zero. A figure inside the arithmetic but missing from
            the chain cannot be checked by eye — and the reader's first
            conclusion is that it was ignored, not that it was hidden. */}
        <Step when={outlook.expectedIncome} label={t('expectedToArrive')} />
        <Step when={outlook.plannedIncome} label={t('plannedIncome')} />
        <Step when={outlook.plannedSpend} label={t('unbudgetedSpend')} negative />
        <div className="outlook-arrow" aria-hidden="true">←</div>
        <div>
          {/* Stated as a subtraction, not folded silently into the result — the
              committed figure is the one people query, and hiding it would make
              the projection look arbitrary. */}
          <span>{t('stillCommitted')}</span>
          {/* The sign and the number in ONE isolated run. A bare '−' followed
              by a formatted amount is reordered by the bidi algorithm and lands
              AFTER the digits — "157,205.96−" — which reads as a different
              thing entirely. */}
          <b className="mono" dir="ltr">{`\u2212${money(outlook.committed)}`}</b>
        </div>
        <div className="outlook-arrow" aria-hidden="true">=</div>
        <div className="outlook-final">
          <span>{t('projectedYearEnd')}</span>
          <b className="mono" dir="ltr"
            style={{ color: negative ? 'var(--danger)' : 'var(--ok)' }}>
            {money(outlook.projected)}
          </b>
        </div>
      </div>

      {/* Behind a disclosure. The explanation matters the FIRST time someone
          sees the figure and is dead weight every time after — and it was most
          of this panel's height. */}
      <details className="outlook-why">
        <summary>{t('howIsThisCalculated')}</summary>
        <p>
          {t('yearOutlookHint')}
          {isSimulation && ` ${t('yearOutlookSimHint')}`}
        </p>
      </details>
    </div>
  )
}
