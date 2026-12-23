import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { Smartphone, Monitor, Lock, PauseCircle, Receipt as ReceiptIcon, Clock, Wrench, Plus, ScanBarcode, Users, DoorOpen, Download, ShieldCheck, CheckCircle2, Settings2 } from 'lucide-react'
import type { RepairStatus, Register, User } from '@/lib/types'
import { useDB, useOpenShift } from '@/store/db'
import { useCashierUser, useSession } from '@/store/session'
import { Avatar, Badge, Card, EmptyState, Field, Input, Modal, PageHeader, Select, Textarea, statusTone, toast } from '@/components/ui'
import { ago, cx, fmtDateTime, fmtTime, money, titleCase } from '@/lib/utils'
import { Keypad, ManagerPinHost, PinDots, parseAmount, shake } from './shared'
import { SaveStatus } from '@/components/SaveStatus'
import Sell from './Sell'
import CashierTransactions from './CashierTransactions'
import CashierCustomers from './CashierCustomers'
import ShiftPage from './Shift'

export default function CashierApp() {
  const user = useCashierUser()
  const registerId = useSession((s) => s.registerId)
  const lock = useSession((s) => s.lockCashier)
  const register = useDB((s) => s.db.registers.find((r) => r.id === registerId && r.active))
  const shift = useOpenShift(registerId)
  const location = useLocation()
  const [changing, setChanging] = useState(false)
  // someone else's shift is open on this register (e.g. an admin force-closed and it was reopened): lock out
  const foreign = !!user && !!shift && shift.userId !== user.id
  useEffect(() => { if (foreign) lock() }, [foreign, lock])

  if (!register || changing) return <DeviceSetup current={register} onDone={() => setChanging(false)} onCancel={register ? () => setChanging(false) : undefined} />
  if (!user || foreign) return <LockScreen register={register} onChangeRegister={() => setChanging(true)} />
  // The shift page may render after a shift was just closed (to show the closing summary)
  if (!shift && !location.pathname.startsWith('/cashier/shift')) return <OpenShiftScreen register={register} />
  return <Layout />
}

function Brand({ sub }: { sub: string }) {
  const settings = useDB((s) => s.db.settings)
  return (
    <NavLink to="/" className="flex items-center gap-3">
      <div className="w-11 h-11 rounded-xl bg-brand-600 flex items-center justify-center shadow-lg shadow-brand-600/30"><Smartphone size={22} /></div>
      <div>
        <div className="text-lg font-bold leading-tight">{settings.storeName} POS</div>
        <div className="text-xs text-slate-400">{sub}</div>
      </div>
    </NavLink>
  )
}

// ─── Register setup (once per computer, by an admin) ─────────────────────────
interface InstallPrompt extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }
let installEvent: InstallPrompt | undefined
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e as InstallPrompt; window.dispatchEvent(new Event('pos-installable')) })
}

function DeviceSetup({ current, onDone, onCancel }: { current?: Register; onDone: () => void; onCancel?: () => void }) {
  const db = useDB((s) => s.db)
  const demo = db.demo !== false
  const checkAdmin = useSession((s) => s.checkAdmin)
  const bindDevice = useSession((s) => s.bindDevice)
  const [admin, setAdmin] = useState<User | undefined>()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [picked, setPicked] = useState<string>(current?.id ?? '')
  const [canInstall, setCanInstall] = useState(!!installEvent)
  useEffect(() => { const on = () => setCanInstall(true); window.addEventListener('pos-installable', on); return () => window.removeEventListener('pos-installable', on) }, [])
  const registers = db.registers.filter((r) => r.active)

  const signIn = (e: React.FormEvent) => {
    e.preventDefault()
    const r = checkAdmin(email, password)
    if (!r.ok || !r.user) { setError(r.message ?? 'Could not sign in'); return }
    setError(''); setAdmin(r.user)
  }
  const confirm = () => {
    const reg = registers.find((r) => r.id === picked)
    if (!reg || !admin) { setError('Choose which register this computer is'); return }
    bindDevice(reg.id, admin.id)
    toast.success(`This computer is now ${reg.name}`)
    onDone()
  }
  const install = async () => {
    if (!installEvent) return
    await installEvent.prompt()
    installEvent = undefined
    setCanInstall(false)
  }

  return (
    <div className="min-h-full bg-navy-900 text-white flex flex-col">
      <header className="flex items-center justify-between px-6 md:px-10 py-6">
        <Brand sub="Register setup" />
        {canInstall && <button className="rounded-lg bg-white/10 hover:bg-white/20 px-3.5 py-2 text-sm font-medium inline-flex items-center gap-2" onClick={install}><Download size={15} /> Install the app</button>}
      </header>
      <main className="flex-1 flex flex-col items-center justify-center px-6 pb-12">
        <div className="w-full max-w-md rounded-3xl bg-white text-slate-900 p-7 shadow-2xl fade-up">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-brand-50 text-brand-600 flex items-center justify-center"><Monitor size={22} /></div>
            <div>
              <div className="text-xl font-bold tracking-tight">{current ? 'Change this register' : 'Set up this register'}</div>
              <div className="text-sm text-slate-500">{admin ? 'Choose which register this computer is' : 'An admin signs in once on each computer'}</div>
            </div>
          </div>

          {!admin ? (
            <form onSubmit={signIn} className="mt-6 flex flex-col gap-3">
              <Field label="Admin email"><Input autoFocus type="email" autoComplete="username" value={email} onChange={(e) => { setEmail(e.target.value); setError('') }} placeholder="owner@store.com" /></Field>
              <Field label="Password"><Input type="password" autoComplete="current-password" value={password} onChange={(e) => { setPassword(e.target.value); setError('') }} /></Field>
              {error && <div className="text-sm text-red-600">{error}</div>}
              <button type="submit" className="btn-primary h-11 mt-1" disabled={!email || !password}><ShieldCheck size={16} /> Continue</button>
              {onCancel && <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>}
              {demo && <div className="text-[11px] text-slate-400 font-mono text-center mt-1">Demo admin: admin@phoneman.store / admin123</div>}
            </form>
          ) : (
            <div className="mt-6 flex flex-col gap-3">
              <div className="flex flex-col gap-2 max-h-72 overflow-y-auto">
                {registers.map((r) => {
                  const s = db.shifts.find((x) => x.registerId === r.id && x.status === 'open')
                  const by = s ? db.users.find((u) => u.id === s.userId) : undefined
                  return (
                    <button key={r.id} type="button" onClick={() => { setPicked(r.id); setError('') }} className={cx('flex items-center gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors', picked === r.id ? 'border-brand-600 bg-brand-50 ring-2 ring-brand-500/20' : 'border-slate-200 hover:bg-slate-50')}>
                      <div className="w-10 h-10 rounded-lg flex items-center justify-center text-white shrink-0" style={{ background: r.color }}><Monitor size={18} /></div>
                      <div className="flex-1 min-w-0">
                        <div className="font-semibold text-slate-900">{r.name}{current?.id === r.id && <span className="text-xs font-normal text-slate-400"> · this computer now</span>}</div>
                        <div className="text-xs text-slate-500 truncate">{r.location || 'No location'}{s ? ` · shift open (${by?.name ?? 'employee'})` : ''}</div>
                      </div>
                      {picked === r.id && <CheckCircle2 size={20} className="text-brand-600 shrink-0" />}
                    </button>
                  )
                })}
                {!registers.length && <div className="text-sm text-slate-500 rounded-xl bg-slate-50 p-4">No registers yet. Add one in Admin → Registers &amp; Shifts, then come back.</div>}
              </div>
              {error && <div className="text-sm text-red-600">{error}</div>}
              <button className="btn-primary h-11" disabled={!picked} onClick={confirm}><CheckCircle2 size={16} /> Use this computer as {registers.find((r) => r.id === picked)?.name ?? 'a register'}</button>
              {onCancel && <button className="btn-ghost" onClick={onCancel}>Cancel</button>}
              <div className="text-xs text-slate-400 text-center">Signed in as {admin.name}. Employees will only need their 4-digit PIN.</div>
            </div>
          )}
        </div>
        {!canInstall && <div className="mt-6 text-xs text-slate-500 max-w-md text-center">To keep the POS as an app on this computer, open the browser menu and choose <b className="text-slate-300">Install</b> or <b className="text-slate-300">Add to desktop</b>.</div>}
      </main>
    </div>
  )
}

// ─── Lock screen: employee PIN opens a shift or unlocks their own ────────────
function LockScreen({ register, onChangeRegister }: { register: Register; onChangeRegister: () => void }) {
  const users = useDB((s) => s.db.users)
  const demo = useDB((s) => s.db.demo !== false)
  const shift = useOpenShift(register.id)
  const login = useSession((s) => s.loginCashier)
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const boxRef = useRef<HTMLDivElement>(null)
  const owner = shift ? users.find((u) => u.id === shift.userId) : undefined

  const submit = (p: string) => {
    const r = login(p)
    if (!r.ok) {
      setError(r.message ?? 'Invalid PIN')
      shake(boxRef.current)
      setPin('')
      return
    }
    toast.success(shift ? `Welcome back, ${r.user?.name.split(' ')[0]}` : `Hi ${r.user?.name.split(' ')[0]}`)
  }
  useEffect(() => {
    if (pin.length !== 4) return
    const t = window.setTimeout(() => submit(pin), 120)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pin])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) { setError(''); setPin((p) => (p.length < 4 ? p + e.key : p)) }
      else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1))
      else if (e.key === 'Escape') setPin('')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="min-h-full bg-navy-900 text-white flex flex-col">
      <header className="flex items-center justify-between px-6 md:px-10 py-6">
        <Brand sub="Cashier portal" />
        <div className="flex items-center gap-4">
          <span className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-white" style={{ background: register.color }}><Monitor size={13} /> {register.name}</span>
          <LiveClock className="hidden sm:block text-sm text-slate-400 tabular-nums" />
        </div>
      </header>
      <main className="flex-1 flex flex-col items-center justify-center px-6 pb-10">
        <div ref={boxRef} className="w-full max-w-sm rounded-3xl bg-white/5 border border-white/10 p-8 fade-up">
          <div className="text-center">
            {owner ? (
              <>
                <div className="flex justify-center"><div className="relative"><Avatar name={owner.name} color={owner.color} size={64} className="ring-4 ring-white/10" /><span className="absolute -bottom-1 -right-1 w-7 h-7 rounded-full bg-amber-500 text-white flex items-center justify-center ring-4 ring-navy-900"><Lock size={13} /></span></div></div>
                <div className="text-2xl font-bold tracking-tight mt-4">Register locked</div>
                <div className="text-sm text-slate-400 mt-1">{owner.name} is on shift since {fmtTime(shift!.openedAt)}. Only their PIN unlocks it.</div>
              </>
            ) : (
              <>
                <div className="flex justify-center"><div className="w-16 h-16 rounded-full bg-white/10 flex items-center justify-center"><DoorOpen size={28} /></div></div>
                <div className="text-2xl font-bold tracking-tight mt-4">Enter your PIN</div>
                <div className="text-sm text-slate-400 mt-1">Your 4-digit employee PIN opens your shift on {register.name}</div>
              </>
            )}
          </div>
          <div className="mt-7"><PinDots length={pin.length} variant="dark" /></div>
          <div className={cx('text-center text-xs mt-3 min-h-[16px]', error ? 'text-red-400 font-medium' : 'text-slate-500')} role="status">{error || ' '}</div>
          <Keypad className="mt-4" variant="dark" size="lg" onKey={(k) => { setError(''); setPin((p) => (p.length < 4 ? p + k : p)) }} onBackspace={() => setPin((p) => p.slice(0, -1))} onClear={() => setPin('')} />
        </div>
        {owner && <div className="mt-5 text-xs text-slate-500 max-w-sm text-center">If {owner.name.split(' ')[0]} cannot come back, an admin can close this shift from Admin → Registers &amp; Shifts.</div>}
      </main>
      <footer className="flex flex-col items-center gap-2 pb-6">
        <div className="text-[11px] text-slate-500 font-mono">{demo ? 'Demo PINs: 1111 / 2222 / 3333 / 9999 (manager)' : 'Forgot your PIN? Ask the owner or a manager to reset it under Staff.'}</div>
        <button className="text-[11px] text-slate-500 hover:text-slate-300 inline-flex items-center gap-1.5" onClick={onChangeRegister}><Settings2 size={12} /> Change register (admin only)</button>
      </footer>
    </div>
  )
}

function LiveClock({ className, withDate }: { className?: string; withDate?: boolean }) {
  const [now, setNow] = useState(new Date())
  useEffect(() => { const t = window.setInterval(() => setNow(new Date()), 1000); return () => window.clearInterval(t) }, [])
  return <span className={className}>{withDate && <span className="opacity-70 mr-2">{now.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</span>}{now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
}

// ─── Open shift: count the float and start the day ───────────────────────────
function OpenShiftScreen({ register }: { register: Register }) {
  const user = useCashierUser()!
  const settings = useDB((s) => s.db.settings)
  const openShift = useDB((s) => s.openShift)
  const logout = useSession((s) => s.logoutCashier)
  const [float, setFloat] = useState(String(settings.openingFloatDefault))
  const [note, setNote] = useState('')
  const open = () => {
    const amount = parseAmount(float)
    openShift(register.id, user.id, amount, note.trim() || undefined)
    toast.success(`${register.name} opened with ${money(amount)} float`)
  }
  return (
    <div className="min-h-full bg-navy-900 text-white flex flex-col">
      <header className="flex items-center justify-between px-6 md:px-10 py-6">
        <Brand sub="Cashier portal" />
        <span className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-white" style={{ background: register.color }}><Monitor size={13} /> {register.name}</span>
      </header>
      <main className="flex-1 flex flex-col items-center justify-center px-6 pb-12">
        <div className="w-full max-w-md rounded-3xl bg-white text-slate-900 p-7 shadow-2xl fade-up">
          <div className="flex items-center gap-3">
            <Avatar name={user.name} color={user.color} size={46} />
            <div>
              <div className="text-xl font-bold tracking-tight">Open your shift</div>
              <div className="text-sm text-slate-500">{user.name} · {register.name}</div>
            </div>
          </div>
          <div className="mt-6 space-y-4">
            <Field label="Opening float" hint="Count the cash in the drawer before you start">
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400">{settings.currencySymbol}</span>
                <Input autoFocus type="number" min={0} step="0.01" value={float} onChange={(e) => setFloat(e.target.value)} className="pl-7 h-12 text-xl font-bold tabular-nums" onKeyDown={(e) => { if (e.key === 'Enter') open() }} />
              </div>
            </Field>
            <div className="flex gap-2">
              {[100, 200, 300].map((v) => (
                <button key={v} type="button" className={cx('flex-1 rounded-lg border py-2 text-sm font-semibold transition-colors', parseAmount(float) === v ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 hover:bg-slate-50 text-slate-700')} onClick={() => setFloat(String(v))}>{money(v)}</button>
              ))}
            </div>
            <Field label="Note (optional)"><Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Float counted with the manager" className="min-h-[60px]" /></Field>
            <button className="btn-primary h-12 w-full text-base" onClick={open}><DoorOpen size={18} /> Open shift</button>
            <button className="btn-ghost w-full" onClick={logout}>Not you? Go back</button>
          </div>
        </div>
      </main>
    </div>
  )
}

// ─── Main layout ─────────────────────────────────────────────────────────────
const TABS = [
  { to: '/cashier', label: 'Sell', icon: ScanBarcode, end: true },
  { to: '/cashier/transactions', label: 'Transactions', icon: ReceiptIcon },
  { to: '/cashier/customers', label: 'Customers & Invoices', icon: Users },
  { to: '/cashier/shift', label: 'Shift', icon: Clock },
  { to: '/cashier/repairs', label: 'Repairs', icon: Wrench },
]

function Layout() {
  const user = useCashierUser()!
  const registerId = useSession((s) => s.registerId)!
  const lock = useSession((s) => s.lockCashier)
  const settings = useDB((s) => s.db.settings)
  const register = useDB((s) => s.db.registers.find((r) => r.id === registerId))!
  const shift = useOpenShift(registerId)
  const heldCount = useDB((s) => s.db.carts.filter((c) => c.heldAt).length)
  const navigate = useNavigate()

  // Lock for a break: the shift stays open and only this employee's PIN gets back in
  const lockNow = () => { lock(); navigate('/cashier'); toast.info('Register locked. Enter your PIN to come back.') }

  return (
    <div className="h-full flex flex-col bg-[#f4f6fa] overflow-hidden">
      <header className="bg-white border-b border-slate-200 h-14 px-3 md:px-5 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-brand-600 text-white flex items-center justify-center shrink-0"><Smartphone size={16} /></div>
          <div className="font-bold text-slate-900 truncate hidden sm:block">{settings.storeName}</div>
          <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold text-white shrink-0" style={{ background: register.color }}><Monitor size={12} /> {register.name}</span>
          <div className="hidden md:flex items-center gap-2 pl-3 border-l border-slate-200 min-w-0">
            <Avatar name={user.name} color={user.color} size={28} />
            <div className="min-w-0">
              <div className="text-sm font-medium text-slate-800 leading-tight truncate">{user.name}</div>
              <div className="text-[11px] text-slate-400 leading-tight">{shift ? <>Shift since {fmtTime(shift.openedAt)} · {ago(shift.openedAt).replace(' ago', '')}</> : 'No open shift'}</div>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <SaveStatus compact className="mr-1" />
          <LiveClock className="hidden lg:block text-sm font-medium text-slate-600 tabular-nums mr-2" withDate />
          <button className="btn-ghost !px-2.5 relative" title="Held sales" onClick={() => navigate('/cashier?held=1')}>
            <PauseCircle size={16} /><span className="hidden xl:inline">Held</span>
            {heldCount > 0 && <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] rounded-full bg-amber-500 text-white text-[10px] font-bold flex items-center justify-center px-1">{heldCount}</span>}
          </button>
          <button className="btn-ghost !px-2.5" onClick={() => navigate('/cashier/transactions')}><ReceiptIcon size={16} /><span className="hidden xl:inline">Transactions</span></button>
          <button className="btn-ghost !px-2.5" onClick={() => navigate('/cashier/shift')}><Clock size={16} /><span className="hidden xl:inline">Shift</span></button>
          <button className="btn-secondary !px-2.5 ml-1" onClick={lockNow} title="Lock the screen for a break. Your shift stays open."><Lock size={15} /><span className="hidden sm:inline">Lock</span></button>
        </div>
      </header>
      <nav className="bg-white border-b border-slate-200 px-3 md:px-5 flex items-center gap-1 h-11 shrink-0 overflow-x-auto">
        {TABS.map((t) => (
          <NavLink key={t.to} to={t.to} end={t.end} className={({ isActive }) => cx('inline-flex items-center gap-1.5 px-3.5 h-full text-sm font-medium border-b-2 -mb-px whitespace-nowrap transition-colors', isActive ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800')}>
            <t.icon size={15} /> {t.label}
          </NavLink>
        ))}
      </nav>
      <main className="flex-1 min-h-0 overflow-hidden">
        <Routes>
          <Route index element={<Sell />} />
          <Route path="transactions" element={<Scroll><CashierTransactions /></Scroll>} />
          <Route path="customers" element={<Scroll><CashierCustomers /></Scroll>} />
          <Route path="shift" element={<Scroll><ShiftPage /></Scroll>} />
          <Route path="repairs" element={<Scroll><CashierRepairs /></Scroll>} />
          <Route path="*" element={<Navigate to="/cashier" replace />} />
        </Routes>
      </main>
      <ManagerPinHost />
    </div>
  )
}

function Scroll({ children }: { children: React.ReactNode }) {
  return <div className="h-full overflow-y-auto p-4 md:p-6">{children}</div>
}

// ─── Repairs (light) ─────────────────────────────────────────────────────────
const OPEN_STATUSES: RepairStatus[] = ['received', 'diagnosing', 'waiting_parts', 'in_progress', 'ready']

function CashierRepairs() {
  const user = useCashierUser()!
  const db = useDB((s) => s.db)
  const setRepairStatus = useDB((s) => s.setRepairStatus)
  const upsertRepair = useDB((s) => s.upsertRepair)
  const [showDone, setShowDone] = useState(false)
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState({ customerId: '', device: '', imei: '', issue: '', estimate: '', deposit: '' })
  const repairs = useMemo(() => [...db.repairs].filter((r) => showDone || OPEN_STATUSES.includes(r.status)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [db.repairs, showDone])
  const custName = (id: string) => db.customers.find((c) => c.id === id)?.name ?? 'Walk-in'

  const create = () => {
    if (!form.device.trim() || !form.issue.trim()) { toast.error('Device and issue are required'); return }
    const t = upsertRepair({ customerId: form.customerId || undefined, device: form.device.trim(), imei: form.imei.trim() || undefined, issue: form.issue.trim(), estimate: parseAmount(form.estimate), deposit: parseAmount(form.deposit), technicianId: user.id }, user.id)
    toast.success(`Ticket ${t.number} opened`)
    setCreating(false)
    setForm({ customerId: '', device: '', imei: '', issue: '', estimate: '', deposit: '' })
  }

  return (
    <div className="max-w-6xl mx-auto">
      <PageHeader title="Repairs" subtitle="Tickets at the repair desk. Mark them ready or collected when the customer picks up." actions={<><button className="btn-secondary" onClick={() => setShowDone((v) => !v)}>{showDone ? 'Hide' : 'Show'} collected</button><button className="btn-primary" onClick={() => setCreating(true)}><Plus size={15} /> New ticket</button></>} />
      {!repairs.length ? (
        <Card><EmptyState icon={<Wrench size={22} />} title="No open repair tickets" description="Create a ticket when a customer drops off a device." action={<button className="btn-primary" onClick={() => setCreating(true)}><Plus size={15} /> New ticket</button>} /></Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {repairs.map((r) => (
            <Card key={r.id} className="flex flex-col gap-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-mono text-xs text-slate-400">{r.number}</div>
                  <div className="font-semibold text-slate-900">{r.device}</div>
                  <div className="text-xs text-slate-500">{custName(r.customerId)}{r.imei ? ` · IMEI ${r.imei}` : ''}</div>
                </div>
                <Badge tone={statusTone(r.status)}>{titleCase(r.status)}</Badge>
              </div>
              <div className="text-sm text-slate-600 line-clamp-2">{r.issue}</div>
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Est. <b className="text-slate-800">{money(r.estimate)}</b>{r.deposit > 0 && <> · Deposit {money(r.deposit)}</>}</span>
                <span>{ago(r.updatedAt)}</span>
              </div>
              <div className="flex gap-2 pt-1">
                {r.status !== 'ready' && r.status !== 'collected' && r.status !== 'cancelled' && <button className="btn-secondary flex-1" onClick={() => { setRepairStatus(r.id, 'ready', user.id); toast.success(`${r.number} marked ready`) }}>Mark ready</button>}
                {r.status === 'ready' && <button className="btn-success flex-1" onClick={() => { setRepairStatus(r.id, 'collected', user.id); toast.success(`${r.number} collected`) }}>Collected · {money(Math.max(0, r.estimate - r.deposit))}</button>}
                {r.status === 'collected' && <span className="text-xs text-emerald-600 font-medium">Collected {fmtDateTime(r.updatedAt)}</span>}
              </div>
            </Card>
          ))}
        </div>
      )}
      <Modal open={creating} onClose={() => setCreating(false)} title="New repair ticket" size="md" footer={<><button className="btn-secondary" onClick={() => setCreating(false)}>Cancel</button><button className="btn-primary" onClick={create}>Create ticket</button></>}>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-2">
          <Field label="Customer" className="sm:col-span-2">
            <Select value={form.customerId} onChange={(e) => setForm({ ...form, customerId: e.target.value })}>
              <option value="">Walk-in customer</option>
              {db.customers.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.phone}</option>)}
            </Select>
          </Field>
          <Field label="Device" required><Input autoFocus value={form.device} onChange={(e) => setForm({ ...form, device: e.target.value })} placeholder="iPhone 13 128GB" /></Field>
          <Field label="IMEI / serial"><Input value={form.imei} onChange={(e) => setForm({ ...form, imei: e.target.value })} className="font-mono" /></Field>
          <Field label="Issue" required className="sm:col-span-2"><Textarea value={form.issue} onChange={(e) => setForm({ ...form, issue: e.target.value })} placeholder="Cracked screen, touch not responding" /></Field>
          <Field label="Estimate"><Input type="number" min={0} step="0.01" value={form.estimate} onChange={(e) => setForm({ ...form, estimate: e.target.value })} /></Field>
          <Field label="Deposit taken"><Input type="number" min={0} step="0.01" value={form.deposit} onChange={(e) => setForm({ ...form, deposit: e.target.value })} /></Field>
        </div>
      </Modal>
    </div>
  )
}

