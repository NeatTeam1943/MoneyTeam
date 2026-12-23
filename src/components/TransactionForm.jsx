import { useState, useEffect, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import DateField from './DateField'
import { supabase } from '../lib/supabase'
import { useI18n } from '../lib/i18n'
import { useAuth } from '../context/AuthContext'
import { money } from '../lib/format'
import Modal from './Modal'
import CurrencyAmountInput from './CurrencyAmountInput'
import IncomeLines, { emptyIncomeLine, incomeLinesTotal } from './IncomeLines'

import { TeamScopePicker } from './TeamScope'
import { resolveBudget } from '../domain/budgetResolver'
import { useLookups } from '../lib/useLookups'

const OTHER_TYPES = ['income', 'transfer', 'in_kind'] // expense handled separately (with lines)

export default function TransactionForm({ editing, initial, seasonId, accounts, categories, sources, budgets = [], vendors = [], onClose, onSaved, onPreview, allowAnother = false }) {
  const { t } = useI18n()
  const navigate = useNavigate()
  const { isMentor } = useAuth()
  const lk = useLookups()
  const seed = editing || initial || {}
  const knownVendor = seed.vendor && vendors.some((v) => v.name === seed.vendor)
  const [vendorMode, setVendorMode] = useState(() => (seed.vendor && !knownVendor ? 'other' : 'list'))
  // A source typed by hand (issue #10). Same shape as the vendor above: a
  // row that already carries one opens in 'other' mode, so editing it does
  // not silently drop the name back to the list.
  const [sourceMode, setSourceMode] = useState(() => (seed.income_source_other ? 'other' : 'list'))
  const [sourceOther, setSourceOther] = useState(seed.income_source_other || '')
  const [saveSource, setSaveSource] = useState(false)
  const [fx, setFx] = useState(() => seed.fx_currency ? { currency: seed.fx_currency, amount: seed.fx_amount, rate: seed.fx_rate } : null)

  const [f, setF] = useState(() => ({
    type: seed.type || 'expense',
    date: seed.date || new Date().toISOString().slice(0, 10),
    amount: seed.amount || '',
    account_id: seed.account_id || '',
    to_account_id: seed.to_account_id || '',
    income_source_id: seed.income_source_id || '',
    // Pre-ticked on a NEW income only. An existing row keeps whatever it was
    // saved with, so opening an old receipt to fix a typo cannot quietly
    // remove the payer from it.
    hide_payer: seed.id ? !!seed.hide_payer : true,
    category_id: seed.category_id || '',
    vendor: seed.vendor || '',
    description: seed.description || '',
    payer_name: seed.payer_name || '',
    // The list, seeded from whichever column the row actually has. The old
    // form showed only a file input, so an existing receipt looked like no
    // receipt at all — a file input cannot display a value it did not receive.
    receipt_urls: (seed.receipt_urls?.length ? seed.receipt_urls
      : (seed.receipt_url ? [seed.receipt_url] : [])),
    notes: seed.notes || '',
    team_scope: seed.team_scope || 'both',
  }))
  // expense lines: [{ budget_id, amount, description, shopping_item_id }]
  const [lines, setLines] = useState(() => seed.lines?.length ? seed.lines.map(normLine) : [emptyLine()])
  // Income breakdown — a separate list from the expense `lines` above, because
  // the two carry different fields and sharing one array meant one of them
  // always had columns it could not use.
  const [incLines, setIncLines] = useState(() => (
    seed.incLines?.length ? seed.incLines.map((l) => ({ ...l })) : [emptyIncomeLine()]
  ))
  const [privateAmounts, setPrivateAmounts] = useState(() => !!seed.amounts_private)
  // One payment method for the whole income. It was a field on every line,
  // which asked the same question once per row and then printed the same
  // answer down a column of the receipt.
  const [payMethod, setPayMethod] = useState(seed.payment_method || '')
  const [files, setFiles] = useState([])
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  /**
   * "Create another", as a ticket tracker does it: save, then come straight
   * back to a form holding the same answers, so entering eight registration
   * payments is eight names rather than eight full forms.
   *
   * Only offered when adding, and only where the caller can honour it
   * (`allowAnother`). While EDITING an existing row it would mean "save my
   * changes and then open a copy of this row", which is a different and much
   * more surprising action; and opened from the shopping list to record a
   * purchase it would mean buying the same item twice, while that caller is
   * busy marking the item ordered. Offering a checkbox the parent ignores is
   * worse than not offering it, so the parent opts in.
   */
  // Seeded from the draft, so entering eight payments means ticking it once
  // and not once per payment.
  const [again, setAgain] = useState(!!seed.again)

  /**
   * What the next form starts from. Everything typed, minus the receipts:
   * carrying those over would attach one invoice to several transactions,
   * which is the one field that is certainly wrong the second time.
   */
  const draft = () => ({
    ...f,
    receipt_urls: [],
    amounts_private: privateAmounts,
    fx_currency: fx?.currency || null,
    fx_amount: fx?.amount ?? null,
    fx_rate: fx?.rate ?? null,
    lines: lines.map((l) => ({ ...l })),
    incLines: incLines.map((l) => ({ ...l })),
    payment_method: payMethod,
    descMode,
    again: true,
  })

  // Every save path ends here, so the checkbox works the same for an expense,
  // an income and a transfer instead of only the one it was tested on.
  const wantsAnother = again && allowAnother && !editing
  const finish = (res) => onSaved(res, wantsAnother ? { again: true, draft: draft() } : null)

  // The header description defaults to the comma-joined line descriptions and
  // keeps tracking them as lines are added or renamed — until you type your
  // own, at which point it stops following and stays exactly as written. The
  // ↻ button puts it back on auto. Editing an existing row starts in manual
  // mode, so opening a saved purchase never silently rewrites its description.
  const [descMode, setDescMode] = useState(() => seed.descMode || (seed.description ? 'manual' : 'auto'))

  // When editing an existing expense, load its lines (or seed one from the header for legacy rows)
  useEffect(() => {
    if (editing && editing.type === 'expense') {
      supabase.from('transaction_lines').select('*').eq('transaction_id', editing.id).then(({ data }) => {
        if (data?.length) setLines(data.map(normLine))
        else setLines([{ budget_id: editing.budget_id || '', amount: editing.amount || '', description: '', shopping_item_id: '' }])
      })
    }
    if (editing && editing.type === 'income') {
      supabase.from('transaction_lines').select('*').eq('transaction_id', editing.id).then(({ data }) => {
        // An income saved before breakdowns existed has no lines. Seeding one
        // from the header keeps the form editable instead of showing an empty
        // list that would wipe the amount on save.
        if (data?.length) {
          setIncLines(data)
          setPayMethod(data.find((l) => l.payment_method)?.payment_method || '')
        }
        else setIncLines([{ description: editing.description || '', unit_price: editing.amount || '',
          quantity: 1, payment_method: '', account_id: editing.account_id || '' }])
      })
    }
  }, [editing])

  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  const isExpense = f.type === 'expense'
  const isIncome = f.type === 'income'
  const showTo = f.type === 'transfer'
  const showSource = f.type === 'income' || f.type === 'in_kind'

  const autoDescription = useMemo(
    () => lines.map((l) => (l.description || '').trim()).filter(Boolean).join(', '),
    [lines])

  useEffect(() => {
    if (!isExpense || descMode !== 'auto') return
    setF((prev) => (prev.description === autoDescription ? prev : { ...prev, description: autoDescription }))
  }, [autoDescription, descMode, isExpense])

  // You choose WHAT it was for; which pot pays follows from that. The budget
  // is found by walking up the category tree to the nearest pot that covers
  // it, preferring one of the same program. Deriving it rather than offering
  // it as a second dropdown keeps the category report and the budget report
  // describing the same thing — an override would let them drift apart.
  const budgetFor = (categoryId, scope) =>
    resolveBudget(categoryId, scope, budgets, lk.parentOf)

  const setLineCategory = (i, categoryId) => setLines(lines.map((l, idx) => {
    if (idx !== i) return l
    const r = budgetFor(categoryId, l.team_scope)
    return { ...l, category_id: categoryId, budget_id: r.budget?.id || '' }
  }))

  // Changing a line's program can change which pot covers it.
  const setLineScope = (i, scope) => setLines(lines.map((l, idx) => {
    if (idx !== i) return l
    const r = budgetFor(l.category_id, scope)
    return { ...l, team_scope: scope, budget_id: r.budget?.id || '' }
  }))

  const total = lines.reduce((s, l) => s + (Number(l.amount) || 0), 0)
  const setLine = (i, k, v) => setLines(lines.map((l, idx) => idx === i ? { ...l, [k]: v } : l))
  const addLine = () => setLines([...lines, emptyLine()])
  const removeLine = (i) => setLines(lines.length > 1 ? lines.filter((_, idx) => idx !== i) : lines)

  // Returns the full list: the ones already attached plus anything newly
  // picked. Uploads run together rather than one after another — a bank fee
  // slip should not wait on a 3 MB invoice.
  async function uploadReceipts() {
    if (!files.length) return f.receipt_urls
    const uploaded = await Promise.all(files.map(async (file) => {
      // Supabase Storage keys accept letters, digits and a handful of
      // punctuation — Hebrew is rejected outright with "Invalid key", which is
      // what every screenshot-named receipt hit.
      //
      // Only the EXTENSION is kept from the original name. The name itself is
      // not carried into the key at all: it would have to be transliterated or
      // stripped, and a key reading "----.png" is worse than one that is
      // plainly an id. The uuid already makes the key unique, and the user sees
      // the receipt by its number and its transaction, never by this path.
      const ext = (file.name.match(/\.[A-Za-z0-9]{1,8}$/) || [''])[0].toLowerCase()
      const path = `${seasonId}/${crypto.randomUUID()}${ext}`
      const up = await supabase.storage.from('receipts').upload(path, file)
      if (up.error) throw up.error
      return up.data.path
    }))
    return [...f.receipt_urls, ...uploaded]
  }

  // Hands the draft to the simulation through the URL, so it survives the
  // navigation without a shared store — and so the link can be sent to
  // someone else to look at. Deliberately does not save anything.
  function openInSimulation() {
    const first = lines[0] || {}
    const p = new URLSearchParams()
    p.set('amount', String(total))
    if (f.description) p.set('label', f.description)
    if (first.category_id) p.set('category', first.category_id)
    if (first.team_scope) p.set('scope', first.team_scope)
    if (f.account_id) p.set('account', f.account_id)
    navigate(`/simulation?${p.toString()}`)
  }

  async function saveExpense() {
    if (!f.account_id) { setErr(t('requiredField') + ': ' + t('account')); return }
    const clean = lines.filter((l) => Number(l.amount) > 0)
    if (!clean.length) { setErr(t('needOneLine')); return }
    setErr(''); setBusy(true)
    try {
      const receipt_urls = await uploadReceipts()
      const p_lines = clean.map((l) => ({
        budget_id: l.budget_id || null,
        amount: Number(l.amount),
        shopping_item_id: l.shopping_item_id || null,
        description: l.description || null,
        // The currency breadcrumb used to be dropped on the floor for expenses
        // — entered per line, never written anywhere. It is persisted now.
        fx_currency: l.fx?.currency || null,
        fx_amount: l.fx?.amount ? Number(l.fx.amount) : null,
        fx_rate: l.fx?.rate ? Number(l.fx.rate) : null,
        team_scope: l.team_scope || 'both',
        category_id: l.category_id || null,
      }))
      const { data, error } = await supabase.rpc('save_expense', {
        p_tx_id: editing?.id || null,
        p_season_id: seasonId,
        p_date: f.date,
        p_account_id: f.account_id,
        p_vendor: f.vendor || null,
        p_description: f.description || null,
        // Both are sent: the array is what the app uses, and receipt_url keeps
        // the first one so an older build — or the Excel backup, which reads
        // that column — still finds a receipt.
        p_receipt_url: receipt_urls[0] || null,
        p_receipt_urls: receipt_urls,
        p_lines,
        p_payer_name: f.payer_name || null,
        // null lets the database derive it from the lines: uniform lines set the
        // header, a mixed basket becomes 'shared'.
        p_team_scope: null,
        // The database decides regardless of what is sent — this only makes
        // the intent explicit and lets the button say the right thing.
        p_propose: !isMentor,
      })
      if (error) throw error
      finish({ id: data })
    } catch (e) { setErr(e.message || String(e)) } finally { setBusy(false) }
  }

  /**
   * An income, with its breakdown.
   *
   * Written as header-then-lines rather than through an RPC because that is
   * how income has always been written, and the database now keeps the two in
   * step itself: a trigger recomputes the header amount from the lines
   * (migration 53), so a half-finished write cannot leave a header claiming a
   * number its lines do not add up to.
   */
  async function saveIncome() {
    const clean = incLines.filter((l) => String(l.unit_price ?? '').trim() !== '' || Number(l.amount))
    if (!clean.length) { setErr(t('needOneLine')); return }
    if (!f.account_id) { setErr(t('requiredField') + ': ' + t('account')); return }
    const total = incomeLinesTotal(clean)
    // A discount can take a payment down, never to nothing: an "income" that
    // nets to zero or less is not one. The database enforces this too; the
    // check here exists so the message is in Hebrew and arrives before the
    // round trip.
    if (!(total > 0)) { setErr(t('netMustBePositive')); return }
    const typedSource = sourceMode === 'other' ? sourceOther.trim() : ''
    if (sourceMode === 'other' ? !typedSource : !f.income_source_id) {
      setErr(t('requiredField') + ': ' + t('source')); return
    }
    setErr(''); setBusy(true)
    try {
      // Receipts on income (issue #10). The column was always there and the
      // expense path has always written it; income simply never uploaded.
      const receipt_urls = await uploadReceipts()

      // A typed source the person asked to keep becomes a real source, and
      // the row then points at it like any other — so it is on the list next
      // time instead of being retyped, slightly differently, forever.
      let sourceId = f.income_source_id || null
      let sourceOtherValue = typedSource || null
      if (typedSource && saveSource) {
        const existing = sources.find(
          (s0) => s0.name.trim().toLowerCase() === typedSource.toLowerCase())
        if (existing) {
          // Already on the list under this name: use it rather than creating
          // a second source that displays identically.
          sourceId = existing.id
        } else {
          const ins = await supabase.from('income_sources')
            .insert({ name: typedSource }).select('id').single()
          if (ins.error) throw ins.error
          sourceId = ins.data.id
        }
        sourceOtherValue = null
      }

      const payload = {
        season_id: seasonId,
        type: 'income',
        date: f.date,
        amount: total,
        // One account for the whole income, chosen above.
        account_id: f.account_id,
        // Exactly one of the two, which the database also enforces.
        income_source_id: sourceId,
        income_source_other: sourceId ? null : sourceOtherValue,
        description: f.description || null,
        payer_name: f.payer_name || null,
        hide_payer: !!f.hide_payer,
        receipt_url: receipt_urls[0] || null,
        receipt_urls,
        notes: f.notes || null,
        team_scope: f.team_scope || 'both',
        amounts_private: isMentor ? privateAmounts : false,
      }
      // Only the id is needed back, so only the id is asked for.
      const res = editing
        ? await supabase.from('transactions').update(payload).eq('id', editing.id).select('id').single()
        : await supabase.from('transactions').insert(payload).select('id').single()
      if (res.error) throw res.error
      const txId = res.data.id

      // Replace the breakdown wholesale, the way save_expense does. The net
      // check is deferred to the end of the transaction, so the moment where
      // no lines exist is not a violation.
      if (editing) {
        const del = await supabase.from('transaction_lines').delete().eq('transaction_id', txId)
        if (del.error) throw del.error
      }
      const ins = await supabase.from('transaction_lines').insert(clean.map((l) => ({
        transaction_id: txId,
        amount: Number(l.amount != null && l.amount !== '' ? l.amount
          : (Number(l.unit_price) || 0) * (l.quantity == null ? 1 : Number(l.quantity) || 0)),
        unit_price: l.unit_price === '' || l.unit_price == null ? null : Number(l.unit_price),
        quantity: l.quantity == null || l.quantity === '' ? 1 : Number(l.quantity),
        // Both belong to the payment, not to the line. The method is stamped
        // on every line so the receipt can print it beside each row.
        // account_id stays null: the header carries it, which is the path
        // every income took before breakdowns existed and the one the balance
        // view already treats as the default.
        payment_method: payMethod || null,
        account_id: null,
        description: l.description || null,
        team_scope: f.team_scope || 'both',
      })))
      if (ins.error) throw ins.error
      finish({ id: txId })
    } catch (e) { setErr(e.message || String(e)) } finally { setBusy(false) }
  }

  async function saveOther() {
    if (!(Number(f.amount) > 0) && f.type !== 'in_kind') { setErr(t('requiredField') + ': ' + t('amount')); return }
    if (f.type !== 'in_kind' && !f.account_id) { setErr(t('requiredField') + ': ' + (showTo ? t('fromAccount') : t('account'))); return }
    if (showTo && !f.to_account_id) { setErr(t('requiredField') + ': ' + t('toAccount')); return }
    if (showTo && f.account_id === f.to_account_id) { setErr(t('fromAccount') + ' ≠ ' + t('toAccount')); return }
    if (showSource && !f.income_source_id) { setErr(t('requiredField') + ': ' + t('source')); return }
    if (f.type === 'in_kind' && !f.category_id) { setErr(t('requiredField') + ': ' + t('category')); return }
    setErr(''); setBusy(true)
    try {
      const payload = {
        season_id: seasonId,
        type: f.type,
        date: f.date,
        amount: f.type === 'in_kind' ? 1 : Number(f.amount),
        account_id: f.type === 'in_kind' ? null : f.account_id,
        to_account_id: showTo ? f.to_account_id : null,
        income_source_id: showSource ? f.income_source_id : null,
        category_id: f.type === 'in_kind' ? (f.category_id || null) : null,
        description: f.description || null,
        payer_name: f.payer_name || null,
        notes: f.notes || null,
        team_scope: f.team_scope || 'both',
        fx_currency: fx?.currency || null,
        fx_amount: fx?.amount ? Number(fx.amount) : null,
        fx_rate: fx?.rate ? Number(fx.rate) : null,
      }
      const res = editing
        ? await supabase.from('transactions').update(payload).eq('id', editing.id).select('id').single()
        : await supabase.from('transactions').insert(payload).select('id').single()
      if (res.error) throw res.error
      finish(res.data)
    } catch (e) { setErr(e.message || String(e)) } finally { setBusy(false) }
  }

  const save = () => (isExpense ? saveExpense() : isIncome ? saveIncome() : saveOther())

  // Wide for income too: the breakdown needs the room, and a dialog capped at
  // 520px is what made its fields unreadable regardless of screen size.
  return (
    <Modal
      wide={isExpense || isIncome}
      title={editing ? t('editTransaction') : t('addTransaction')}
      onClose={onClose}
      footer={<>
        <button className="btn btn-ghost" onClick={onClose}>{t('cancel')}</button>
        {/* Try it before committing to it. Deliberately does NOT save: the
            point is to see what this purchase would do to the balances and the
            budgets first. Only offered once there is an amount to try. */}
        {total > 0 && (
          <button className="btn btn-ghost" onClick={openInSimulation}>{t('openInSimulation')}</button>
        )}
        {allowAnother && !editing && (
          <label className="check-inline" title={t('createAnotherHint')}>
            <input type="checkbox" checked={again} onChange={(e) => setAgain(e.target.checked)} />
            <span>{t('createAnother')}</span>
          </label>
        )}
        <button className="btn btn-primary" onClick={save} disabled={busy}>
          {busy ? '…' : (isMentor ? t('save') : t('proposeExpense'))}
        </button>
      </>}
    >
      {!isMentor && (
        <div className="panel panel-pad" style={{
          borderColor: 'var(--orange)', background: 'rgba(255,145,0,.06)',
          marginBottom: 12, fontSize: 13,
        }}>{t('pendingHint')}</div>
      )}

      <div className="field">
        <label>{t('type')}</label>
        <div className="tabs" style={{ marginBottom: 0 }}>
          <button className={'tab' + (isExpense ? ' active' : '')} onClick={() => setF({ ...f, type: 'expense' })}>{t('expense')}</button>
          {OTHER_TYPES.map((ty) => (
            <button key={ty} className={'tab' + (f.type === ty ? ' active' : '')} onClick={() => setF({ ...f, type: ty })}>{t(ty)}</button>
          ))}
        </div>
      </div>

      {!isExpense && (
        <div className="field">
          <label>{t('teamScope')}</label>
          <TeamScopePicker value={f.team_scope} onChange={(v) => setF({ ...f, team_scope: v })} />
        </div>
      )}

      <div className="grid-2">
        <div className="field"><label>{t('date')}</label><DateField value={f.date} onChange={set('date')} /></div>
        {f.type !== 'in_kind' && !isExpense && !isIncome && (
          <div className="field"><label>{t('amount')} (₪)</label>
            <CurrencyAmountInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} fx={fx} onFxChange={setFx} placeholder={t('amount')} />
          </div>
        )}
      </div>

      {/* INCOME: the breakdown replaces both the single amount and the single
          account — a registration can be several items and land in two
          accounts while remaining one payment and one receipt. */}
      {isIncome && (
        <>
          <div className="grid-2">
            <div className="field">
              <label>{t('account')} *</label>
              <select value={f.account_id} onChange={set('account_id')}>
                <option value="">—</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label>{t('paymentMethod')}</label>
              {/* Suggestions, not a closed set: the field stays typeable so a
                  method nobody has added yet never blocks a payment. */}
              <input list="payment-methods" value={payMethod}
                onChange={(e) => setPayMethod(e.target.value)} />
              <datalist id="payment-methods">
                {lk.paymentMethodsActive.map((m) => <option key={m.id} value={m.name} />)}
              </datalist>
            </div>
          </div>

          <IncomeLines lines={incLines} onChange={setIncLines} />
          {isMentor && (
            <div className="field">
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input type="checkbox" style={{ width: 'auto' }}
                  checked={privateAmounts} onChange={(e) => setPrivateAmounts(e.target.checked)} />
                {t('amountsPrivate')}
              </label>
              <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2 }}>
                {t('amountsPrivateHint')}
              </div>
            </div>
          )}
        </>
      )}

      {/* account (from) — for expense and transfer; income carries it per line */}
      {f.type !== 'in_kind' && !isIncome && (
        <div className="field">
          <label>{showTo ? t('fromAccount') : t('account')}</label>
          <select value={f.account_id} onChange={set('account_id')}>
            <option value="">—</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
      )}
      {showTo && (
        <div className="field">
          <label>{t('toAccount')}</label>
          <select value={f.to_account_id} onChange={set('to_account_id')}>
            <option value="">—</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
      )}
      {showSource && (
        <div className="field">
          <label>{t('source')}</label>
          {sourceMode === 'other' ? (
            <>
              <div style={{ display: 'flex', gap: 8 }}>
                <input value={sourceOther} onChange={(e) => setSourceOther(e.target.value)}
                  placeholder={t('sourceOtherHint')} />
                <button type="button" className="btn btn-sm"
                  onClick={() => { setSourceMode('list'); setSourceOther(''); setSaveSource(false) }}>↩</button>
              </div>
              {/* Offered, not assumed. Most one-off income is exactly that,
                  and adding every one to the permanent list would make the
                  dropdown useless within a season. */}
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, cursor: 'pointer' }}>
                <input type="checkbox" style={{ width: 'auto' }}
                  checked={saveSource} onChange={(e) => setSaveSource(e.target.checked)} />
                <span style={{ fontSize: 13 }}>{t('saveAsSource')}</span>
              </label>
            </>
          ) : (
            <select value={f.income_source_id} onChange={(e) => {
              if (e.target.value === '__other__') { setSourceMode('other'); setF({ ...f, income_source_id: '' }) }
              else setF({ ...f, income_source_id: e.target.value })
            }}>
              <option value="">—</option>
              {sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              <option value="__other__">{t('sourceOther')}</option>
            </select>
          )}
        </div>
      )}
      {f.type === 'in_kind' && (
        <div className="field">
          <label>{t('category')}</label>
          <select value={f.category_id} onChange={set('category_id')}>
            <option value="">—</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
      )}

      {/* EXPENSE: vendor + lines editor */}
      {isExpense && (
        <>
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
                {vendors.map((v) => <option key={v.id} value={v.name}>{v.name}</option>)}
                <option value="__other__">{t('vendorOther')}</option>
              </select>
            )}
          </div>

          <div className="field">
            <label>{t('lines')}</label>
            {/* Same shape as the income breakdown: a block per line with a
                label on every field. The old layout was four controls on one
                row with placeholders for labels, and a placeholder is gone the
                moment there is a value — so a filled row said nothing about
                which box was the category and which was the programme. */}
            {lines.map((l, i) => (
              <div key={i} className="income-line">
                <div className="il-field">
                  <span>{t('description')}</span>
                  <input value={l.description}
                    onChange={(e) => setLine(i, 'description', e.target.value)} />
                </div>

                <div className="il-mid">
                  <div className="il-field il-account">
                    <span>{t('category')}</span>
                    <select value={l.category_id} onChange={(e) => setLineCategory(i, e.target.value)}>
                      <option value="">{t('uncategorized')}</option>
                      {lk.categoryTree.map((c) => (
                        <option key={c.id} value={c.id}>{c.path || c.name}</option>
                      ))}
                    </select>
                  </div>
                  <div className="il-field">
                    <span>{t('amount')}</span>
                    <CurrencyAmountInput compact value={l.amount} onChange={(v) => setLine(i, 'amount', v)}
                      fx={l.fx} onFxChange={(fxVal) => setLine(i, 'fx', fxVal)} placeholder="₪" />
                  </div>
                  <div className="il-field">
                    <span>{t('teamScope')}</span>
                    <select value={l.team_scope || 'both'} title={t('lineScope')}
                      onChange={(e) => setLineScope(i, e.target.value)}>
                      <option value="both">{t('scope_both')}</option>
                      <option value="frc">{t('scope_frc')}</option>
                      <option value="ftc">{t('scope_ftc')}</option>
                    </select>
                  </div>
                </div>

                <div className="il-foot">
                  {/* Say which pot this lands in. Deriving it silently would be
                      the same trap as deriving it wrongly. */}
                  <span style={{ fontSize: 12, color: 'var(--text-faint)' }}>
                    {(() => {
                      const r = budgetFor(l.category_id, l.team_scope)
                      if (!r.budget) return t('noBudgetCovers')
                      const via = budgets.find((b) => b.id === r.budget.id)
                      return `${t('paidFrom')}: ${via?.label || '—'}${r.exact ? '' : ' ↑'}`
                    })()}
                  </span>
                  {lines.length > 1 && (
                    <button type="button" className="btn btn-ghost btn-sm btn-danger"
                      onClick={() => removeLine(i)}>{t('delete')}</button>
                  )}
                </div>
              </div>
            ))}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6 }}>
              <button className="btn btn-sm" onClick={addLine}>+ {t('addLine')}</button>
              <span className="mono" style={{ fontWeight: 700 }}>{t('total')}: {money(total)}</span>
            </div>
          </div>


        </>
      )}

      {/* Receipts, for expense AND income (issue #10). This sat inside the
          expense block, so an income could never carry the document that
          proves it — while the save path, the storage bucket and the ZIP
          export were all already able to handle one. */}
      {(isExpense || isIncome) && (
        <div className="field">
          <label>{t('receipts')}</label>
          {/* Already attached — listed so editing a transaction shows what is
              on it. Previously the form had only a file input, which always
              renders empty, so an existing receipt looked like none. */}
          {f.receipt_urls.map((u, i) => (
            <div key={u} style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 }}>
              <button type="button" className="btn btn-ghost btn-sm"
                onClick={() => onPreview?.({ path: u })}>{t('preview')}</button>
              <span style={{ flex: 1, fontSize: 12, color: 'var(--text-dim)', overflowWrap: 'anywhere' }}>
                {u.split('/').pop()}
              </span>
              <button type="button" className="btn btn-ghost btn-sm btn-danger"
                onClick={() => setF({ ...f, receipt_urls: f.receipt_urls.filter((_, ix) => ix !== i) })}>✕</button>
            </div>
          ))}
          <input type="file" multiple onChange={(e) => setFiles([...(e.target.files || [])])} />
          {files.length > 0 && (
            <p style={{ fontSize: 12, color: 'var(--text-faint)', margin: '4px 0 0' }}>
              {t('willUpload').replace('{n}', files.length)}
            </p>
          )}
        </div>
      )}

      <div className="field">
        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span>{t('description')}</span>
          {isExpense && (descMode === 'auto'
            ? <span className="badge">{t('autoDescription')}</span>
            : <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDescMode('auto')}>↻ {t('autoDescription')}</button>)}
        </label>
        <input value={f.description}
          onChange={(e) => { if (isExpense) setDescMode('manual'); setF({ ...f, description: e.target.value }) }} />
        {isExpense && descMode === 'auto' && (
          <p style={{ color: 'var(--text-faint)', fontSize: 12, margin: '4px 0 0' }}>{t('autoDescriptionHint')}</p>
        )}
      </div>
      <div className="field"><label>{t('payer')}</label><input value={f.payer_name} onChange={set('payer_name')} placeholder={t('payerHint')} /></div>
      {/* Issue #10: money arriving from a company is not "paid by" anyone,
          and naming a person on that receipt reads as though it were. Ticked
          by default on a new income, and only there — the field is still
          recorded, it is simply left off what is shown and printed. */}
      {isIncome && (
        <div className="field">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
            <input type="checkbox" style={{ width: 'auto' }}
              checked={!!f.hide_payer} onChange={(e) => setF({ ...f, hide_payer: e.target.checked })} />
            {t('hidePayer')}
          </label>
          <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2 }}>{t('hidePayerHint')}</div>
        </div>
      )}
      {!isExpense && <div className="field"><label>{t('notes')}</label><textarea rows="2" value={f.notes} onChange={set('notes')} /></div>}

      {err && <div className="err">{err}</div>}
    </Modal>
  )
}

const emptyLine = () => ({ budget_id: '', category_id: '', amount: '', description: '', shopping_item_id: '', fx: null, team_scope: 'both' })
const normLine = (l) => ({
  budget_id: l.budget_id || '',
  amount: l.amount ?? '',
  description: l.description || '',
  shopping_item_id: l.shopping_item_id || '',
  fx: l.fx_currency ? { currency: l.fx_currency, amount: l.fx_amount, rate: l.fx_rate } : null,
  team_scope: l.team_scope || 'both',
  category_id: l.category_id || '',
})
