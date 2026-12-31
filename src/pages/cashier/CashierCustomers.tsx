// Customers & Invoices: the register's invoicing desk.
// Customers with a phone or tablet on account pay bi-weekly; every invoice and payment can be printed.
import React, { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Search, UserPlus, Pencil, ScanBarcode, Wallet, Phone, Mail, Users, FileText, FilePlus2, HandCoins, Printer, AlertTriangle, CalendarClock, ChevronRight, RotateCcw,
} from 'lucide-react'
import type { Customer, Invoice, InvoicePayment } from '@/lib/types'
import { useDB, useOpenShift } from '@/store/db'
import { hasPerm, useCashierUser, useSession } from '@/store/session'
import { Avatar, Badge, Card, DataTable, EmptyState, Field, Input, Modal, PageHeader, Segmented, StatCard, Tabs, Textarea, Toggle, toast, type Column } from '@/components/ui'
import { PAYMENT_LABELS } from '@/lib/pos'
import { FREQUENCY_LABELS, NO_ACCOUNT, accountMap, invoiceDue, invoiceState, isoDay, type AccountSummary } from '@/lib/invoices'
import { cx, fmtDate, fmtDateTime, money } from '@/lib/utils'
import {
  CustomerFormModal, InvoiceDrawer, InvoiceFormModal, InvoiceStateBadge, PaymentModal, PlaceLine, dayLabel, printCreditSlip, printInvoice, printPayment, printStatement, useAccountTotals, type Actor,
} from '@/components/invoicing'
import { requestManagerOnlyPin, requestManagerPin } from './shared'

type Tab = 'customers' | 'invoices' | 'payments' | 'due'
type CFilter = 'all' | 'owing' | 'overdue' | 'credit'
type IFilter = 'open' | 'overdue' | 'paid' | 'void' | 'all'

/** Rows drawn at once: with thousands of customers the rest is reached by searching. */
const LIST_LIMIT = 80
const DUE_LIMIT = 100

export default function CashierCustomers() {
  const user = useCashierUser()!
  const registerId = useSession((s) => s.registerId)!
  const db = useDB((s) => s.db)
  const shift = useOpenShift(registerId)
  const setCartCustomer = useDB((s) => s.setCartCustomer)
  const getActiveCart = useDB((s) => s.getActiveCart)
  const navigate = useNavigate()
  const actor: Actor = { userId: user.id, registerId }
  const totals = useAccountTotals()

  const [tab, setTab] = useState<Tab>('customers')
  const [q, setQ] = useState('')
  const [cFilter, setCFilter] = useState<CFilter>('all')
  const [iFilter, setIFilter] = useState<IFilter>('open')
  const [selectedId, setSelectedId] = useState<string | undefined>()
  const [editing, setEditing] = useState<Partial<Customer> | undefined>()
  const [invoiceFor, setInvoiceFor] = useState<string | undefined>() // customer id, '' = choose in the form
  const [payFor, setPayFor] = useState<{ customerId?: string; invoiceId?: string } | undefined>()
  const [docId, setDocId] = useState<string | undefined>()
  const [creditFor, setCreditFor] = useState<string | undefined>()

  const today = isoDay()
  const accounts = useMemo(() => accountMap(db.invoices, today), [db.invoices, today])
  const customerById = useMemo(() => new Map(db.customers.map((c) => [c.id, c] as const)), [db.customers])

  const customers = useMemo(() => {
    const n = q.trim().toLowerCase()
    const digits = n.replace(/\D/g, '')
    let list = db.customers
    if (n) list = list.filter((c) => c.name.toLowerCase().includes(n) || (digits.length > 2 && c.phone.replace(/\D/g, '').includes(digits)) || (c.email ?? '').toLowerCase().includes(n) || (c.farm ?? '').toLowerCase().includes(n) || (c.address ?? '').toLowerCase().includes(n) || c.tags.some((t) => t.toLowerCase().includes(n)))
    if (cFilter === 'owing') list = list.filter((c) => (accounts.get(c.id)?.balance ?? 0) > 0)
    if (cFilter === 'overdue') list = list.filter((c) => accounts.get(c.id)?.state === 'overdue')
    if (cFilter === 'credit') list = list.filter((c) => c.storeCredit > 0)
    const rank = (c: Customer) => { const st = accounts.get(c.id)?.state; return st === 'overdue' ? 0 : st === 'due' ? 1 : st === 'current' ? 2 : 3 }
    return [...list].sort((a, b) => rank(a) - rank(b) || (b.lastVisitAt ?? b.createdAt).localeCompare(a.lastVisitAt ?? a.createdAt))
  }, [db.customers, q, cFilter, accounts])
  const selected = selectedId ? customerById.get(selectedId) : undefined

  const startSale = (c: Customer) => {
    getActiveCart(registerId, user.id)
    setCartCustomer(registerId, c.id)
    navigate('/cashier')
  }
  const openCustomer = (id: string) => { setSelectedId(id); setTab('customers') }
  const authorizeVoid = async (inv: Invoice) => {
    if (hasPerm(user, 'void')) return true
    return !!(await requestManagerPin('void', 'Void approval', `Void invoice ${inv.number} (${money(inv.total)})`))
  }

  // flat lists for the Invoices and Payments tabs
  const invoiceRows = useMemo(() => {
    const n = q.trim().toLowerCase()
    return db.invoices.filter((i) => {
      const st = invoiceState(i, today)
      if (iFilter === 'open' && i.status !== 'open') return false
      if (iFilter === 'overdue' && st !== 'overdue') return false
      if (iFilter === 'paid' && i.status !== 'paid') return false
      if (iFilter === 'void' && i.status !== 'void') return false
      if (!n) return true
      const c = db.customers.find((x) => x.id === i.customerId)
      return i.number.toLowerCase().includes(n) || (c?.name ?? '').toLowerCase().includes(n) || i.items.some((x) => x.description.toLowerCase().includes(n) || (x.serial ?? '').includes(n))
    }).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }, [db.invoices, db.customers, q, iFilter, today])
  const paymentRows = useMemo(() => {
    const n = q.trim().toLowerCase()
    return db.invoices.flatMap((i) => i.payments.map((p) => ({ id: p.id, p, i, c: customerById.get(i.customerId) })))
      .filter((r) => !n || r.p.number.toLowerCase().includes(n) || r.i.number.toLowerCase().includes(n) || (r.c?.name ?? '').toLowerCase().includes(n))
      .sort((a, b) => b.p.createdAt.localeCompare(a.p.createdAt))
  }, [db.invoices, customerById, q])
  const dueRows = useMemo(() => db.customers.map((c) => ({ c, a: accounts.get(c.id)! })).filter((r) => r.a && r.a.dueNow > 0.005).sort((x, y) => y.a.overdueAmount - x.a.overdueAmount || y.a.dueNow - x.a.dueNow), [db.customers, accounts])

  const invoiceCols: Column<Invoice>[] = [
    { key: 'number', header: 'Invoice', render: (i) => <span className="font-mono text-xs font-bold text-slate-800">{i.number}</span>, sortValue: (i) => i.number },
    { key: 'date', header: 'Date', render: (i) => <span className="text-slate-500 text-xs">{fmtDate(i.createdAt)}</span>, sortValue: (i) => i.createdAt },
    { key: 'customer', header: 'Customer', render: (i) => <span className="font-medium text-slate-900">{db.customers.find((c) => c.id === i.customerId)?.name ?? '—'}</span>, sortValue: (i) => db.customers.find((c) => c.id === i.customerId)?.name ?? '' },
    { key: 'item', header: 'Item', render: (i) => <span className="text-slate-600 text-xs">{i.items.map((x) => x.description).join(', ')}</span> },
    { key: 'total', header: 'Total', align: 'right', render: (i) => <span className="tabular-nums">{money(i.total)}</span>, sortValue: (i) => i.total },
    { key: 'balance', header: 'Balance', align: 'right', render: (i) => <span className={cx('tabular-nums font-semibold', i.status === 'open' ? 'text-slate-900' : 'text-slate-400')}>{money(i.status === 'void' ? 0 : i.balance)}</span>, sortValue: (i) => i.balance },
    { key: 'next', header: 'Next payment', render: (i) => { const d = invoiceDue(i, today); return d.next ? <span className="text-xs text-slate-600 tabular-nums">{money(d.overdueAmount > 0 ? d.dueNow : d.nextAmount)} · {dayLabel(d.next.dueAt, 'MMM d')}</span> : <span className="text-slate-300">—</span> }, sortValue: (i) => invoiceDue(i, today).next?.dueAt ?? '9999' },
    { key: 'status', header: 'Status', render: (i) => <InvoiceStateBadge inv={i} /> },
    { key: 'act', header: '', align: 'right', render: (i) => <span className="inline-flex gap-1">{i.status === 'open' && <button className="btn-success !py-1 !px-2 text-xs" onClick={(e) => { e.stopPropagation(); setPayFor({ invoiceId: i.id }) }}><HandCoins size={13} /> Pay</button>}<button className="btn-ghost !py-1 !px-2" onClick={(e) => { e.stopPropagation(); printInvoice(i.id) }} title="Print invoice" aria-label={`Print ${i.number}`}><Printer size={14} /></button></span> },
  ]
  type PayRow = { id: string; p: InvoicePayment; i: Invoice; c?: Customer }
  const paymentCols: Column<PayRow>[] = [
    { key: 'number', header: 'Receipt', render: (r) => <span className="font-mono text-xs font-bold text-slate-800">{r.p.number}</span>, sortValue: (r) => r.p.number },
    { key: 'date', header: 'Date', render: (r) => <span className="text-slate-500 text-xs">{fmtDateTime(r.p.createdAt)}</span>, sortValue: (r) => r.p.createdAt },
    { key: 'customer', header: 'Customer', render: (r) => <span className="font-medium text-slate-900">{r.c?.name ?? '—'}</span>, sortValue: (r) => r.c?.name ?? '' },
    { key: 'invoice', header: 'Invoice', render: (r) => <span className="font-mono text-xs text-slate-600">{r.i.number}</span> },
    { key: 'method', header: 'Paid with', render: (r) => <span className="text-xs text-slate-600">{PAYMENT_LABELS[r.p.method] ?? r.p.method}{r.p.kind === 'down' ? ' · down' : ''}</span> },
    { key: 'by', header: 'Received by', render: (r) => <span className="text-xs text-slate-500">{db.users.find((u) => u.id === r.p.userId)?.name ?? '—'}</span> },
    { key: 'amount', header: 'Amount', align: 'right', render: (r) => <span className="tabular-nums font-semibold">{money(r.p.amount)}</span>, sortValue: (r) => r.p.amount },
    { key: 'act', header: '', align: 'right', render: (r) => <button className="btn-ghost !py-1 !px-2" onClick={(e) => { e.stopPropagation(); printPayment(r.i.id, r.p.id) }} title="Print receipt" aria-label={`Print receipt ${r.p.number}`}><Printer size={14} /></button> },
  ]

  return (
    <div className="max-w-7xl mx-auto">
      <PageHeader title="Customers & Invoices" subtitle="Phones and tablets on account, payments and store credit"
        actions={<>
          <button className="btn-secondary" onClick={() => setEditing({})}><UserPlus size={15} /> New customer</button>
          <button className="btn-secondary" onClick={() => setInvoiceFor(selected && tab === 'customers' ? selected.id : '')}><FilePlus2 size={15} /> New invoice</button>
          <button className="btn-success" onClick={() => setPayFor(selected && tab === 'customers' && (accounts.get(selected.id)?.open.length ?? 0) > 0 ? { customerId: selected.id } : {})}><HandCoins size={15} /> Receive payment</button>
        </>} />

      <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
        <StatCard label="Owed on accounts" value={money(totals.owed)} hint={`${totals.openCount} open invoice${totals.openCount === 1 ? '' : 's'} · ${totals.accounts} customer${totals.accounts === 1 ? '' : 's'}`} icon={<FileText size={13} />} color="#2563eb" onClick={() => { setTab('invoices'); setIFilter('open') }} />
        <StatCard label="Past due" value={money(totals.overdue)} hint={totals.overdueCustomers ? `${totals.overdueCustomers} customer${totals.overdueCustomers === 1 ? '' : 's'} behind` : 'Everyone is up to date'} icon={<AlertTriangle size={13} />} color={totals.overdue > 0 ? '#ef4444' : '#22c55e'} onClick={() => setTab('due')} />
        <StatCard label="Collected this shift" value={money(shift?.invoicePayments ?? 0)} hint={`${shift?.invoicePaymentsCount ?? 0} payment${(shift?.invoicePaymentsCount ?? 0) === 1 ? '' : 's'} received`} icon={<HandCoins size={13} />} color="#22c55e" onClick={() => setTab('payments')} />
        <StatCard label="Store credit held" value={money(totals.credit)} hint={`${totals.creditCustomers} customer${totals.creditCustomers === 1 ? '' : 's'} · returns are credited, not refunded`} icon={<Wallet size={13} />} color="#8b5cf6" onClick={() => { setTab('customers'); setCFilter('credit') }} />
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Tabs value={tab} onChange={setTab} tabs={[
          { value: 'customers', label: 'Customers', count: db.customers.length },
          { value: 'invoices', label: 'Invoices', count: db.invoices.filter((i) => i.status === 'open').length },
          { value: 'payments', label: 'Payments' },
          { value: 'due', label: 'Due & past due', count: dueRows.length },
        ]} />
      </div>

      {tab !== 'due' && (
        <div className="flex flex-wrap items-center gap-3 mb-3">
          <div className="relative w-full max-w-sm"><Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tab === 'customers' ? 'Search name, phone, farm or address' : tab === 'invoices' ? 'Search invoice, customer, device or IMEI' : 'Search receipt, invoice or customer'} aria-label="Search" className="input pl-9" /></div>
          {tab === 'customers' && <Segmented value={cFilter} onChange={setCFilter} options={[{ value: 'all', label: 'All' }, { value: 'owing', label: 'On account' }, { value: 'overdue', label: 'Past due' }, { value: 'credit', label: 'With credit' }]} />}
          {tab === 'invoices' && <Segmented value={iFilter} onChange={setIFilter} options={[{ value: 'open', label: 'Open' }, { value: 'overdue', label: 'Past due' }, { value: 'paid', label: 'Paid' }, { value: 'void', label: 'Void' }, { value: 'all', label: 'All' }]} />}
        </div>
      )}

      {tab === 'customers' && (
        <div className="grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-4 items-start">
          <Card padded={false} className="overflow-hidden">
            <ul className="divide-y divide-slate-100 max-h-[calc(100vh-330px)] min-h-[240px] overflow-y-auto">
              {customers.slice(0, LIST_LIMIT).map((c) => {
                const a = accounts.get(c.id)
                return (
                  <li key={c.id}>
                    <button onClick={() => setSelectedId(c.id)} className={cx('w-full text-left px-3.5 py-2.5 flex items-center gap-3 transition-colors', selectedId === c.id ? 'bg-brand-50' : 'hover:bg-slate-50')}>
                      <Avatar name={c.name} color="#7c3aed" size={34} />
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold text-slate-900 truncate">{c.name}</div>
                        <div className="text-xs text-slate-500 truncate">{c.phone || 'No phone'}{c.farm ? ` · ${c.farm}` : c.address ? ` · ${c.address}` : ''}</div>
                      </div>
                      <div className="text-right shrink-0">
                        {a && a.balance > 0 ? <div className={cx('text-sm font-bold tabular-nums', a.state === 'overdue' ? 'text-red-600' : 'text-slate-900')}>{money(a.balance)}</div> : null}
                        {a?.state === 'overdue' ? <div className="text-[10px] font-semibold uppercase tracking-wide text-red-600">Past due</div> : a?.state === 'due' ? <div className="text-[10px] font-semibold uppercase tracking-wide text-amber-600">Due today</div> : a && a.balance > 0 ? <div className="text-[10px] text-slate-400">owed</div> : null}
                        {c.storeCredit > 0 && <div className="text-[11px] font-medium text-emerald-600 tabular-nums">{money(c.storeCredit)} credit</div>}
                      </div>
                    </button>
                  </li>
                )
              })}
              {customers.length > LIST_LIMIT && <li className="px-3.5 py-3 text-xs text-slate-500 text-center bg-slate-50">Showing {LIST_LIMIT} of {customers.length.toLocaleString()} customers. Search by name, phone or farm to find the others.</li>}
              {!customers.length && <li className="p-6"><EmptyState icon={<Users size={22} />} title="No customers found" description="Try a different search or add the customer." action={<button className="btn-primary" onClick={() => setEditing({ name: /\d/.test(q) ? '' : q, phone: /\d/.test(q) ? q : '' })}><UserPlus size={15} /> New customer</button>} /></li>}
            </ul>
          </Card>

          {selected ? (
            <AccountPanel customer={selected} account={accounts.get(selected.id) ?? NO_ACCOUNT} onEdit={() => setEditing(selected)} onSell={() => startSale(selected)} onInvoice={() => setInvoiceFor(selected.id)}
              onPay={(invoiceId) => setPayFor({ customerId: selected.id, invoiceId })} onOpen={setDocId} onCredit={() => setCreditFor(selected.id)} />
          ) : (
            <Card><EmptyState icon={<FileText size={22} />} title="Select a customer" description="Their account opens here: what they owe, when the next payment is due, store credit, invoices and payment receipts." action={<div className="flex gap-2 justify-center"><button className="btn-secondary" onClick={() => setEditing({})}><UserPlus size={15} /> New customer</button><button className="btn-primary" onClick={() => setInvoiceFor('')}><FilePlus2 size={15} /> New invoice</button></div>} /></Card>
          )}
        </div>
      )}

      {tab === 'invoices' && (
        <Card padded={false}><div className="px-2 py-2">
          <DataTable rows={invoiceRows} columns={invoiceCols} pageSize={15} onRowClick={(i) => setDocId(i.id)} empty={<EmptyState icon={<FileText size={22} />} title="No invoices here" description="Create an invoice when a customer takes a phone or tablet on payments." action={<button className="btn-primary" onClick={() => setInvoiceFor('')}><FilePlus2 size={15} /> New invoice</button>} />} />
        </div></Card>
      )}

      {tab === 'payments' && (
        <Card padded={false}><div className="px-2 py-2">
          <DataTable rows={paymentRows} columns={paymentCols} pageSize={15} onRowClick={(r) => setDocId(r.i.id)} empty={<EmptyState icon={<HandCoins size={22} />} title="No payments yet" description="Payments received on invoices are listed here, each with a printable receipt." />} />
        </div></Card>
      )}

      {tab === 'due' && (
        <Card padded={false} title={undefined}>
          {!dueRows.length ? <div className="p-6"><EmptyState icon={<CalendarClock size={22} />} title="Nothing is due today" description="Customers appear here on the day their bi-weekly payment is due, and stay until it is paid." /></div> : (
            <ul className="divide-y divide-slate-100">
              {dueRows.slice(0, DUE_LIMIT).map(({ c, a }) => (
                <li key={c.id} className="px-4 py-3 flex items-center gap-3 flex-wrap">
                  <Avatar name={c.name} color="#7c3aed" size={36} />
                  <button className="min-w-0 flex-1 text-left" onClick={() => openCustomer(c.id)}>
                    <div className="font-semibold text-slate-900 truncate">{c.name}</div>
                    <div className="text-xs text-slate-500 truncate">{c.phone || 'No phone'}{c.farm ? ` · ${c.farm}` : c.address ? ` · ${c.address}` : ''} · {a.open.length} invoice{a.open.length === 1 ? '' : 's'}</div>
                  </button>
                  <div className="text-right">
                    <div className={cx('font-bold tabular-nums', a.overdueAmount > 0 ? 'text-red-600' : 'text-amber-600')}>{money(a.dueNow)}</div>
                    <div className="text-[11px] text-slate-500">{a.overdueAmount > 0 ? `${money(a.overdueAmount)} past due` : 'due today'} · balance {money(a.balance)}</div>
                  </div>
                  <button className="btn-success" onClick={() => setPayFor({ customerId: c.id })}><HandCoins size={15} /> Receive payment</button>
                </li>
              ))}
            {dueRows.length > DUE_LIMIT && <li className="px-4 py-3 text-xs text-slate-500 text-center bg-slate-50">Showing the {DUE_LIMIT} most overdue of {dueRows.length.toLocaleString()} customers with a payment due. Find anyone else in the Customers tab.</li>}
            </ul>
          )}
        </Card>
      )}

      <CustomerFormModal value={editing} userId={user.id} allowPlan onClose={() => setEditing(undefined)} onSaved={(c, plan) => { setEditing(undefined); setQ(''); setCFilter('all'); openCustomer(c.id); if (plan) setInvoiceFor(c.id) }} />
      <InvoiceFormModal open={invoiceFor !== undefined} customerId={invoiceFor || undefined} actor={actor} onClose={() => setInvoiceFor(undefined)} onCreated={(inv) => { setInvoiceFor(undefined); openCustomer(inv.customerId) }} />
      {creditFor && customerById.get(creditFor) && <StoreCreditModal customer={customerById.get(creditFor)!} userId={user.id} registerId={registerId} shiftId={shift?.id} onClose={() => setCreditFor(undefined)} />}
      <PaymentModal open={!!payFor} customerId={payFor?.customerId} invoiceId={payFor?.invoiceId} actor={actor} onClose={() => setPayFor(undefined)} onPaid={(inv) => { setPayFor(undefined); if (tab === 'customers' || tab === 'due') openCustomer(inv.customerId) }} />
      <InvoiceDrawer invoiceId={docId} actor={actor} onClose={() => setDocId(undefined)} onPay={(inv) => { setDocId(undefined); setPayFor({ invoiceId: inv.id }) }} authorizeVoid={authorizeVoid} />
    </div>
  )
}

// ─── Store credit added by hand ─────────────────────────────────────────────
// For a return that has no sale to refund in this system (bought before the switch, no receipt, goodwill).
// A manager or the owner approves every one with their own PIN; it is logged and listed on the day report.
function StoreCreditModal({ customer, userId, registerId, shiftId, onClose }: { customer: Customer; userId: string; registerId: string; shiftId?: string; onClose: () => void }) {
  const adjustStoreCredit = useDB((s) => s.adjustStoreCredit)
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [slip, setSlip] = useState(true)
  const [busy, setBusy] = useState(false)
  const value = Math.round((Number(amount) || 0) * 100) / 100
  const submit = async () => {
    if (value <= 0) { toast.error('Enter an amount greater than zero'); return }
    if (!reason.trim()) { toast.error('A reason is required'); return }
    setBusy(true)
    const manager = await requestManagerOnlyPin('Store credit approval', `Add ${money(value)} store credit for ${customer.name}`)
    if (!manager) { setBusy(false); return }
    const before = customer.storeCredit
    const res = adjustStoreCredit(customer.id, value, reason.trim(), userId, { approvedBy: manager.id, registerId, shiftId })
    setBusy(false)
    if (!res.ok) { toast.error(res.message ?? 'Store credit was not added'); return }
    toast.success(`${money(value)} store credit added for ${customer.name} · approved by ${manager.name}`)
    if (slip) printCreditSlip({ customerId: customer.id, amount: value, before, after: res.balance ?? before + value, reason: reason.trim(), userId, approvedBy: manager.id, createdAt: new Date().toISOString() })
    onClose()
  }
  return (
    <Modal open onClose={onClose} size="sm" title="Add store credit" subtitle={`${customer.name} · has ${money(customer.storeCredit)} now`}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-success" disabled={busy || value <= 0} onClick={submit}><Wallet size={15} /> Add {money(value)}</button></>}>
      <div className="flex flex-col gap-3 pb-2">
        <Field label="Amount" required><Input type="number" min={0} step="0.01" inputMode="decimal" autoFocus value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" className="h-11 text-lg font-semibold" aria-label="Store credit amount" /></Field>
        <div className="flex gap-2 flex-wrap">{[10, 20, 50, 100].map((v) => <button key={v} className="btn-secondary !py-1 !px-2.5 text-xs" onClick={() => setAmount(String(v))}>{money(v)}</button>)}</div>
        <Field label="Reason" required><Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Returned a phone bought before the new system, no receipt, goodwill…" className="min-h-[64px]" aria-label="Reason for the store credit" /></Field>
        {value > 0 && <div className="text-sm rounded-lg bg-emerald-50 text-emerald-800 px-3 py-2">Store credit after: <b>{money(customer.storeCredit + value)}</b></div>}
        <Toggle checked={slip} onChange={setSlip} label={<span className="text-sm">Print a slip for the customer</span>} />
        <div className="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">A manager or the owner enters their PIN to approve. It is saved in the activity log and printed on the end of day report.</div>
      </div>
    </Modal>
  )
}

// ─── One customer's account ─────────────────────────────────────────────────
function AccountPanel({ customer, account, onEdit, onSell, onInvoice, onPay, onOpen, onCredit }: {
  customer: Customer; account: AccountSummary; onEdit: () => void; onSell: () => void; onInvoice: () => void; onPay: (invoiceId?: string) => void; onOpen: (invoiceId: string) => void; onCredit: () => void
}) {
  const db = useDB((s) => s.db)
  const [section, setSection] = useState<'payments' | 'closed' | 'purchases'>('payments')
  const all = useMemo(() => db.invoices.filter((i) => i.customerId === customer.id), [db.invoices, customer.id])
  const payments = useMemo(() => all.flatMap((i) => i.payments.map((p) => ({ i, p }))).sort((a, b) => b.p.createdAt.localeCompare(a.p.createdAt)), [all])
  const closed = all.filter((i) => i.status !== 'open').sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const purchases = useMemo(() => db.transactions.filter((t) => t.customerId === customer.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 12), [db.transactions, customer.id])
  const paidOnAccount = payments.reduce((a, x) => a + x.p.amount, 0)

  return (
    <div className="space-y-4 min-w-0">
      <Card>
        <div className="flex items-start gap-4 flex-wrap">
          <Avatar name={customer.name} color="#7c3aed" size={52} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap"><span className="text-xl font-bold text-slate-900">{customer.name}</span>{customer.tags.map((t) => <Badge key={t} tone="blue">{t}</Badge>)}</div>
            <div className="text-sm text-slate-600 flex items-center gap-x-4 gap-y-1 flex-wrap mt-1">
              <span className="inline-flex items-center gap-1"><Phone size={13} />{customer.phone || 'No phone'}</span>
              {customer.email && <span className="inline-flex items-center gap-1"><Mail size={13} />{customer.email}</span>}
              <PlaceLine customer={customer} />
            </div>
            <div className="text-xs text-slate-400 mt-1">Customer since {fmtDate(customer.createdAt)}</div>
            {customer.notes && <div className="mt-2 rounded-lg bg-amber-50 text-amber-800 text-xs px-3 py-2">{customer.notes}</div>}
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="btn-ghost" onClick={onEdit}><Pencil size={14} /> Edit</button>
            <button className="btn-secondary" onClick={() => printStatement(customer.id)}><Printer size={14} /> Statement</button>
            <button className="btn-secondary" onClick={onSell}><ScanBarcode size={14} /> Sell</button>
          </div>
        </div>

        <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 mt-5">
          <Tile label="Balance owed" value={money(account.balance)} hint={account.open.length ? `${account.open.length} open invoice${account.open.length === 1 ? '' : 's'}` : 'Nothing owed'} tone={account.state === 'overdue' ? 'red' : account.balance > 0 ? 'slate' : 'green'} />
          <Tile label={account.overdueAmount > 0 ? 'Past due' : 'Next payment'} value={account.balance > 0 ? money(account.overdueAmount > 0 ? account.dueNow : account.nextAmount) : '—'} hint={account.nextDueAt ? (account.overdueAmount > 0 ? `since ${dayLabel(account.nextDueAt)}` : `due ${dayLabel(account.nextDueAt)}`) : 'No payment scheduled'} tone={account.state === 'overdue' ? 'red' : account.state === 'due' ? 'amber' : 'slate'} />
          <Tile label="Store credit" value={money(customer.storeCredit)} hint="Spend on a sale or an invoice" tone={customer.storeCredit > 0 ? 'green' : 'slate'} />
          <Tile label="Paid on account" value={money(paidOnAccount)} hint={`${payments.length} payment${payments.length === 1 ? '' : 's'} · ${customer.visits} visit${customer.visits === 1 ? '' : 's'}`} tone="slate" />
        </div>

        <div className="flex flex-wrap gap-2 mt-4">
          <button className="btn-success h-11 px-5" disabled={!account.open.length} onClick={() => onPay()}><HandCoins size={16} /> Receive payment</button>
          <button className="btn-primary h-11 px-5" onClick={onInvoice}><FilePlus2 size={16} /> New invoice (phone or tablet on payments)</button>
          <button className="btn-secondary h-11 px-5" onClick={onCredit} title="For a return without a sale in this system. A manager approves with their PIN."><Wallet size={16} /> Add store credit</button>
        </div>
      </Card>

      <Card title="Phones & tablets on account" subtitle={account.open.length ? `${money(account.balance)} still owed` : 'No open invoice'}>
        {!account.open.length ? <div className="text-sm text-slate-400 py-2">This customer is not paying off any device right now.</div> : (
          <div className="space-y-3">
            {account.open.map((inv) => {
              const d = invoiceDue(inv)
              const pct = inv.total > 0 ? Math.min(100, (inv.paid / inv.total) * 100) : 0
              return (
                <div key={inv.id} className={cx('rounded-xl border p-4', d.overdueAmount > 0 ? 'border-red-200 bg-red-50/40' : 'border-slate-200')}>
                  <div className="flex items-start gap-3 flex-wrap">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap"><button className="font-mono text-sm font-bold text-brand-700 hover:underline" onClick={() => onOpen(inv.id)}>{inv.number}</button><InvoiceStateBadge inv={inv} /><span className="text-xs text-slate-400">{fmtDate(inv.createdAt)}</span></div>
                      <div className="font-semibold text-slate-900 mt-1">{inv.items.map((x) => x.description).join(', ')}</div>
                      {inv.items.some((x) => x.serial) && <div className="font-mono text-[11px] text-slate-500">IMEI {inv.items.filter((x) => x.serial).map((x) => x.serial).join(', ')}</div>}
                    </div>
                    <div className="text-right">
                      <div className="text-xl font-bold tabular-nums text-slate-900">{money(inv.balance)}</div>
                      <div className="text-[11px] text-slate-500">left of {money(inv.total)}</div>
                    </div>
                  </div>
                  <div className="mt-3 h-2 rounded-full bg-slate-100 overflow-hidden"><div className="h-full rounded-full bg-emerald-500" style={{ width: `${pct}%` }} /></div>
                  <div className="mt-2.5 flex items-center gap-x-4 gap-y-2 flex-wrap text-sm">
                    <span className="inline-flex items-center gap-1.5 text-slate-600"><CalendarClock size={14} /> {money(inv.installment)} {FREQUENCY_LABELS[inv.frequency].toLowerCase()}</span>
                    {d.next && <span className={cx('font-medium', d.overdueAmount > 0 ? 'text-red-600' : d.dueNow > 0 ? 'text-amber-600' : 'text-slate-700')}>{d.overdueAmount > 0 ? `${money(d.dueNow)} past due since ${dayLabel(d.next.dueAt, 'MMM d')}` : d.dueNow > 0 ? `${money(d.dueNow)} due today` : `Next ${money(d.nextAmount)} on ${dayLabel(d.next.dueAt, 'MMM d')}`}</span>}
                    <span className="ml-auto inline-flex gap-2">
                      <button className="btn-ghost !py-1.5" onClick={() => printInvoice(inv.id)}><Printer size={14} /> Print invoice</button>
                      <button className="btn-secondary !py-1.5" onClick={() => onOpen(inv.id)}>View <ChevronRight size={14} /></button>
                      <button className="btn-success !py-1.5" onClick={() => onPay(inv.id)}><HandCoins size={14} /> Pay</button>
                    </span>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </Card>

      <Card padded={false}>
        <div className="px-5 pt-4"><Segmented value={section} onChange={setSection} options={[{ value: 'payments', label: `Payments (${payments.length})` }, { value: 'closed', label: `Closed invoices (${closed.length})` }, { value: 'purchases', label: `Purchases & returns (${purchases.length})` }]} /></div>
        <div className="p-5 pt-3">
          {section === 'payments' && (!payments.length ? <div className="text-sm text-slate-400">No payments on account yet.</div> : (
            <ul className="divide-y divide-slate-100 rounded-lg border border-slate-100">
              {payments.map(({ i, p }) => (
                <li key={p.id} className="px-3 py-2 text-sm flex items-center gap-3">
                  <div className="min-w-0 flex-1"><div className="flex items-center gap-2"><span className="font-mono text-xs font-semibold text-slate-700">{p.number}</span><span className="text-xs text-slate-400">{fmtDateTime(p.createdAt)}</span></div><div className="text-xs text-slate-500 truncate">{i.number} · {PAYMENT_LABELS[p.method] ?? p.method}{p.kind === 'down' ? ' · down payment' : ''}</div></div>
                  <span className="font-semibold tabular-nums">{money(p.amount)}</span>
                  <button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => printPayment(i.id, p.id)} aria-label={`Print receipt ${p.number}`}><Printer size={14} /> Receipt</button>
                </li>
              ))}
            </ul>
          ))}
          {section === 'closed' && (!closed.length ? <div className="text-sm text-slate-400">No paid or voided invoices.</div> : (
            <ul className="divide-y divide-slate-100 rounded-lg border border-slate-100">
              {closed.map((i) => (
                <li key={i.id} className="px-3 py-2 text-sm flex items-center gap-3">
                  <button className="min-w-0 flex-1 text-left" onClick={() => onOpen(i.id)}><div className="flex items-center gap-2"><span className="font-mono text-xs font-semibold text-brand-700">{i.number}</span><InvoiceStateBadge inv={i} /><span className="text-xs text-slate-400">{fmtDate(i.createdAt)}</span></div><div className="text-xs text-slate-500 truncate">{i.items.map((x) => x.description).join(', ')}</div></button>
                  <span className="font-semibold tabular-nums">{money(i.total)}</span>
                  <button className="btn-ghost !px-2 !py-1" onClick={() => printInvoice(i.id)} aria-label={`Print ${i.number}`}><Printer size={14} /></button>
                </li>
              ))}
            </ul>
          ))}
          {section === 'purchases' && (!purchases.length ? <div className="text-sm text-slate-400">No sales at the register yet.</div> : (
            <ul className="divide-y divide-slate-100 rounded-lg border border-slate-100">
              {purchases.map((t) => (
                <li key={t.id} className="px-3 py-2 text-sm flex items-center gap-3">
                  <div className="min-w-0 flex-1"><div className="flex items-center gap-2"><span className="font-mono text-xs font-semibold text-slate-700">{t.number}</span>{t.type === 'refund' && <Badge tone="purple"><RotateCcw size={10} /> Return to credit</Badge>}<span className="text-xs text-slate-400">{fmtDateTime(t.createdAt)}</span></div><div className="text-xs text-slate-500 truncate">{t.lines.map((l) => `${Math.abs(l.qty)}× ${l.name}`).join(', ')}</div></div>
                  <div className="text-right shrink-0"><div className={cx('font-semibold tabular-nums', t.total < 0 && 'text-violet-700')}>{money(t.total)}</div><div className="text-[11px] text-slate-400">{t.payments.map((p) => PAYMENT_LABELS[p.method] ?? p.method).join(' + ')}</div></div>
                </li>
              ))}
            </ul>
          ))}
        </div>
      </Card>
    </div>
  )
}

function Tile({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone: 'slate' | 'red' | 'amber' | 'green' }) {
  const tones = { slate: 'bg-slate-50 border-slate-100 text-slate-900', red: 'bg-red-50 border-red-100 text-red-700', amber: 'bg-amber-50 border-amber-100 text-amber-700', green: 'bg-emerald-50 border-emerald-100 text-emerald-700' }
  return (
    <div className={cx('rounded-xl border p-3', tones[tone])}>
      <div className="text-[11px] font-medium text-slate-500">{label}</div>
      <div className="text-xl font-bold tabular-nums mt-0.5">{value}</div>
      {hint && <div className="text-[11px] text-slate-500 mt-0.5">{hint}</div>}
    </div>
  )
}
