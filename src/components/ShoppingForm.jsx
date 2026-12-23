import { useState } from 'react'
import { useLookups } from '../lib/useLookups'
import { supabase } from '../lib/supabase'
import { mutate } from '../lib/seasonCache'
import { useI18n } from '../lib/i18n'
import { money } from '../lib/format'
import { lineTotalOf } from '../domain/money'
import { useAuth } from '../context/AuthContext'
import Modal from './Modal'
import { catLabel } from '../context/LookupsContext'
import { TeamScopePicker } from './TeamScope'
import { SHOPPING_STATUS, allowedStatusesFor, statusChangeNeedsReason } from '../domain/constants'
import { dateBounds, outsideWindow, weekRangeLabel, earliestLabel, snapToGranularity } from '../domain/targetDate'
import DateCalendar from './DateCalendar'
import ReasonPrompt from './ReasonPrompt'

export default function ShoppingForm({ editing, seasonId, categoryTree, vendorsActive, levels, templates = [], onClose, onSaved }) {
  const { t } = useI18n()
  const { isMentor, isFinanceLead } = useAuth()

  const knownVendor = editing?.vendor && vendorsActive.some((v) => v.name === editing.vendor)
  const [vendorMode, setVendorMode] = useState(() => (editing?.vendor && !knownVendor ? 'other' : 'list'))

  const [f, setF] = useState(() => ({
    name: editing?.name || '',
    urls: (editing?.urls?.length ? editing.urls : (editing?.url ? [editing.url] : [''])),
    sku: editing?.sku || '',
    category_id: editing?.category_id || '',
    vendor: editing?.vendor || '',
    est_price: editing?.est_price || '',
    quantity: editing?.quantity ?? 1,
    priority_level_id: editing?.priority_level_id || '',
    target_date: editing?.target_date || '',
    status: editing?.status || SHOPPING_STATUS.WAITING_FINANCE,
    notes: editing?.notes || '',
    template_id: editing?.template_id || '',
    shipping_cost: editing?.shipping_cost ?? '',
    price_usd: editing?.price_usd ?? '',
    team_scope: editing?.team_scope || 'both',
  }))
  const [spec, setSpec] = useState(() => editing?.spec || {})
  // The changes on this form that owe an explanation. Null until save is
  // pressed; an array opens the "why?" box.
  const [asking, setAsking] = useState(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })

  const template = templates.find((tp) => tp.id === f.template_id)

  // Which statuses this person may set here. On a NEW row there is no current
  // status to be locked by, so the row's status is the one being created.
  // The team's own lifecycle (migration 63), not a list compiled in here.
  const lk = useLookups()
  const rules = lk.statusRules
  const [dateCleared, setDateCleared] = useState(false)
  // The priority currently chosen decides how the target date is picked.
  const pickedLevel = levels.find((l) => l.id === f.priority_level_id) || null
  const dateLimits = dateBounds(pickedLevel)
  const earliest = earliestLabel(pickedLevel)
  const dateMode = pickedLevel?.target_date_mode || 'optional'
  const wantsDate = dateMode !== 'none'
  // Whether the date was touched in THIS edit. A row saved weeks ago can sit
  // outside today's window through nothing but time passing, and refusing to
  // save it would make the form unable to fix that item's name.
  const targetDateChanged = (f.target_date || '') !== (editing?.target_date || '')

  // A date that was already on the row and has NOT been touched here. The
  // floor walks forward every day, so a perfectly good date slips below it
  // by nothing but time passing — that is not a mistake to shout about.
  const staleNotMine = !targetDateChanged && outsideWindow(f.target_date, pickedLevel)
  const statusTargets = allowedStatusesFor({ isMentor, isFinanceLead }, editing?.status, rules)
  // Fields saved before typed fields existed have no `type` — read them as text.
  const tfields = (template?.fields || []).map((fld) => ({ ...fld, type: fld.type || 'text' }))

  // A multiselect answer is an array, everything else a scalar; both need the
  // same "did they actually answer" test and the same display form.
  const isBlank = (v) => (Array.isArray(v) ? v.length === 0 : !String(v ?? '').trim())
  const showVal = (v) => (Array.isArray(v) ? v.join(', ') : String(v ?? '').trim())
  const toggleMulti = (label, opt) => {
    const cur = Array.isArray(spec[label]) ? spec[label] : []
    setSpec({ ...spec, [label]: cur.includes(opt) ? cur.filter((x) => x !== opt) : [...cur, opt] })
  }

  /**
   * Which of the changes about to be saved should say why.
   *
   * The same rule the list uses, applied here because the form is the other
   * way to make these changes — and a rule you can walk around by opening the
   * edit dialog is not a rule. Creating an item is never asked about: there is
   * no previous state for the change to be a step back from.
   */
  function reasonsNeeded() {
    if (!editing) return []
    const out = []
    if (f.status !== editing.status && statusChangeNeedsReason(editing.status, f.status, rules)) {
      out.push({ field: 'status', from: editing.status, to: f.status })
    }
    const lvl = levels.find((l) => l.id === f.priority_level_id)
    if (f.priority_level_id !== editing.priority_level_id && lvl?.requires_reason) {
      out.push({ field: 'priority', from: editing.priority_level_id, to: f.priority_level_id })
    }
    return out
  }

  async function save(rawNote) {
    // Only a real, non-empty string counts as a reason. Belt and braces after
    // the click event got in here once: anything else is treated as "no reason
    // given", which means the prompt opens instead of a bad value being saved.
    const note = typeof rawNote === 'string' && rawNote.trim() ? rawNote.trim() : null
    if (!f.name.trim()) { setErr(t('requiredField') + ': ' + t('name')); return }
    if (!f.sku.trim()) { setErr(t('requiredField') + ': ' + t('sku')); return }
    if (!f.category_id) { setErr(t('requiredField') + ': ' + t('category')); return }
    // Required only while there is something to pick. A mentor who
    // deactivates every priority level would otherwise lock the whole list:
    // an error nobody can satisfy and no way to add an item at all. The same
    // holds for the moment before the lookups have loaded.
    if (levels.length && !f.priority_level_id) {
      setErr(t('requiredField') + ': ' + t('priority')); return
    }
    // A date chosen NOW must be one the priority allows. Only when it was
    // changed in this edit: an untouched date that has drifted outside the
    // window since it was saved must not block fixing the item's name.
    if (dateMode === 'required' && !f.target_date) {
      setErr(t('requiredField') + ': ' + t('targetDate')); return
    }
    if (targetDateChanged && outsideWindow(f.target_date, pickedLevel)) {
      setErr(`${t('targetDateTooSoon')}${earliest ? ` (${earliest})` : ''}`); return
    }
    // required template fields
    for (const fld of tfields) {
      if (fld.required && isBlank(spec[fld.label])) { setErr(t('requiredField') + ': ' + fld.label); return }
    }
    setErr(''); setBusy(true)

    // compose the template answers into the description, keep the structured spec too
    const composed = tfields
      .map((fld) => (isBlank(spec[fld.label]) ? '' : `${fld.label}: ${showVal(spec[fld.label])}`))
      .filter(Boolean).join(' | ')
    const payload = {
      season_id: seasonId,
      name: f.name.trim(),
      // The trigger strips blanks and duplicates and keeps `url` in step, so
      // the form can send the list as typed.
      urls: (f.urls || []).map((u) => u.trim()).filter(Boolean),
      sku: f.sku.trim(),
      category_id: f.category_id,
      vendor: f.vendor || null,
      est_price: f.est_price === '' ? null : Number(f.est_price),
      // An EMPTY box means "I did not say", which is 1 — the same default a new
      // row starts with. An explicit 0 is a real answer and must survive: the
      // 2027 list has five deliberate zero-quantity rows. `Number('') || 0`
      // collapsed both cases to 0.
      quantity: String(f.quantity).trim() === '' ? 1 : Math.max(0, Number(f.quantity) || 0),
      priority_level_id: f.priority_level_id || null,
      // Blank means no target date was set, which is different from any date.
      target_date: f.target_date || null,
      notes: f.notes || null,
      template_id: f.template_id || null,
      // Blank means none, not zero — the column is nullable so a row that was
      // never asked the question stays distinguishable from one answered '0'.
      shipping_cost: f.shipping_cost === '' || f.shipping_cost == null
        ? null : Number(f.shipping_cost),
      // A note about where est_price came from, never used in arithmetic —
      // see migration 62. Blank means the item was not quoted in dollars.
      price_usd: f.price_usd === '' || f.price_usd == null
        ? null : Number(f.price_usd),
      team_scope: f.team_scope || 'both',
      spec: template ? spec : null,
      description: template ? composed : (f.notes || null),
    }
    // Only send a status if this person is allowed to set the one they chose.
    // On create the column default decides, which is the single place the
    // starting status is written down.
    // Left out entirely when this person may not set the chosen status: on a
    // new row the column default decides, and on an edit the row keeps what it
    // has. payload never carries a status otherwise.
    if (statusTargets.includes(f.status)) payload.status = f.status

    // Ask before writing anything. Saving first and asking after would leave
    // the change made and the reason optional, which is the gap this closes.
    const needed = reasonsNeeded()
    if (needed.length && !note) { setBusy(false); setAsking(needed); return }

    const res = editing
      ? await mutate('shopping_items', (q) => q.update(payload).eq('id', editing.id))
      : await mutate('shopping_items', (q) => q.insert(payload))
    if (res.error) { setBusy(false); setErr(res.error.message); return }

    if (note && needed.length) {
      // One note per changed field, same text: the sentence explains the edit,
      // and filing it against both is what lets the list show it beside
      // whichever of the two the reader is looking at.
      const { error } = await supabase.from('shopping_change_notes').insert(
        needed.map((n) => ({
          item_id: editing.id, field: n.field,
          from_value: n.from ?? null, to_value: n.to ?? null, note,
        })))
      if (error) { setBusy(false); setErr(t('reasonNotSaved') + ': ' + error.message); return }
    }
    setBusy(false)
    onSaved()
  }

  return (
    <Modal
      title={editing ? t('editItem') : t('addItem')}
      onClose={onClose}
      footer={<>
        <button className="btn btn-ghost" onClick={onClose}>{t('cancel')}</button>
        {/* `onClick={save}` passed React's click event as the first argument, so
            `note` was an HTMLButtonElement: the reason prompt was skipped because
            an event object is truthy, and the save then tried to store the event
            as the reason. Called with no arguments, deliberately. */}
        <button className="btn btn-primary" onClick={() => save()} disabled={busy}>{busy ? '…' : t('save')}</button>
      </>}
    >
      {templates.length > 0 && (
        <div className="field">
          <label>{t('template')}</label>
          <select value={f.template_id} onChange={(e) => { setF({ ...f, template_id: e.target.value }); setSpec({}) }}>
            <option value="">{t('none')}</option>
            {templates.map((tp) => <option key={tp.id} value={tp.id}>{tp.name}</option>)}
          </select>
        </div>
      )}

      <div className="field">
        <label>{t('teamScope')}</label>
        <TeamScopePicker value={f.team_scope} onChange={(v) => setF({ ...f, team_scope: v })} />
      </div>

      <div className="field"><label>{t('name')} *</label><input value={f.name} onChange={set('name')} /></div>
      <div className="field">
        <label>{t('links')}</label>
        {(f.urls.length ? f.urls : ['']).map((u, i) => (
          <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
            <input value={u} placeholder="https://" style={{ flex: 1 }}
              onChange={(e) => setF({ ...f, urls: f.urls.map((x, idx) => (idx === i ? e.target.value : x)) })} />
            {f.urls.length > 1 && (
              <button type="button" className="btn btn-ghost btn-sm btn-danger"
                onClick={() => setF({ ...f, urls: f.urls.filter((_, idx) => idx !== i) })}>✕</button>
            )}
          </div>
        ))}
        <button type="button" className="btn btn-sm"
          onClick={() => setF({ ...f, urls: [...f.urls, ''] })}>+ {t('addLink')}</button>
      </div>
      <div className="grid-2">
        <div className="field"><label>{t('sku')} (מק״ט) *</label><input value={f.sku} onChange={set('sku')} /></div>
        <div className="field">
          <label>{t('category')} *</label>
          <select value={f.category_id} onChange={set('category_id')}>
            <option value="">—</option>
            {categoryTree.map((c) => <option key={c.id} value={c.id}>{catLabel(c)}</option>)}
          </select>
        </div>
      </div>

      {/* template-defined required fields */}
      {tfields.length > 0 && (
        <div className="field" style={{ border: '1px solid var(--line-strong)', borderRadius: 8, padding: 12 }}>
          <label style={{ marginBottom: 10 }}>{template.name}</label>
          {tfields.map((fld) => (
            <div className="field" key={fld.label} style={{ marginBottom: 8 }}>
              <label>{fld.label}{fld.required ? ' *' : ''}</label>
              {fld.type === 'number' ? (
                <input type="number" step="any" value={spec[fld.label] ?? ''}
                  onChange={(e) => setSpec({ ...spec, [fld.label]: e.target.value })} />
              ) : fld.type === 'select' ? (
                <select value={spec[fld.label] ?? ''} onChange={(e) => setSpec({ ...spec, [fld.label]: e.target.value })}>
                  <option value="">—</option>
                  {(fld.options || []).map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              ) : fld.type === 'multiselect' ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {(fld.options || []).map((o) => (
                    <label key={o} style={{ display: 'flex', alignItems: 'center', gap: 5, margin: 0, whiteSpace: 'nowrap' }}>
                      <input type="checkbox" style={{ width: 'auto' }}
                        checked={Array.isArray(spec[fld.label]) && spec[fld.label].includes(o)}
                        onChange={() => toggleMulti(fld.label, o)} />
                      {o}
                    </label>
                  ))}
                  {!(fld.options || []).length && <span style={{ color: 'var(--text-faint)', fontSize: 12 }}>—</span>}
                </div>
              ) : (
                <input value={spec[fld.label] ?? ''} onChange={(e) => setSpec({ ...spec, [fld.label]: e.target.value })} />
              )}
            </div>
          ))}
        </div>
      )}

      <div className="field">
        <label>{t('vendor')}</label>
        {vendorMode === 'other' ? (
          <div style={{ display: 'flex', gap: 8 }}>
            <input value={f.vendor} onChange={set('vendor')} placeholder={t('vendor')} />
            <button className="btn btn-sm" onClick={() => { setVendorMode('list'); setF({ ...f, vendor: '' }) }}>↩</button>
          </div>
        ) : (
          <select value={f.vendor} onChange={(e) => {
            if (e.target.value === '__other__') { setVendorMode('other'); setF({ ...f, vendor: '' }) }
            else setF({ ...f, vendor: e.target.value })
          }}>
            <option value="">—</option>
            {vendorsActive.map((v) => <option key={v.id} value={v.name}>{v.name}</option>)}
            <option value="__other__">{t('vendorOther')}</option>
          </select>
        )}
      </div>

      <div className="grid-2">
        <div className="field">
          <label>{t('unitPrice')} (₪)</label>
          <input type="number" step="0.01" value={f.est_price} onChange={set('est_price')} />
        </div>
        <div className="field">
          <label>{t('unitCount')}</label>
          <input type="number" min="0" value={f.quantity} onChange={set('quantity')} />
        </div>
        {/* The supplier's own figure, for the many parts quoted in dollars.
            Kept beside the shekel price rather than replacing it: every total
            and budget is built from the shekel figure, and converting at
            display time would make them drift with the exchange rate. This is
            here so a request can be checked against the supplier's page. */}
        <div className="field">
          <label>{t('priceUsd')} ($)</label>
          <input type="number" min="0" step="0.01" placeholder={t('optional')}
            value={f.price_usd} onChange={set('price_usd')} />
        </div>
        {/* Optional, and separate from the unit price on purpose: a supplier
            quotes the part and the postage as two numbers, and folding them
            together left a price on the row that matched nothing on the
            supplier's page. Charged once, not per unit — see lineTotalOf. */}
        <div className="field">
          <label>{t('shippingCost')} (₪)</label>
          <input type="number" min="0" step="0.01" placeholder={t('optional')}
            value={f.shipping_cost} onChange={set('shipping_cost')} />
        </div>
        {/* The running total, because "20" against "100" is only obviously wrong
            once you see it resolve to ₪2,000. Labels alone did not stop it. */}
        {(Number(f.est_price) > 0 || Number(f.shipping_cost) > 0) && (
          <div className="field" style={{ alignSelf: 'end' }}>
            <label>&nbsp;</label>
            <div className="mono" style={{ padding: '9px 0', color: 'var(--text-dim)' }}>
              {t('lineTotalIs').replace('{v}', money(lineTotalOf(f)))}
            </div>
          </div>
        )}
      </div>
      <div className="grid-2">
        <div className="field">
          <label>{t('priority')}{levels.length ? ' *' : ''}</label>
          {/* Changing the priority re-scopes the target date, because the
              priority is what decides which dates are legal. Set a date under
              a priority with no window, then switch to one with a four-day
              window, and the date was left sitting there selected, flagged in
              red, and refused on save — a dead end the person had to notice
              and undo themselves.
              It is snapped to the new granularity when it still fits, and
              cleared when it does not, with a line saying so. Cleared rather
              than moved: picking the nearest legal week would be inventing an
              intention nobody expressed. */}
          <select value={f.priority_level_id} onChange={(e) => {
            const nextId = e.target.value
            const nextLevel = levels.find((l) => l.id === nextId) || null
            // Snap FIRST, then judge. Moving a Wednesday to its week's
            // Sunday moves it EARLIER, so a date that cleared the new
            // priority's floor could fall below it once snapped — checking
            // before snapping would have kept a date the calendar itself
            // will not offer.
            const snapped = snapToGranularity(f.target_date, nextLevel)
            // A priority that takes no date drops it outright: an item moved
            // to "להשלים" is no longer promised for any week, and keeping the
            // old date would be a promise nobody made.
            const takesNoDate = (nextLevel?.target_date_mode || 'optional') === 'none'
            const drop = !!snapped && (takesNoDate || outsideWindow(snapped, nextLevel))
            setDateCleared(drop)
            setF((prev) => ({
              ...prev,
              priority_level_id: nextId,
              target_date: drop ? '' : snapped,
            }))
          }}>
            <option value="">—</option>
            {levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            {/* Same for the form: editing an item filed under a priority
                that has since been retired must not quietly clear it. */}
            {editing?.priority_level_id && !levels.some((l) => l.id === editing.priority_level_id) && (
              <option value={editing.priority_level_id}>{lk.levelName[editing.priority_level_id] || '—'}</option>
            )}
          </select>
          {!levels.length && (
            <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 4 }}>
              {t('noPriorityLevels')}
            </div>
          )}
        </div>

        {/* When the team wants it by (issue #11). The priority decides how
            this is picked: an urgent level is to the day and days out, a
            routine one by week and weeks out. The bounds come from the same
            module the list uses, and a weekly pick is snapped to the week's
            Sunday here as well as in the database — so what the field shows
            after picking is what will come back from the server. */}
        {/* A priority can declare that a date does not apply to it at
            all, and then there is nothing to show. */}
        {wantsDate && (
          <div className="field">
            <label>{t('targetDate')}</label>
            {/* A calendar, not a menu of dates (issue #18). In weekly mode only
                Sundays take a click, so a week is picked directly and nothing
                has to be moved afterwards — the field never appears to argue
                with the person. Everything before the priority's earliest date
                is shown disabled rather than hidden, so it stays visible WHY
                the first part of the month cannot be chosen. */}
            <DateCalendar
              value={f.target_date || ''}
              min={dateLimits.min}
              weekly={dateLimits.weekly}
              onPick={(iso) => setF((prev) => ({ ...prev, target_date: iso }))} />
            {f.target_date && dateLimits.weekly && (
              <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 6 }}>
                {t('weekOf')} {weekRangeLabel(f.target_date)}
              </div>
            )}

            {/* What the priority actually allows, said plainly rather than left
                to be discovered by a date being refused. */}
            {pickedLevel && (
              <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 4 }}>
                {earliest
                  ? `${t('earliestDate')}: ${earliest}`
                  : t('anyDateFromToday')}
              </div>
            )}
            {dateCleared && !f.target_date && (
              <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 4 }}>
                {t('targetDateCleared')}
              </div>
            )}
            {/* Red only for a date chosen in THIS edit. The floor walks
                forward every day, so a date set on Monday is below it by
                Thursday without anyone doing anything wrong — colouring that
                red turns opening an old item to fix its name into being told
                off. It is still worth saying, quietly, because the date is no
                longer achievable; saving is never blocked either way. */}
            {targetDateChanged && outsideWindow(f.target_date, pickedLevel) && (
              <div style={{ fontSize: 12, color: 'var(--danger)', marginTop: 4 }}>
                {t('targetDateTooSoon')}
              </div>
            )}
            {staleNotMine && (
              <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 4 }}>
                {t('targetDatePassedLead')}
              </div>
            )}
          </div>
        )}
        {statusTargets.length > 0 && (
          <div className="field">
            <label>{t('status')}</label>
            <select value={f.status} onChange={set('status')}>
              {[...new Set([f.status, ...statusTargets])].map((s) => (
                <option key={s} value={s} disabled={!statusTargets.includes(s)}>{lk.statusLabel(s)}</option>
              ))}
            </select>
          </div>
        )}
      </div>
      {!template && <div className="field"><label>{t('notes')}</label><textarea rows="2" value={f.notes} onChange={set('notes')} /></div>}
      {err && <div className="err">{err}</div>}
      {asking && (
        <ReasonPrompt
          what={asking.map((n) => (n.field === 'priority'
            ? `${t('priority')} ← ${levels.find((l) => l.id === n.to)?.name || '—'}`
            : `${t('status')} ← ${t(n.to)}`)).join(' · ')}
          count={1}
          onClose={() => setAsking(null)}
          onConfirm={async (note) => { setAsking(null); await save(note) }}
        />
      )}
    </Modal>
  )
}
