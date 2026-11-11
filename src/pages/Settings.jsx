import { useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useSeason } from '../context/SeasonContext'
import { useI18n } from '../lib/i18n'
import { useLookups } from '../lib/useLookups'
import SimpleCrud from '../components/SimpleCrud'
import TemplatesManager from '../components/TemplatesManager'
import AlertSettings from '../components/AlertSettings'
import PendingUsers from '../components/PendingUsers'

export default function Settings() {
  const { t } = useI18n()
  const { isMentor, canPropose } = useAuth()
  const { refresh: refreshSeasons } = useSeason()
  // Accounts, categories, sources, vendors, priority levels and templates all
  // live in the shared lookups cache, which loads ONCE per sign-in. Editing any
  // of them here without refreshing that cache means the new row does not
  // appear in the transaction or shopping forms until a full page reload —
  // which looks exactly like "I added it and it isn't there".
  const { reload: reloadLookups } = useLookups()
  const [tab, setTab] = useState('seasons')

  const tabs = ['seasons', 'accounts', 'sources', 'categories', 'vendors', 'paymentMethods', 'templates', 'priorityLevels', 'shoppingFilters', 'members', 'alerts']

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
      table: 'income_sources', orderBy: 'name', canWrite: isMentor,
      onChanged: reloadLookups,
      fields: [
        { key: 'name', label: t('name'), type: 'text', required: true },
        { key: 'type', label: t('type'), type: 'select', default: 'sponsor', options: [
          { value: 'sponsor', label: 'Sponsor' }, { value: 'city', label: 'City' }, { value: 'grant', label: 'Grant' },
          { value: 'fundraiser', label: 'Fundraiser' }, { value: 'dues', label: 'Dues' }, { value: 'other', label: 'Other' },
        ] },
        { key: 'contact', label: t('contact'), type: 'text' },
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
      ],
    },
    vendors: {
      table: 'vendors', orderBy: 'name', canWrite: isMentor,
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
      ],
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
    shoppingFilters: {
      // Alphabetical, with no display-order field — the same call made for
      // payment methods: a handful of named things do not need arranging by
      // hand, and a number whose only job is to decide which comes first is a
      // question to answer for no gain. The `rank` column exists and is unused.
      //
      // `payload` is deliberately NOT a field here. It is written from the
      // shopping list, where the filters can actually be set and seen, and
      // hand-editing a JSON document in a settings form is a way to produce a
      // filter that silently matches nothing. SimpleCrud sends only the
      // fields it is given, so the payload survives a rename untouched.
      table: 'shopping_filters', orderBy: 'name', canWrite: isMentor,
      onChanged: reloadLookups, hint: t('shoppingFiltersHint'),
      fields: [
        { key: 'name', label: t('name'), type: 'text', required: true },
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
      {/* Not on the templates tab: a student CAN edit there, and telling them
          to ask a mentor for something they are allowed to do would send them
          away from a job they can finish themselves. */}
      {!isMentor && tab !== 'templates' && (
        <p style={{ color: 'var(--text-faint)', fontSize: 13 }}>{t('contactMentor')}</p>
      )}
      {!isMentor && tab === 'templates' && canPropose && (
        <p style={{ color: 'var(--text-faint)', fontSize: 13 }}>{t('templatesStudentHint')}</p>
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
