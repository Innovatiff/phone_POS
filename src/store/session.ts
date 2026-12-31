import { create } from 'zustand'
import type { ID, Permission, User } from '@/lib/types'
import { useDB } from './db'
import { nowISO } from '@/lib/utils'

const KEY = 'phoneman.pos.session'
/** Which register this computer is. Set once by an admin and kept until an admin changes it. */
const DEVICE_KEY = 'phoneman.pos.device'

interface DeviceBinding { registerId: ID; boundAt: string; boundBy: ID }

function loadDevice(): DeviceBinding | undefined {
  try {
    const raw = localStorage.getItem(DEVICE_KEY)
    const d = raw ? (JSON.parse(raw) as DeviceBinding) : undefined
    return d && d.registerId ? d : undefined
  } catch {
    return undefined
  }
}

interface SessionState {
  adminUserId?: ID
  cashierUserId?: ID
  registerId?: ID
  loginAdmin: (email: string, password: string) => { ok: boolean; message?: string }
  logoutAdmin: () => void
  /** Check admin credentials without signing in to the admin console (used to set up a register). */
  checkAdmin: (email: string, password: string) => { ok: boolean; message?: string; user?: User }
  /** Make this computer a specific register. Only an admin does this. */
  bindDevice: (registerId: ID, adminId: ID) => void
  unbindDevice: (adminId: ID) => void
  /** Enter the register with an employee PIN: opens a new shift or unlocks the employee's own shift. */
  loginCashier: (pin: string) => { ok: boolean; message?: string; user?: User }
  /** Lock the screen. The shift stays open and only its owner can come back in. */
  lockCashier: () => void
  logoutCashier: () => void
  /** `managerOnly`: the PIN must belong to a manager or the owner, whatever permissions an employee has. */
  verifyPin: (pin: string, need?: Permission, managerOnly?: boolean) => User | undefined
}

function loadSession(): Partial<SessionState> {
  let s: Partial<SessionState> = {}
  try {
    const raw = sessionStorage.getItem(KEY)
    s = raw ? JSON.parse(raw) : {}
  } catch { /* ignore */ }
  return { adminUserId: s.adminUserId, cashierUserId: s.cashierUserId, registerId: loadDevice()?.registerId }
}

function save(s: Partial<SessionState>) {
  try { sessionStorage.setItem(KEY, JSON.stringify({ adminUserId: s.adminUserId, cashierUserId: s.cashierUserId })) } catch { /* ignore */ }
}

export const useSession = create<SessionState>((set, get) => ({
  ...loadSession(),
  loginAdmin: (email, password) => {
    const { db, mutate } = useDB.getState()
    const u = db.users.find((x) => x.email.toLowerCase() === email.trim().toLowerCase() && (x.role === 'admin' || x.role === 'manager'))
    if (!u) return { ok: false, message: 'No admin or manager account with that email' }
    if (!u.active) return { ok: false, message: 'This account is deactivated' }
    if ((u.password ?? '') !== password) return { ok: false, message: 'Incorrect password' }
    mutate((d) => {
      const uu = d.users.find((x) => x.id === u.id)!
      uu.lastLoginAt = nowISO()
      d.activity.push({ id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, userId: u.id, userName: u.name, action: 'auth.admin_login', entity: 'user', entityId: u.id, description: `${u.name} signed in to the admin console`, severity: 'info', createdAt: nowISO() })
    })
    set({ adminUserId: u.id })
    save(get())
    return { ok: true }
  },
  logoutAdmin: () => {
    const id = get().adminUserId
    if (id) useDB.getState().log({ userId: id, action: 'auth.admin_logout', entity: 'user', entityId: id, description: 'Signed out of the admin console', severity: 'info' })
    set({ adminUserId: undefined })
    save(get())
  },
  checkAdmin: (email, password) => {
    const u = useDB.getState().db.users.find((x) => x.email.toLowerCase() === email.trim().toLowerCase() && (x.role === 'admin' || x.role === 'manager'))
    if (!u) return { ok: false, message: 'No admin account with that email' }
    if (!u.active) return { ok: false, message: 'This account is deactivated' }
    if ((u.password ?? '') !== password) return { ok: false, message: 'Incorrect password' }
    if (u.role !== 'admin' && !u.permissions.includes('settings')) return { ok: false, message: 'Only an admin can set up a register' }
    return { ok: true, user: u }
  },
  bindDevice: (registerId, adminId) => {
    const { db, log } = useDB.getState()
    const reg = db.registers.find((r) => r.id === registerId)
    try { localStorage.setItem(DEVICE_KEY, JSON.stringify({ registerId, boundAt: nowISO(), boundBy: adminId } satisfies DeviceBinding)) } catch { /* ignore */ }
    log({ userId: adminId, action: 'register.device_setup', entity: 'register', entityId: registerId, description: `Set up a computer as ${reg?.name ?? registerId}`, severity: 'info', registerId })
    set({ registerId, cashierUserId: undefined })
    save(get())
  },
  unbindDevice: (adminId) => {
    const registerId = get().registerId
    try { localStorage.removeItem(DEVICE_KEY) } catch { /* ignore */ }
    if (registerId) useDB.getState().log({ userId: adminId, action: 'register.device_removed', entity: 'register', entityId: registerId, description: 'Removed the register assignment from a computer', severity: 'warning', registerId })
    set({ registerId: undefined, cashierUserId: undefined })
    save(get())
  },
  loginCashier: (pin) => {
    const { db, mutate } = useDB.getState()
    const registerId = get().registerId
    const register = db.registers.find((r) => r.id === registerId && r.active)
    if (!register) return { ok: false, message: 'This computer is not set up as a register yet' }
    const u = db.users.find((x) => x.pin === pin)
    if (!u) return { ok: false, message: 'Invalid PIN' }
    if (!u.active) return { ok: false, message: 'This account is deactivated. Ask a manager.' }
    if (!u.permissions.includes('sell') && u.role === 'cashier') return { ok: false, message: 'This account cannot sell' }
    const shift = db.shifts.find((x) => x.registerId === register.id && x.status === 'open')
    if (shift && shift.userId !== u.id) {
      // a locked register belongs to whoever opened the shift: nobody else gets in
      const owner = db.users.find((x) => x.id === shift.userId)
      mutate((d) => { d.activity.push({ id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, userId: u.id, userName: u.name, action: 'register.unlock_denied', entity: 'shift', entityId: shift.id, description: `${u.name} tried to enter ${register.name} during ${owner?.name ?? 'another employee'}'s shift`, severity: 'warning', registerId: register.id, createdAt: nowISO() }) })
      return { ok: false, message: `Locked. Only ${owner?.name.split(' ')[0] ?? 'the shift owner'} can open this register.` }
    }
    if (!shift) {
      const elsewhere = db.shifts.find((x) => x.userId === u.id && x.status === 'open')
      if (elsewhere) return { ok: false, message: `You already have an open shift on ${db.registers.find((r) => r.id === elsewhere.registerId)?.name ?? 'another register'}. Close it first.` }
    }
    mutate((d) => {
      const uu = d.users.find((x) => x.id === u.id)!
      uu.lastLoginAt = nowISO()
      d.activity.push({ id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, userId: u.id, userName: u.name, action: shift ? 'register.unlocked' : 'auth.cashier_login', entity: 'user', entityId: u.id, description: shift ? `${u.name} unlocked ${register.name}` : `${u.name} signed in on ${register.name}`, severity: 'info', registerId: register.id, createdAt: nowISO() })
    })
    set({ cashierUserId: u.id })
    save(get())
    return { ok: true, user: u }
  },
  lockCashier: () => {
    const id = get().cashierUserId
    const registerId = get().registerId
    if (id) useDB.getState().log({ userId: id, action: 'register.locked', entity: 'user', entityId: id, description: `Locked ${useDB.getState().db.registers.find((r) => r.id === registerId)?.name ?? 'the register'}`, severity: 'info', registerId })
    set({ cashierUserId: undefined })
    save(get())
  },
  logoutCashier: () => {
    const id = get().cashierUserId
    if (id) useDB.getState().log({ userId: id, action: 'auth.cashier_logout', entity: 'user', entityId: id, description: 'Signed out of the cashier portal', severity: 'info', registerId: get().registerId })
    set({ cashierUserId: undefined })
    save(get())
  },
  verifyPin: (pin, need, managerOnly) => {
    const u = useDB.getState().db.users.find((x) => x.pin === pin && x.active)
    if (!u) return undefined
    if (managerOnly && u.role !== 'admin' && u.role !== 'manager') return undefined
    if (need && u.role !== 'admin' && !u.permissions.includes(need)) return undefined
    return u
  },
}))

export function useAdminUser(): User | undefined {
  const id = useSession((s) => s.adminUserId)
  return useDB((s) => s.db.users.find((u) => u.id === id))
}
export function useCashierUser(): User | undefined {
  const id = useSession((s) => s.cashierUserId)
  return useDB((s) => s.db.users.find((u) => u.id === id))
}
export function hasPerm(u: User | undefined, p: Permission): boolean {
  if (!u) return false
  if (u.role === 'admin') return true
  return u.permissions.includes(p)
}
