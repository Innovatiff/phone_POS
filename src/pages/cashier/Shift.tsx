import React, { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowDownToLine, ArrowUpFromLine, Printer, DoorClosed, Clock, Banknote, CreditCard, Wallet, RotateCcw, Lock, CheckCircle2, AlertTriangle, FileText } from 'lucide-react'
import type { Shift as ShiftT } from '@/lib/types'
import { useDB, useOpenShift } from '@/store/db'
import { hasPerm, useCashierUser, useSession } from '@/store/session'
import { Avatar, Badge, Card, EmptyState, Field, Input, KV, Modal, PageHeader, StatCard, Textarea, toast } from '@/components/ui'
import { CASH_DENOMINATIONS, PAYMENT_LABELS } from '@/lib/pos'
import { ago, cx, fmtDateTime, fmtTime, money, round2 } from '@/lib/utils'
import { openPrint, shiftFigures, shiftReportHTML } from '@/lib/print'
import { parseAmount, requestManagerPin } from './shared'

export default function ShiftPage() {
  const registerId = useSession((s) => s.registerId)!
  const logoutCashier = useSession((s) => s.logoutCashier)
  const db = useDB((s) => s.db)
  const shift = useOpenShift(registerId)
  const navigate = useNavigate()
  const [closed, setClosed] = useState<ShiftT | undefined>()
  const [movement, setMovement] = useState<'in' | 'out' | undefined>()
  const [closing, setClosing] = useState(false)
  const register = db.registers.find((r) => r.id === registerId)

  // the day is done: back to the PIN screen so the next employee can open their shift
  const finish = () => { logoutCashier(); navigate('/cashier') }

  if (closed) return <ClosingSummary shift={closed} onDone={finish} />
  if (!shift) {
    return (
      <div className="max-w-3xl mx-auto">
        <Card><EmptyState icon={<Clock size={22} />} title="No open shift on this register" description="Enter your PIN on the lock screen to open a shift." action={<button className="btn-primary" onClick={finish}><Lock size={15} /> Back to PIN screen</button>} /></Card>
      </div>
    )
  }
  return <OpenShiftPanel shift={shift} onMovement={(t) => setMovement(t)} onClose={() => setClosing(true)} movement={movement} closeMovement={() => setMovement(undefined)} closing={closing} closeClosing={() => setClosing(false)} onClosed={(s) => { setClosing(false); setClosed(s) }} registerName={register?.name ?? registerId} />
}

/** Print the full report of a shift. Returns false when the browser blocked the window. */
function printShiftReport(shift: ShiftT): boolean {
  const db = useDB.getState().db
  const fresh = db.shifts.find((x) => x.id === shift.id) ?? shift
  const reg = db.registers.find((r) => r.id === fresh.registerId)
  return openPrint(`${fresh.status === 'closed' ? 'End of day report' : 'Shift report'} · ${reg?.name ?? ''}`, shiftReportHTML(db, fresh))
}

function OpenShiftPanel({ shift, onMovement, onClose, movement, closeMovement, closing, closeClosing, onClosed, registerName }: {
  shift: ShiftT; onMovement: (t: 'in' | 'out') => void; onClose: () => void; movement?: 'in' | 'out'; closeMovement: () => void; closing: boolean; closeClosing: () => void; onClosed: (s: ShiftT) => void; registerName: string
}) {
  const user = useCashierUser()!
  const db = useDB((s) => s.db)
  const cashMovement = useDB((s) => s.cashMovement)
  const closeShift = useDB((s) => s.closeShift)
  const opener = db.users.find((u) => u.id === shift.userId)
  const txs = useMemo(() => db.transactions.filter((t) => t.shiftId === shift.id), [db.transactions, shift.id])
  const byMethod = useMemo(() => {
    const m: Record<string, number> = {}
    txs.filter((t) => t.status !== 'voided').forEach((t) => t.payments.forEach((p) => { m[p.method] = round2((m[p.method] ?? 0) + p.amount) }))
    return m
  }, [txs])
  const figures = useMemo(() => shiftFigures(db, shift), [db, shift])
  const { cashRefunds, payIns: ins, payOuts: outs, expectedCash: expected, invoiceCash } = figures
  const acctPays = useMemo(() => db.invoices.flatMap((i) => i.payments.filter((p) => p.shiftId === shift.id).map((p) => ({ i, p }))).sort((a, b) => b.p.createdAt.localeCompare(a.p.createdAt)), [db.invoices, shift.id])
  const hourly = useMemo(() => {
    const start = new Date(shift.openedAt).getHours()
    const now = new Date().getHours()
    const arr: number[] = []
    for (let h = start; h <= now; h++) arr.push(txs.filter((t) => t.type === 'sale' && t.status !== 'voided' && new Date(t.createdAt).getHours() === h).reduce((a, t) => a + t.total, 0))
    return arr
  }, [txs, shift.openedAt])

  const printX = () => { if (!printShiftReport(shift)) toast.error('Popup blocked — allow popups to print the report') }

  return (
    <div className="max-w-6xl mx-auto">
      <PageHeader title="Current shift" subtitle={<span className="inline-flex items-center gap-2">{registerName} · opened {fmtTime(shift.openedAt)} ({ago(shift.openedAt)}) by <Avatar name={opener?.name ?? '?'} color={opener?.color} size={18} /> {opener?.name}<Badge tone="green" dot>Open</Badge></span>}
        actions={<>
          <button className="btn-secondary" onClick={() => onMovement('in')}><ArrowDownToLine size={15} /> Cash in</button>
          <button className="btn-secondary" onClick={() => onMovement('out')}><ArrowUpFromLine size={15} /> Cash out</button>
          <button className="btn-secondary" onClick={printX}><Printer size={15} /> Print report</button>
          <button className="btn-danger" onClick={onClose}><DoorClosed size={15} /> Close shift</button>
        </>} />

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        <StatCard label="Sales" value={money(shift.salesTotal)} hint={`${shift.salesCount} transaction${shift.salesCount === 1 ? '' : 's'}`} trend={hourly.length > 1 ? hourly : undefined} color="#2563eb" />
        <StatCard label="Account payments" value={money(shift.invoicePayments ?? 0)} hint={`${shift.invoicePaymentsCount ?? 0} received on invoices`} color="#22c55e" icon={<FileText size={13} />} />
        <StatCard label="Returns to credit" value={money(Math.abs(shift.refundsTotal))} hint={`${shift.refundsCount} return${shift.refundsCount === 1 ? '' : 's'} · no money back`} color="#8b5cf6" icon={<RotateCcw size={13} />} />
        <StatCard label="Expected cash" value={money(expected)} hint={`Float ${money(shift.openingFloat)} + cash taken ${money(round2(shift.cashSales + invoiceCash))}`} icon={<Banknote size={13} />} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mt-4">
        <Card title="Tender breakdown" subtitle="How customers paid this shift">
          <div className="space-y-3">
            <Tender icon={<Banknote size={16} />} color="#22c55e" label="Cash" value={shift.cashSales} total={shift.salesTotal} />
            <Tender icon={<CreditCard size={16} />} color="#2563eb" label="Card" value={shift.cardSales} total={shift.salesTotal} />
            <Tender icon={<Wallet size={16} />} color="#8b5cf6" label="Other (mobile, credit, bank)" value={shift.otherSales} total={shift.salesTotal} />
            <div className="pt-2 border-t border-slate-100 text-xs text-slate-500 space-y-1">
              {Object.entries(byMethod).map(([k, v]) => <div key={k} className="flex justify-between"><span>{PAYMENT_LABELS[k] ?? k}</span><span className={cx('tabular-nums', v < 0 && 'text-red-600')}>{money(v)}</span></div>)}
              {!Object.keys(byMethod).length && <div className="text-slate-400">No payments yet.</div>}
            </div>
          </div>
        </Card>
        <Card title="Cash drawer" subtitle="Expected amount in the drawer right now">
          <div className="text-sm">
            <KV label="Opening float" value={money(shift.openingFloat)} />
            <KV label="Cash sales" value={`+${money(shift.cashSales)}`} />
            <KV label="Cash account payments" value={`+${money(invoiceCash)}`} />
            {cashRefunds !== 0 && <KV label="Cash refunds" value={<span className="text-red-600">{money(cashRefunds)}</span>} />}
            <KV label="Cash in" value={<span className="text-emerald-600">+{money(ins)}</span>} />
            <KV label="Cash out" value={<span className="text-red-600">−{money(outs)}</span>} />
            <div className="flex items-center justify-between pt-3 mt-2 border-t border-slate-100"><span className="font-semibold text-slate-700">Expected in drawer</span><span className="text-2xl font-bold tabular-nums">{money(expected)}</span></div>
          </div>
        </Card>
        <Card title="Cash movements" subtitle={`${shift.cashMovements.length} this shift`} action={<div className="flex gap-1"><button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => onMovement('in')}><ArrowDownToLine size={13} /> In</button><button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => onMovement('out')}><ArrowUpFromLine size={13} /> Out</button></div>}>
          {shift.cashMovements.length === 0 ? <div className="text-sm text-slate-400 py-6 text-center">No cash in/out yet.</div> : (
            <ul className="divide-y divide-slate-100 -mx-1">
              {[...shift.cashMovements].reverse().map((m) => {
                const by = db.users.find((u) => u.id === m.userId)
                return (
                  <li key={m.id} className="flex items-center gap-3 px-1 py-2 text-sm">
                    <div className={cx('w-8 h-8 rounded-lg flex items-center justify-center', m.type === 'in' ? 'bg-emerald-50 text-emerald-600' : 'bg-red-50 text-red-600')}>{m.type === 'in' ? <ArrowDownToLine size={15} /> : <ArrowUpFromLine size={15} />}</div>
                    <div className="min-w-0 flex-1"><div className="font-medium text-slate-800 truncate">{m.reason}</div><div className="text-xs text-slate-400">{fmtTime(m.createdAt)} · {by?.name ?? '—'}</div></div>
                    <div className={cx('font-semibold tabular-nums', m.type === 'in' ? 'text-emerald-600' : 'text-red-600')}>{m.type === 'in' ? '+' : '−'}{money(m.amount)}</div>
                  </li>
                )
              })}
            </ul>
          )}
        </Card>
      </div>

      {acctPays.length > 0 && (
        <Card className="mt-4" title="Account payments this shift" subtitle={`${acctPays.length} received · ${money(shift.invoicePayments ?? 0)}`}>
          <ul className="divide-y divide-slate-100 -mx-1 max-h-60 overflow-y-auto">
            {acctPays.map(({ i, p }) => (
              <li key={p.id} className="flex items-center gap-3 px-1 py-2 text-sm">
                <span className="font-mono text-xs font-semibold text-slate-700 w-24">{p.number}</span>
                <span className="text-xs text-slate-400 w-12">{fmtTime(p.createdAt)}</span>
                <span className="text-slate-600 truncate flex-1">{db.customers.find((c) => c.id === i.customerId)?.name ?? 'Customer'} · {i.number}{p.kind === 'down' ? ' · down payment' : ''}</span>
                <Badge tone="green">{PAYMENT_LABELS[p.method] ?? p.method}</Badge>
                <span className="font-semibold tabular-nums w-24 text-right">{money(p.amount)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="mt-4" title="Transactions this shift" subtitle={`${txs.length} total`}>
        {txs.length === 0 ? <div className="text-sm text-slate-400 py-4 text-center">Nothing yet — go sell something.</div> : (
          <ul className="divide-y divide-slate-100 -mx-1 max-h-72 overflow-y-auto">
            {[...txs].reverse().map((t) => (
              <li key={t.id} className="flex items-center gap-3 px-1 py-2 text-sm">
                <span className="font-mono text-xs font-semibold text-slate-700 w-24">{t.number}</span>
                <span className="text-xs text-slate-400 w-12">{fmtTime(t.createdAt)}</span>
                <span className="text-slate-600 truncate flex-1">{t.lines.map((l) => `${Math.abs(l.qty)}× ${l.name}`).join(', ')}</span>
                <Badge tone={t.type === 'refund' ? 'purple' : t.status === 'voided' ? 'red' : 'green'}>{t.type === 'refund' ? 'Refund' : t.status === 'voided' ? 'Voided' : t.payments.map((p) => PAYMENT_LABELS[p.method] ?? p.method).join('+')}</Badge>
                <span className={cx('font-semibold tabular-nums w-24 text-right', (t.total < 0 || t.status === 'voided') && 'text-red-600', t.status === 'voided' && 'line-through')}>{money(t.total)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <CashMovementModal type={movement} onClose={closeMovement} onSubmit={async (amount, reason) => {
        if (!hasPerm(user, 'cash_drawer')) {
          const m = await requestManagerPin('cash_drawer', 'Cash drawer access', `${movement === 'in' ? 'Cash in' : 'Cash out'} of ${money(amount)}`)
          if (!m) return
        }
        cashMovement(shift.id, movement!, amount, reason, user.id)
        toast.success(`${movement === 'in' ? 'Cash in' : 'Cash out'} of ${money(amount)} recorded`)
        closeMovement()
      }} />
      <CloseShiftModal open={closing} onClose={closeClosing} expected={expected} onSubmit={(count, note, denominations) => {
        const s = closeShift(shift.id, count, user.id, note || undefined, denominations)
        if (!s) { toast.error('Could not close shift'); return }
        // the full report of the day prints as soon as the drawer is counted
        if (printShiftReport(s)) toast.success('Shift closed — printing the report')
        else toast.error('Shift closed. Popup blocked — use "Print report again" to print it.')
        onClosed(s)
      }} />
    </div>
  )
}

function Tender({ icon, color, label, value, total }: { icon: React.ReactNode; color: string; label: string; value: number; total: number }) {
  const pct = total > 0 ? Math.max(0, Math.min(100, (value / total) * 100)) : 0
  return (
    <div>
      <div className="flex items-center justify-between text-sm mb-1">
        <span className="inline-flex items-center gap-2 text-slate-700"><span className="w-7 h-7 rounded-lg flex items-center justify-center" style={{ background: `${color}1a`, color }}>{icon}</span>{label}</span>
        <span className="font-semibold tabular-nums">{money(value)} <span className="text-xs text-slate-400 font-normal">{pct.toFixed(0)}%</span></span>
      </div>
      <div className="h-2 rounded-full bg-slate-100 overflow-hidden"><div className="h-full rounded-full" style={{ width: `${pct}%`, background: color }} /></div>
    </div>
  )
}

function CashMovementModal({ type, onClose, onSubmit }: { type?: 'in' | 'out'; onClose: () => void; onSubmit: (amount: number, reason: string) => Promise<void> }) {
  const user = useCashierUser()!
  const settings = useDB((s) => s.db.settings)
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const open = !!type
  React.useEffect(() => { if (open) { setAmount(''); setReason('') } }, [open])
  const submit = async () => {
    const n = parseAmount(amount)
    if (n <= 0) { toast.error('Enter an amount'); return }
    if (!reason.trim()) { toast.error('A reason is required'); return }
    setBusy(true)
    await onSubmit(round2(n), reason.trim())
    setBusy(false)
  }
  const presets = type === 'in' ? ['Change from safe', 'Float top-up', 'Petty cash return'] : ['Bank drop', 'Supplier payment', 'Petty cash']
  return (
    <Modal open={open} onClose={onClose} size="sm" title={type === 'in' ? 'Cash in' : 'Cash out'} subtitle={type === 'in' ? 'Add cash to the drawer' : 'Take cash out of the drawer'}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className={type === 'in' ? 'btn-success' : 'btn-danger'} disabled={busy} onClick={submit}>{type === 'in' ? <ArrowDownToLine size={15} /> : <ArrowUpFromLine size={15} />} Record {type === 'in' ? 'cash in' : 'cash out'}</button></>}>
      <div className="space-y-3 pb-2">
        <Field label="Amount">
          <div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400">{settings.currencySymbol}</span><Input autoFocus type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className="pl-7 h-12 text-xl font-bold tabular-nums" onKeyDown={(e) => { if (e.key === 'Enter') submit() }} /></div>
        </Field>
        <div className="flex gap-2">{[20, 50, 100, 200].map((v) => <button key={v} type="button" className="btn-secondary flex-1 !px-2" onClick={() => setAmount(String(v))}>{money(v)}</button>)}</div>
        <Field label="Reason" required><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={presets[0]} /></Field>
        <div className="flex flex-wrap gap-1.5">{presets.map((p) => <button key={p} type="button" className="badge bg-slate-100 text-slate-600 hover:bg-slate-200" onClick={() => setReason(p)}>{p}</button>)}</div>
        {!hasPerm(user, 'cash_drawer') && <div className="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">You don't have cash drawer access — a manager PIN will be requested.</div>}
      </div>
    </Modal>
  )
}

function CloseShiftModal({ open, onClose, expected, onSubmit }: { open: boolean; onClose: () => void; expected: number; onSubmit: (count: number, note: string, denominations: Record<string, number>) => void }) {
  const settings = useDB((s) => s.db.settings)
  const [counts, setCounts] = useState<Record<string, string>>({})
  const [note, setNote] = useState('')
  React.useEffect(() => { if (open) { setCounts({}); setNote('') } }, [open])
  const qty = (d: number) => Math.max(0, parseInt(counts[String(d)] ?? '0', 10) || 0)
  const counted = round2(CASH_DENOMINATIONS.reduce((a, d) => a + d * qty(d), 0))
  const variance = round2(counted - expected)
  const bump = (d: number, delta: number) => setCounts((c) => ({ ...c, [String(d)]: String(Math.max(0, (parseInt(c[String(d)] ?? '0', 10) || 0) + delta)) }))
  const touched = Object.values(counts).some((v) => v !== '')
  const submit = () => {
    if (!touched) { toast.error('Count the drawer: enter how many of each note and coin'); return }
    const denominations: Record<string, number> = {}
    CASH_DENOMINATIONS.forEach((d) => { if (qty(d) > 0) denominations[String(d)] = qty(d) })
    onSubmit(counted, note.trim(), denominations)
  }
  const row = (d: number) => {
    const n = qty(d)
    return (
      <div key={d} className="flex items-center gap-2 text-sm">
        <span className="w-14 font-semibold text-slate-700 tabular-nums">{d >= 1 ? `${settings.currencySymbol}${d}` : `${Math.round(d * 100)}¢`}</span>
        <button type="button" className="w-8 h-8 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 text-base leading-none" onClick={() => bump(d, -1)} aria-label={`One less ${d}`}>−</button>
        <input type="number" min={0} inputMode="numeric" value={counts[String(d)] ?? ''} onChange={(e) => setCounts({ ...counts, [String(d)]: e.target.value.replace(/[^0-9]/g, '') })} placeholder="0" aria-label={`Count of ${d}`} className="input !w-16 !px-2 !py-1.5 text-center tabular-nums" />
        <button type="button" className="w-8 h-8 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 text-base leading-none" onClick={() => bump(d, 1)} aria-label={`One more ${d}`}>+</button>
        <span className="ml-auto text-slate-500 tabular-nums text-xs">{n > 0 ? money(d * n) : ''}</span>
      </div>
    )
  }
  return (
    <Modal open={open} onClose={onClose} size="lg" title="Close shift" subtitle="Count the drawer by denomination. The full report of the day prints when you close."
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-danger" onClick={submit}><DoorClosed size={15} /> Close shift &amp; print report</button></>}>
      <div className="grid grid-cols-1 md:grid-cols-[1fr_240px] gap-5 pb-2">
        <div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
            <div><div className="label">Notes</div><div className="flex flex-col gap-1.5">{CASH_DENOMINATIONS.filter((d) => d >= 5).map(row)}</div></div>
            <div><div className="label">Coins</div><div className="flex flex-col gap-1.5">{CASH_DENOMINATIONS.filter((d) => d < 5).map(row)}</div></div>
          </div>
          <Field label="Closing note (optional)" className="mt-4"><Textarea value={note} onChange={(e) => setNote(e.target.value)} className="min-h-[56px]" placeholder="e.g. $20 short — customer disputed change" /></Field>
        </div>
        <div className="rounded-2xl bg-slate-50 border border-slate-100 p-4 text-sm self-start">
          <KV label="Expected" value={money(expected)} />
          <KV label="Counted" value={<span className="text-lg font-bold">{money(counted)}</span>} />
          <div className={cx('mt-3 rounded-xl px-3 py-3 text-center', Math.abs(variance) < 0.005 ? 'bg-emerald-50 text-emerald-700' : Math.abs(variance) >= 5 ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700')}>
            <div className="text-[11px] font-semibold uppercase tracking-wider">Variance</div>
            <div className="text-2xl font-bold tabular-nums">{variance > 0 ? '+' : ''}{money(variance)}</div>
            <div className="text-xs mt-0.5">{Math.abs(variance) < 0.005 ? 'Drawer balances' : variance > 0 ? 'Surplus' : 'Shortage'}</div>
          </div>
        </div>
      </div>
    </Modal>
  )
}

function ClosingSummary({ shift, onDone }: { shift: ShiftT; onDone: () => void }) {
  const db = useDB((s) => s.db)
  const reg = db.registers.find((r) => r.id === shift.registerId)
  const diff = shift.difference ?? 0
  const ok = Math.abs(diff) < 5
  const den = shift.closingDenominations ?? {}
  const rows = CASH_DENOMINATIONS.filter((d) => (den[String(d)] ?? 0) > 0)
  return (
    <div className="max-w-2xl mx-auto fade-up">
      <Card>
        <div className="flex flex-col items-center text-center">
          <div className={cx('w-16 h-16 rounded-full flex items-center justify-center', ok ? 'bg-emerald-100 text-emerald-600' : 'bg-amber-100 text-amber-600')}>{ok ? <CheckCircle2 size={34} /> : <AlertTriangle size={34} />}</div>
          <div className="text-2xl font-bold text-slate-900 mt-4">Shift closed</div>
          <div className="text-sm text-slate-500 mt-1">{reg?.name} · {fmtDateTime(shift.openedAt)} → {fmtDateTime(shift.closedAt)}</div>
        </div>
        <div className="grid grid-cols-2 gap-x-8 mt-6 text-sm">
          <KV label="Sales" value={`${shift.salesCount} · ${money(shift.salesTotal)}`} />
          <KV label="Account payments" value={`${shift.invoicePaymentsCount ?? 0} · ${money(shift.invoicePayments ?? 0)}`} />
          <KV label="Cash sales" value={money(shift.cashSales)} />
          <KV label="Card sales" value={money(shift.cardSales)} />
          <KV label="Returns to store credit" value={`${shift.refundsCount} · ${money(Math.abs(shift.refundsTotal))}`} />
          <KV label="Opening float" value={money(shift.openingFloat)} />
          <KV label="Expected cash" value={money(shift.expectedCash ?? 0)} />
          <KV label="Counted" value={money(shift.closingCount ?? 0)} />
        </div>
        {rows.length > 0 && (
          <div className="mt-4 rounded-xl border border-slate-100 p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-2">Cash count</div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-1 text-sm">
              {rows.map((d) => <div key={d} className="flex justify-between tabular-nums"><span className="text-slate-500">{den[String(d)]} × {money(d)}</span><span className="font-medium text-slate-800">{money(round2(d * (den[String(d)] ?? 0)))}</span></div>)}
            </div>
          </div>
        )}
        <div className={cx('mt-4 rounded-xl px-4 py-3 flex items-center justify-between', Math.abs(diff) < 0.005 ? 'bg-emerald-50 text-emerald-700' : ok ? 'bg-amber-50 text-amber-700' : 'bg-red-50 text-red-700')}>
          <span className="font-medium">Variance</span><span className="text-2xl font-bold tabular-nums">{diff > 0 ? '+' : ''}{money(diff)}</span>
        </div>
        {shift.notes && <div className="mt-3 text-xs text-slate-500">Note: {shift.notes}</div>}
        <div className="mt-6 flex justify-center gap-2">
          <button className="btn-secondary h-11 px-5" onClick={() => { if (!printShiftReport(shift)) toast.error('Popup blocked — allow popups to print the report') }}><Printer size={16} /> Print report again</button>
          <button className="btn-primary h-11 px-6" onClick={onDone}><Lock size={16} /> Done</button>
        </div>
      </Card>
    </div>
  )
}
