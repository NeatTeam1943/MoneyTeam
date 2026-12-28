import { useState } from 'react'
import Modal from './Modal'
import { useI18n } from '../lib/i18n'
import { useToast } from '../lib/toast'
import { mutate } from '../lib/seasonCache'

/**
 * Why a budget is over — shown under the budget, added and edited in place.
 *
 * Renders nothing while the budget is within its amount. The text is kept in
 * the database, so it is still there if the budget goes over again.
 *
 * Not tied to the season lock: the lock freezes amounts, and explaining an
 * overspend changes none.
 */
export default function OverspendNote({ budget, canEdit, onSaved }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  if (!(budget.spent > budget.amount)) return null

  const note = budget.overspend_note
  if (!note && !canEdit) return null

  const button = (label) => (
    <button className="btn btn-ghost btn-sm" style={{ padding: '1px 6px', fontSize: 11 }}
      onClick={() => setOpen(true)}>{label}</button>
  )

  return (
    <div style={{ marginTop: 6, fontSize: 12, width: '100%' }}>
      {note ? (
        <div style={{
          display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8,
          borderInlineStart: '3px solid var(--danger)', paddingInlineStart: 8,
        }}>
          <span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minWidth: 0 }}>
            <b>{t('overspendReason')}:</b> <bdi>{note}</bdi>
          </span>
          {canEdit && button(t('edit'))}
        </div>
      ) : button(`+ ${t('addOverspendReason')}`)}
      {open && (
        <OverspendNoteForm budget={budget} onClose={() => setOpen(false)}
          onSaved={() => { setOpen(false); onSaved() }} />
      )}
    </div>
  )
}

function OverspendNoteForm({ budget, onClose, onSaved }) {
  const { t } = useI18n()
  const toast = useToast()
  const original = budget.overspend_note || ''
  const [note, setNote] = useState(original)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  async function write(value) {
    setErr(''); setBusy(true)
    // .select() so an update RLS filtered down to zero rows is reported rather
    // than announced as saved.
    const { data, error } = await mutate('budgets', (q) =>
      q.update({ overspend_note: value }).eq('id', budget.id).select('id'))
    setBusy(false)
    if (error || !data?.length) { setErr(error?.message || t('overspendReasonNotSaved')); return }
    toast.success(t(value ? 'saved' : 'deleted'))
    onSaved()
  }

  const program = budget.team_scope && budget.team_scope !== 'both'
    ? ` · ${budget.team_scope.toUpperCase()}` : ''

  return (
    <Modal
      title={t('overspendReason')} onClose={onClose} confirmClose={note !== original}
      footer={<>
        {original && (
          <button className="btn btn-ghost btn-danger" onClick={() => write(null)} disabled={busy}>{t('delete')}</button>
        )}
        <button className="btn btn-ghost" onClick={onClose}>{t('cancel')}</button>
        <button className="btn btn-primary" onClick={() => write(note.trim())} disabled={busy || !note.trim()}>
          {busy ? '…' : t('save')}
        </button>
      </>}
    >
      <div className="field">
        <label>{budget.label}{program}</label>
        <textarea rows="3" value={note} autoFocus placeholder={t('overspendReasonPlaceholder')}
          onChange={(e) => setNote(e.target.value)} />
      </div>
      {err && <div className="err">{err}</div>}
    </Modal>
  )
}
