// Admin view of every customer invoice (phones and tablets on payments) and every payment received.
import React, { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { FileText, FilePlus2, HandCoins, Printer, AlertTriangle, Wallet, CalendarClock, Download } from 'lucide-react'
import type { Customer, Invoice, InvoicePayment } from '@/lib/types'
import { useDB } from '@/store/db'
import { useAdminUser } from '@/store/session'
import { Avatar, Card, DataTable, EmptyState, PageHeader, SearchInput, Segmented, StatCard, Tabs, type Column } from '@/components/ui'
import { PAYMENT_LABELS } from '@/lib/pos'
import { accountMap, invoiceDue, invoiceState, isoDay } from '@/lib/invoices'
import { cx, downloadFile, fmtDate, fmtDateTime, money, toCSV } from '@/lib/utils'
import { InvoiceDrawer, InvoiceFormModal, InvoiceStateBadge, PaymentModal, dayLabel, printInvoice, printPayment, useAccountTotals, type Actor } from '@/components/invoicing'

type Tab = 'invoices' | 'payments' | 'due'
type Filter = 'open' | 'overdue' | 'paid' | 'void' | 'all'

/** Rows drawn at once in the due list. */
const DUE_LIMIT = 100

export default function Invoices() {
  const admin = useAdminUser()!
  const db = useDB((s) => s.db)
  const totals = useAccountTotals()
  const actor: Actor = { userId: admin.id }
  const [tab, setTab] = useState<Tab>('invoices')
  const [filter, setFilter] = useState<Filter>('open')
  const [q, setQ] = useState('')
  const [creating, setCreating] = useState(false)
  const [payFor, setPayFor] = useState<{ customerId?: string; invoiceId?: string } | undefined>()
  const [docId, setDocId] = useState<string | undefined>()
  const today = isoDay()
  const customerById = useMemo(() => new Map(db.customers.map((c) => [c.id, c] as const)), [db.customers])
  const nameOf = (id: string) => customerById.get(id)?.name ?? '—'

  const rows = useMemo(() => {
    const n = q.trim().toLowerCase()
    return db.invoices.filter((i) => {
      const st = invoiceState(i, today)
      if (filter === 'open' && i.status !== 'open') return false
      if (filter === 'overdue' && st !== 'overdue') return false
      if (filter === 'paid' && i.status !== 'paid') return false
      if (filter === 'void' && i.status !== 'void') return false
      if (!n) return true
      return i.number.toLowerCase().includes(n) || nameOf(i.customerId).toLowerCase().includes(n) || i.items.some((x) => x.description.toLowerCase().includes(n) || (x.serial ?? '').includes(n))
    }).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db.invoices, db.customers, q, filter, today])

  type PayRow = { id: string; p: InvoicePayment; i: Invoice; c?: Customer }
  const payments = useMemo<PayRow[]>(() => {
    const n = q.trim().toLowerCase()
    return db.invoices.flatMap((i) => i.payments.map((p) => ({ id: p.id, p, i, c: customerById.get(i.customerId) })))
      .filter((r) => !n || r.p.number.toLowerCase().includes(n) || r.i.number.toLowerCase().includes(n) || (r.c?.name ?? '').toLowerCase().includes(n))
      .sort((a, b) => b.p.createdAt.localeCompare(a.p.createdAt))
  }, [db.invoices, db.customers, q])
  const collected30 = useMemo(() => { const since = new Date(Date.now() - 30 * 86400000).toISOString(); return payments.filter((r) => r.p.createdAt >= since).reduce((a, r) => a + r.p.amount, 0) }, [payments])
  const due = useMemo(() => {
    const accounts = accountMap(db.invoices, today)
    return db.customers.flatMap((c) => { const a = accounts.get(c.id); return a && a.dueNow > 0.005 ? [{ c, a }] : [] }).sort((x, y) => y.a.overdueAmount - x.a.overdueAmount || y.a.dueNow - x.a.dueNow)
  }, [db.customers, db.invoices, today])

  const exportCSV = () => {
    if (tab === 'payments') {
      downloadFile(`payments-${today}.csv`, toCSV(payments.map((r) => ({ receipt: r.p.number, date: r.p.createdAt, customer: r.c?.name ?? '', invoice: r.i.number, method: PAYMENT_LABELS[r.p.method] ?? r.p.method, kind: r.p.kind, amount: r.p.amount, receivedBy: db.users.find((u) => u.id === r.p.userId)?.name ?? '', register: db.registers.find((x) => x.id === r.p.registerId)?.name ?? '' }))), 'text/csv')
    } else {
      downloadFile(`invoices-${today}.csv`, toCSV(rows.map((i) => { const d = invoiceDue(i, today); return { invoice: i.number, date: i.createdAt, customer: nameOf(i.customerId), items: i.items.map((x) => x.description).join(' | '), imei: i.items.map((x) => x.serial ?? '').filter(Boolean).join(' | '), total: i.total, paid: i.paid, balance: i.status === 'void' ? 0 : i.balance, plan: i.installment ? `${i.installment} ${i.frequency}` : '', nextDue: d.next?.dueAt ?? '', pastDue: d.overdueAmount, status: invoiceState(i, today) } })), 'text/csv')
    }
  }

  const cols: Column<Invoice>[] = [
    { key: 'number', header: 'Invoice', sortValue: (i) => i.number, render: (i) => <span className="font-mono text-xs font-bold text-slate-800">{i.number}</span> },
    { key: 'date', header: 'Date', sortValue: (i) => i.createdAt, render: (i) => <span className="text-slate-500 text-xs whitespace-nowrap">{fmtDate(i.createdAt)}</span> },
    { key: 'customer', header: 'Customer', sortValue: (i) => nameOf(i.customerId), render: (i) => <Link to={`/admin/customers/${i.customerId}`} onClick={(e) => e.stopPropagation()} className="font-medium text-slate-900 hover:text-brand-700">{nameOf(i.customerId)}</Link> },
    { key: 'item', header: 'Device', render: (i) => <span className="text-slate-600 text-xs">{i.items.map((x) => x.description).join(', ')}</span> },
    { key: 'total', header: 'Total', align: 'right', sortValue: (i) => i.total, render: (i) => <span className="tabular-nums">{money(i.total)}</span> },
    { key: 'paid', header: 'Paid', align: 'right', sortValue: (i) => i.paid, render: (i) => <span className="tabular-nums text-emerald-700">{money(i.paid)}</span> },
    { key: 'balance', header: 'Balance', align: 'right', sortValue: (i) => i.balance, render: (i) => <span className={cx('tabular-nums font-semibold', i.status === 'open' ? 'text-slate-900' : 'text-slate-400')}>{money(i.status === 'void' ? 0 : i.balance)}</span> },
    { key: 'next', header: 'Next payment', sortValue: (i) => invoiceDue(i, today).next?.dueAt ?? '9999', render: (i) => { const d = invoiceDue(i, today); return d.next ? <span className={cx('text-xs tabular-nums whitespace-nowrap', d.overdueAmount > 0 ? 'text-red-600 font-medium' : 'text-slate-600')}>{money(d.overdueAmount > 0 ? d.dueNow : d.nextAmount)} · {dayLabel(d.next.dueAt, 'MMM d')}</span> : <span className="text-slate-300">—</span> } },
    { key: 'status', header: 'Status', render: (i) => <InvoiceStateBadge inv={i} /> },
    { key: 'act', header: '', align: 'right', render: (i) => <button className="btn-ghost !py-1 !px-2" onClick={(e) => { e.stopPropagation(); printInvoice(i.id) }} title="Print invoice" aria-label={`Print ${i.number}`}><Printer size={14} /></button> },
  ]
  const payCols: Column<PayRow>[] = [
    { key: 'number', header: 'Receipt', sortValue: (r) => r.p.number, render: (r) => <span className="font-mono text-xs font-bold text-slate-800">{r.p.number}</span> },
    { key: 'date', header: 'Date', sortValue: (r) => r.p.createdAt, render: (r) => <span className="text-slate-500 text-xs whitespace-nowrap">{fmtDateTime(r.p.createdAt)}</span> },
    { key: 'customer', header: 'Customer', sortValue: (r) => r.c?.name ?? '', render: (r) => <span className="font-medium text-slate-900">{r.c?.name ?? '—'}</span> },
    { key: 'invoice', header: 'Invoice', render: (r) => <span className="font-mono text-xs text-slate-600">{r.i.number}</span> },
    { key: 'method', header: 'Paid with', render: (r) => <span className="text-xs text-slate-600">{PAYMENT_LABELS[r.p.method] ?? r.p.method}{r.p.kind === 'down' ? ' · down payment' : ''}</span> },
    { key: 'where', header: 'Received by', render: (r) => <span className="text-xs text-slate-500">{db.users.find((u) => u.id === r.p.userId)?.name ?? '—'}{r.p.registerId ? ` · ${db.registers.find((x) => x.id === r.p.registerId)?.name ?? ''}` : ' · admin console'}</span> },
    { key: 'amount', header: 'Amount', align: 'right', sortValue: (r) => r.p.amount, render: (r) => <span className="tabular-nums font-semibold">{money(r.p.amount)}</span> },
    { key: 'act', header: '', align: 'right', render: (r) => <button className="btn-ghost !py-1 !px-2" onClick={(e) => { e.stopPropagation(); printPayment(r.i.id, r.p.id) }} title="Print receipt" aria-label={`Print receipt ${r.p.number}`}><Printer size={14} /></button> },
  ]

  return (
    <div>
      <PageHeader title="Invoices & Accounts" subtitle="Phones and tablets sold on payments, what each customer owes and every payment received"
        actions={<>
          <button className="btn-secondary" onClick={exportCSV}><Download size={15} /> Export CSV</button>
          <button className="btn-secondary" onClick={() => setPayFor({})}><HandCoins size={15} /> Receive payment</button>
          <button className="btn-primary" onClick={() => setCreating(true)}><FilePlus2 size={15} /> New invoice</button>
        </>} />

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 mb-5">
        <StatCard label="Owed on accounts" value={money(totals.owed)} icon={<FileText size={14} />} color="#2563eb" hint={`${totals.openCount} open invoice${totals.openCount === 1 ? '' : 's'} · ${totals.accounts} customer${totals.accounts === 1 ? '' : 's'}`} />
        <StatCard label="Past due" value={money(totals.overdue)} icon={<AlertTriangle size={14} />} color={totals.overdue > 0 ? '#ef4444' : '#22c55e'} hint={totals.overdueCustomers ? `${totals.overdueCustomers} customer${totals.overdueCustomers === 1 ? '' : 's'} behind on payments` : 'Everyone is up to date'} onClick={() => setTab('due')} />
        <StatCard label="Collected, last 30 days" value={money(collected30)} icon={<HandCoins size={14} />} color="#22c55e" hint="Down payments and instalments" onClick={() => setTab('payments')} />
        <StatCard label="Store credit held" value={money(totals.credit)} icon={<Wallet size={14} />} color="#8b5cf6" hint={`${totals.creditCustomers} customer${totals.creditCustomers === 1 ? '' : 's'} · returns are credited, not refunded`} />
      </div>

      <Tabs value={tab} onChange={setTab} tabs={[
        { value: 'invoices', label: 'Invoices', count: db.invoices.length },
        { value: 'payments', label: 'Payments', count: payments.length },
        { value: 'due', label: 'Due & past due', count: due.length },
      ]} />

      {tab !== 'due' && (
        <div className="card p-5">
          <div className="flex flex-wrap items-center gap-3 mb-4">
            <SearchInput value={q} onChange={setQ} placeholder={tab === 'invoices' ? 'Search invoice, customer, device or IMEI…' : 'Search receipt, invoice or customer…'} className="w-full sm:w-80" />
            {tab === 'invoices' && <Segmented value={filter} onChange={setFilter} options={[{ value: 'open', label: 'Open' }, { value: 'overdue', label: 'Past due' }, { value: 'paid', label: 'Paid' }, { value: 'void', label: 'Void' }, { value: 'all', label: 'All' }]} />}
            <div className="flex-1" />
            <div className="text-xs text-slate-400">{tab === 'invoices' ? `${rows.length} of ${db.invoices.length}` : `${payments.length} payments`}</div>
          </div>
          {tab === 'invoices'
            ? <DataTable rows={rows} columns={cols} pageSize={15} onRowClick={(i) => setDocId(i.id)} empty={<EmptyState icon={<FileText size={22} />} title="No invoices here" description="Invoices are created when a customer takes a phone or tablet on payments." action={<button className="btn-primary" onClick={() => setCreating(true)}><FilePlus2 size={15} /> New invoice</button>} />} />
            : <DataTable rows={payments} columns={payCols} pageSize={15} onRowClick={(r) => setDocId(r.i.id)} empty={<EmptyState icon={<HandCoins size={22} />} title="No payments yet" />} />}
        </div>
      )}

      {tab === 'due' && (
        <Card padded={false}>
          {!due.length ? <div className="p-6"><EmptyState icon={<CalendarClock size={22} />} title="Nothing is due today" description="Customers appear here on the day a payment is due and stay until it is paid." /></div> : (
            <ul className="divide-y divide-slate-100">
              {due.slice(0, DUE_LIMIT).map(({ c, a }) => (
                <li key={c.id} className="px-5 py-3 flex items-center gap-3 flex-wrap">
                  <Avatar name={c.name} color="#7c3aed" size={36} />
                  <Link to={`/admin/customers/${c.id}`} className="min-w-0 flex-1">
                    <div className="font-semibold text-slate-900 truncate hover:text-brand-700">{c.name}</div>
                    <div className="text-xs text-slate-500 truncate">{c.phone || 'No phone'}{c.farm ? ` · ${c.farm}` : c.address ? ` · ${c.address}` : ''} · {a.open.map((i) => i.number).join(', ')}</div>
                  </Link>
                  <div className="text-right">
                    <div className={cx('font-bold tabular-nums', a.overdueAmount > 0 ? 'text-red-600' : 'text-amber-600')}>{money(a.dueNow)}</div>
                    <div className="text-[11px] text-slate-500">{a.overdueAmount > 0 ? `${money(a.overdueAmount)} past due since ${dayLabel(a.nextDueAt, 'MMM d')}` : 'due today'} · balance {money(a.balance)}</div>
                  </div>
                  <button className="btn-success" onClick={() => setPayFor({ customerId: c.id })}><HandCoins size={15} /> Receive payment</button>
                </li>
              ))}
            {due.length > DUE_LIMIT && <li className="px-5 py-3 text-xs text-slate-500 text-center bg-slate-50">Showing the {DUE_LIMIT} most overdue of {due.length.toLocaleString()} customers with a payment due. Export CSV for the full list.</li>}
            </ul>
          )}
        </Card>
      )}

      <InvoiceFormModal open={creating} actor={actor} onClose={() => setCreating(false)} onCreated={(inv) => { setCreating(false); setDocId(inv.id) }} />
      <PaymentModal open={!!payFor} customerId={payFor?.customerId} invoiceId={payFor?.invoiceId} actor={actor} onClose={() => setPayFor(undefined)} onPaid={() => setPayFor(undefined)} />
      <InvoiceDrawer invoiceId={docId} actor={actor} onClose={() => setDocId(undefined)} onPay={(inv) => { setDocId(undefined); setPayFor({ invoiceId: inv.id }) }} />
    </div>
  )
}
