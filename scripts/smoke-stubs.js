// Minimal stand-ins for everything Shopping.jsx pulls in that needs a server
// or a provider. Only enough to let the component mount.
import React from 'react'
const ok = (data) => Promise.resolve({ data, error: null })
const qb = (rows = []) => {
  const o = {}
  const self = () => o
  for (const m of ['select','order','neq','in','is','gte','lte','not','or','limit','range','filter','contains','overlaps'])
    o[m] = self
  o.eq = (col, val) => { CALLS.push({ op: o.__op || 'select', col, val }); return o }
  o.then = (res, rej) => ok(rows).then(res, rej)
  o.insert = () => ({ select: () => ({ single: () => ok(rows[0] || {}) }), then: (r) => ok(rows).then(r) })
  o.update = () => { o.__op = 'update'; return o }
  o.delete = () => { o.__op = 'delete'; return o }
  o.maybeSingle = () => ok(rows[0] || null)
  o.single = () => ok(rows[0] || null)
  return o
}
export const TABLES = {}
// Records what the page actually sent, so a test can assert the column a
// delete or update addressed rather than trusting that it looked right.
export const CALLS = []
export const supabase = {
  from: (t) => qb(TABLES[t] || []),
  rpc: () => ok([]),
  channel: () => ({ on: function () { return this }, subscribe: function () { return this }, unsubscribe() {} }),
  removeChannel: () => {},
  storage: { from: () => ({ upload: () => ok(null), getPublicUrl: () => ({ data: { publicUrl: '' } }) }) },
  auth: { getSession: () => ok({ session: null }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) },
}
export const withTimeout = (p) => p
export const useAuth = () => ({ session: { user: { id: 'u1' } }, isParent: false, isMentor: true, isFinanceLead: false, role: 'mentor', canAddShopping: true, canChangeStatus: true, canDeleteAnyShopping: true, canTransact: true })
export const useSeason = () => ({ activeId: 's1', active: { id: 's1', name: '2026', budgets_locked: false }, refresh: () => {} })
export const useTeamScope = () => ({ scopes: ['frc','ftc'], all: true, has: () => true, matches: () => true, label: () => '' })
export const TeamScopeBadge = () => null
export const useToast = () => ({ error: () => {}, success: () => {}, info: () => {} })
export const useRefreshOnReturn = () => {}
export const exportShopping = () => {}
export const TeamScopePicker = () => null
export const TeamScopeChips = () => null
export const SCOPE_COLOR = { frc: '#1f6feb', ftc: '#d97706', both: '#64748b' }
export const SCOPES = ['frc', 'ftc']
