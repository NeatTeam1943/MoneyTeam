import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useToast } from '../lib/toast'
import { useAuth } from '../context/AuthContext'
import { useSeason } from '../context/SeasonContext'
import { useI18n } from '../lib/i18n'
import { useLookups } from '../lib/useLookups'
import SimpleCrud from '../components/SimpleCrud'
import FilterSummary from '../components/FilterSummary'
import FilterPayloadEditor from '../components/FilterPayloadEditor'
import TemplatesManager from '../components/TemplatesManager'
import AlertSettings from '../components/AlertSettings'
import PendingUsers from '../components/PendingUsers'

export default function Settings() {
  const { t } = useI18n()
  const { isMentor, isFinanceLead, canPropose } = useAuth()
  const toast = useToast()
  /**
   * The reference lists a finance lead curates.
   *
   * Sponsors, suppliers and saved views: lists their job runs on, where
   * getting one wrong is a typo rather than a loss. Seasons, accounts,
   * categories, priority levels and members stay mentor-only — those decide
   * how money is classified and who can act at all. Migration 60 carries the
   * same split in the database, which is where it is actually enforced; this
   * only decides whether the buttons are drawn.
   *
   * Templates are not in this list because they are open to every student
   * already, which is wider still.
   */
  const canCurate = isMentor || isFinanceLead

  /**
   * Whether the finance lead may edit the shopping lifecycle.
   *
   * A real choice rather than a fixed rule: on a team whose finance lead runs
   * the shopping process they should own it, and on one where that is a
   * mentor's job they should not. Mentors always can, and only a mentor can
   * flip the switch — a permission you can grant yourself is not a limit on
   * anything. The database enforces the same thing in may_edit_statuses();
   * this only decides whether the buttons are drawn.
   */
  const [settings, setSettings] = useState(null)
  useEffect(() => {
    let alive = true
    supabase.from('app_settings').select('*').maybeSingle()
      .then(({ data }) => { if (alive) setSettings(data || null) })
    return () => { alive = false }
  }, [])
  const canEditStatuses = isMentor
    || (isFinanceLead && !!settings?.finance_lead_edits_statuses)

  async function setFinanceLeadEditsStatuses(on) {
    const { error } = await supabase.from('app_settings')
      .update({ finance_lead_edits_statuses: on, updated_at: new Date().toISOString() })
      .eq('id', true)
    if (error) { toast.error(error.message); return }
    setSettings((prev) => ({ ...(prev || {}), finance_lead_edits_statuses: on }))
    toast.success(t('saved'))
  }
  const { refresh: refreshSeasons } = useSeason()
  // Accounts, categories, sources, vendors, priority levels and templates all
  // live in the shared lookups cache, which loads ONCE per sign-in. Editing any
  // of them here without refreshing that cache means the new row does not
  // appear in the transaction or shopping forms until a full page reload —
  // which looks exactly like "I added it and it isn't there".
  const { reload: reloadLookups } = useLookups()
  const [tab, setTab] = useState('seasons')

  const tabs = ['seasons', 'accounts', 'sources', 'categories', 'vendors', 'paymentMethods', 'templates', 'priorityLevels', 'shoppingStatuses', 'shoppingFilters', 'members', 'alerts']

  const configs = {
    seasons: {
      table: 'seasons', orderBy: 'start_date', canWrite: isMentor,
      // Seasons power the global top-bar selector (SeasonContext). That context
      // only loads once on app start, so without this it silently goes stale
      // after any add/edit/delete here — the dropdown won't show the new season
      // until a full page reload. Wiring onChanged keeps them in sync live.
      onChanged: refreshSeasons,
      fields: [
        { key: 'name', label: t('name'), type: 'text', required: true },
        { key: 'start_date', label: 'Start', type: 'date' },
        { key: 'end_date', label: 'End', type: 'date' },
        { key: 'is_active', label: t('active'), type: 'checkbox' },
      ],
    },
    accounts: {
      table: 'accounts', orderBy: 'name', canWrite: isMentor,
      onChanged: reloadLookups,
      fields: [
        { key: 'name', label: t('name'), type: 'text', required: true },
        { key: 'type', label: t('type'), type: 'select', default: 'bank', options: [
          { value: 'bank', label: 'Bank' }, { value: 'school', label: 'School' },
          { value: 'store_credit', label: 'Store credit' }, { value: 'city', label: 'City' }, { value: 'cash', label: 'Cash' },
        ] },
        { key: 'opening_balance', label: t('openingBalance'), type: 'number', default: 0 },
        { key: 'currency', label: 'Currency', type: 'text', default: 'ILS' },
        { key: 'is_active', label: t('active'), type: 'checkbox', default: true },
      ],
    },
    sources: {
      table: 'income_sources', orderBy: 'name', canWrite: canCurate,
      onChanged: reloadLookups,
      fields: [
        { key: 'name', label: t('name'), type: 'text', required: true },
        { key: 'type', label: t('type'), type: 'select', default: 'sponsor', options: [
          { value: 'sponsor', label: 'Sponsor' }, { value: 'city', label: 'City' }, { value: 'grant', label: 'Grant' },
          { value: 'fundraiser', label: 'Fundraiser' }, { value: 'dues', label: 'Dues' }, { value: 'other', label: 'Other' },
        ] },
        { key: 'contact', label: t('contact'), type: 'text' },
        // Their own columns rather than more text inside `contact`: a phone
        // number living in a free-text field cannot be dialled from a phone,
        // and an address in there cannot be mailed.
        { key: 'phone', label: t('phone'), type: 'text' },
        { key: 'email', label: t('email'), type: 'text' },
        { key: 'is_active', label: t('active'), type: 'checkbox', default: true },
      ],
    },
    categories: {
      table: 'categories', orderBy: 'name', canWrite: isMentor,
      onChanged: reloadLookups,
      tree: true,
      fields: [
        { key: 'name', label: t('name'), type: 'text', required: true },
        { key: 'parent_id', label: t('parent'), dynamic: 'categories' },
        { key: 'team_scope', label: t('teamScope'), type: 'select', default: 'both', options: [
          { value: 'both', label: t('scope_both') }, { value: 'frc', label: t('scope_frc') }, { value: 'ftc', label: t('scope_ftc') },
        ] },
        { key: 'color', label: t('color'), type: 'color' },
        { key: 'is_active', label: t('active'), type: 'checkbox', default: true },
      ],
    },
    vendors: {
      table: 'vendors', orderBy: 'name', canWrite: canCurate,
      onChanged: reloadLookups,
      fields: [
        { key: 'name', label: t('name'), type: 'text', required: true },
        { key: 'is_active', label: t('active'), type: 'checkbox', default: true },
      ],
    },
    priorityLevels: {
      table: 'priority_levels', orderBy: 'rank', canWrite: isMentor,
      onChanged: reloadLookups,
      fields: [
        { key: 'name', label: t('name'), type: 'text', required: true },
        { key: 'rank', label: t('rank'), type: 'number', default: 0 },
        { key: 'color', label: t('color'), type: 'color' },
        // Tick this on the levels that mean "needs work" rather than "urgent"
        // — moving an item to one of them then asks why, and the answer is
        // kept on the item.
        { key: 'requires_reason', label: t('requiresReason'), type: 'checkbox', default: false },
        // How a target date is CHOSEN for an item at this priority (issue
        // #11). An urgent level is picked to the day and only days out; a
        // routine one is picked by week and may be weeks away.
        { key: 'target_date_mode', label: t('targetDateMode'), type: 'select', default: 'optional',
          options: [{ value: 'none', label: t('dateModeNone') },
                    { value: 'optional', label: t('dateModeOptional') },
                    { value: 'required', label: t('dateModeRequired') }] },
        { key: 'date_granularity', label: t('dateGranularity'), type: 'select', default: 'day',
          options: [{ value: 'day', label: t('byDay') }, { value: 'week', label: t('byWeek') }] },
        // Blank means no limit, which is why it has no default: 0 is a real
        // answer here ("today only") and must not be what an empty box means.
        { key: 'date_lead_days', label: t('dateLeadDays'), type: 'number' },
        { key: 'is_active', label: t('active'), type: 'checkbox', default: true },
      ],
      hint: t('priorityDateHint'),
    },
    paymentMethods: {
      // Alphabetical. There is no display-order field: six payment methods do
      // not need to be arranged by hand, and a number whose only job is to
      // decide which of them comes first is a question to answer for no gain.
      // The `rank` column still exists in the table and is simply unused.
      table: 'payment_methods', orderBy: 'name', canWrite: isMentor, onChanged: reloadLookups,
      hint: t('paymentMethodsHint'),
      fields: [
        { key: 'name', label: t('name'), type: 'text', required: true },
        { key: 'is_active', label: t('active'), type: 'checkbox', default: true },
      ],
    },
    shoppingStatuses: {
      /**
       * The shopping lifecycle itself (migration 63).
       *
       * Each row answers the questions the system asks about a status, so a
       * status added here arrives with its permissions already enforced
       * rather than landing in a gap no rule covers. The database holds the
       * same rails this screen implies — a status in use cannot be deleted,
       * the default cannot be removed, there is always exactly one default —
       * because this screen is not the only way in.
       *
       * Who may edit it is a team setting, shown above the table.
       */
      table: 'shopping_statuses', orderBy: 'rank', canWrite: canEditStatuses,
      // Keyed on `key`, not a uuid `id` like every other table here.
      pk: 'key',
      onChanged: reloadLookups, hint: t('shoppingStatusesHint'),
      fields: [
        // The slug items are stored under. Fixed once created: an item
        // carries it, so changing it would mean rewriting history. Rename for
        // the team with the label instead.
        { key: 'key', label: t('statusKey'), type: 'text', required: true, readOnlyOnEdit: true },
        { key: 'label', label: t('name'), type: 'text', required: true },
        { key: 'color', label: t('color'), type: 'color' },
        { key: 'rank', label: t('lifecycleRank'), type: 'number', default: 0 },
        { key: 'is_default', label: t('statusIsDefault'), type: 'checkbox', default: false },
        { key: 'is_selectable', label: t('statusSelectable'), type: 'checkbox', default: true },
        { key: 'is_open', label: t('statusOpen'), type: 'checkbox', default: false },
        { key: 'is_buyable', label: t('statusBuyable'), type: 'checkbox', default: false },
        { key: 'is_muted', label: t('mutedStatus'), type: 'checkbox', default: false },
        { key: 'finance_lead_may_set', label: t('statusFinanceLeadMaySet'), type: 'checkbox', default: false },
        { key: 'is_mentor_decided', label: t('statusMentorDecided'), type: 'checkbox', default: false },
        { key: 'is_active', label: t('active'), type: 'checkbox', default: true },
      ],
    },
    shoppingFilters: {
      // Alphabetical, with no display-order field — the same call made for
      // payment methods: a handful of named things do not need arranging by
      // hand, and a number whose only job is to decide which comes first is a
      // question to answer for no gain. The `rank` column exists and is unused.
      //
      // `payload` used to be hidden here, on the grounds that hand-editing a
      // JSON document is a way to produce a filter that matches nothing. The
      // cost of hiding it was worse: a saved filter was a NAME and nothing
      // else, so a filter whose name had drifted from its contents, or one
      // naming a category since deleted, was indistinguishable from a working
      // one. It is edited with the real controls now, generated from the same
      // field list the shopping list is checked against.
      table: 'shopping_filters', orderBy: 'name', canWrite: canCurate,
      onChanged: reloadLookups, hint: t('shoppingFiltersHint'),
      fields: [
        { key: 'name', label: t('name'), type: 'text', required: true },
        {
          key: 'payload', label: t('whatItFilters'),
          type: 'custom', Component: FilterPayloadEditor, default: {},
          render: (row) => <FilterSummary payload={row.payload} />,
        },
        { key: 'is_active', label: t('active'), type: 'checkbox', default: true },
      ],
    },
    members: {
      table: 'members', orderBy: 'email', canWrite: isMentor, manualId: true, hint: t('newMemberHint'),
      fields: [
        { key: 'email', label: t('email'), type: 'text', required: true },
        { key: 'full_name', label: t('fullName'), type: 'text' },
        { key: 'role', label: t('role'), type: 'select', default: 'viewer', options: [
          { value: 'mentor', label: t('mentor') }, { value: 'student', label: t('student') }, { value: 'viewer', label: t('viewer') },
        ] },
        // Not a fourth role: a student who also triages the shopping list.
        // See migration 51 for why it is a flag rather than a role.
        { key: 'is_finance_lead', label: t('financeLead'), type: 'checkbox', default: false },
      ],
    },
  }

  const cfg = configs[tab] || {}

  return (
    <div>
      <div className="tabs">
        {tabs.map((tb) => (
          <button key={tb} className={'tab' + (tab === tb ? ' active' : '')} onClick={() => setTab(tb)}>{t(tb)}</button>
        ))}
      </div>
      {/* Only where the reader genuinely cannot write. Telling someone to ask
          a mentor for something they are allowed to do themselves sends them
          away from a job they could have finished — which is why templates
          were already excluded, and why the lists a finance lead curates are
          excluded now. Driven by the panel's own canWrite so the message and
          the buttons can never disagree. */}
      {!isMentor && tab !== 'templates' && tab !== 'alerts'
        && configs[tab] && !configs[tab].canWrite && (
        <p style={{ color: 'var(--text-faint)', fontSize: 13 }}>{t('contactMentor')}</p>
      )}
      {!isMentor && tab === 'templates' && canPropose && (
        <p style={{ color: 'var(--text-faint)', fontSize: 13 }}>{t('templatesStudentHint')}</p>
      )}
      {/* Shown on the statuses tab only, where it has meaning, and editable
          only by a mentor. A finance lead who has been given the permission
          sees it ticked and cannot untick it — which is the honest picture:
          it is a mentor's decision, not theirs. */}
      {tab === 'shoppingStatuses' && (isMentor || isFinanceLead) && (
        <div className="panel panel-pad" style={{ marginBottom: 12 }}>
          <label className="check-inline" style={{ marginInlineEnd: 0 }}>
            <input type="checkbox" disabled={!isMentor}
              checked={!!settings?.finance_lead_edits_statuses}
              onChange={(e) => setFinanceLeadEditsStatuses(e.target.checked)} />
            <span>{t('financeLeadEditsStatuses')}</span>
          </label>
        </div>
      )}
      {tab === 'members' && isMentor && <PendingUsers />}
      {/* Templates are the one settings table students may edit. They hold no
          money and cannot approve or reclassify anything — the people who know
          which fields a part needs are the ones ordering it. Deleting stays
          with mentors: removing a template others are using is the only action
          here that is disruptive and irreversible from the UI. */}
      {tab === 'alerts' ? <AlertSettings />
        : tab === 'templates'
        ? <TemplatesManager canWrite={canPropose} canDelete={isMentor} onChanged={reloadLookups} />
        : <SimpleCrud key={tab} {...cfg} />}
    </div>
  )
}
