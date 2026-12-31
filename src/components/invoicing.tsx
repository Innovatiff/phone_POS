// Shared invoicing UI: customer form, new invoice, receive payment and the invoice document.
// Used by the cashier "Customers & Invoices" workspace and by the admin console.
import React, { useEffect, useMemo, useState } from 'react'
import { Printer, Plus, Trash2, Search, Banknote, CreditCard, Smartphone, Landmark, Wallet, HandCoins, Ban, CalendarClock, Tractor, MapPin, FileText } from 'lucide-react'
import type { Customer, Invoice, InvoicePayment, PaymentMethod, PlanFrequency, Product } from '@/lib/types'
import { useDB } from '@/store/db'
import { Badge, Drawer, Field, Input, Modal, Segmented, Select, Textarea, Toggle, toast } from '@/components/ui'
import { FREQUENCY_EVERY, FREQUENCY_LABELS, accountSummary, addPeriods, customerPlace, invoiceDue, invoiceState, invoiceTotals, isoDay, schedule } from '@/lib/invoices'
import { creditSlipHTML, invoiceHTML, openPrint, paymentReceiptHTML, statementHTML, type CreditSlip } from '@/lib/print'
import { PAYMENT_LABELS } from '@/lib/pos'
import { cx, fmtDate, fmtDateTime, money, round2 } from '@/lib/utils'

/** Who is doing the work, and on which register (so cash lands in the right drawer). */
export interface Actor { userId: string; registerId?: string }

export const dayLabel = (day: string | undefined, f?: string) => (day ? fmtDate(`${day.slice(0, 10)}T12:00:00`, f) : '—')
const num = (s: string) => { const n = parseFloat(s); return Number.isFinite(n) && n >= 0 ? n : 0 }
const BLOCKED = 'Popup blocked — allow popups for this site to print'

// ─── Printing ───────────────────────────────────────────────────────────────
export function printInvoice(invoiceId: string) {
  const db = useDB.getState().db
  const inv = db.invoices.find((i) => i.id === invoiceId)
  if (inv && !openPrint(`Invoice ${inv.number}`, invoiceHTML(db, inv))) toast.error(BLOCKED)
}
export function printPayment(invoiceId: string, paymentId: string) {
  const db = useDB.getState().db
  const inv = db.invoices.find((i) => i.id === invoiceId)
  const pay = inv?.payments.find((p) => p.id === paymentId)
  if (inv && pay && !openPrint(`Receipt ${pay.number}`, paymentReceiptHTML(db, inv, pay))) toast.error(BLOCKED)
}
export function printCreditSlip(slip: CreditSlip) {
  if (!openPrint('Store credit', creditSlipHTML(useDB.getState().db, slip))) toast.error(BLOCKED)
}
export function printStatement(customerId: string) {
  const db = useDB.getState().db
  const c = db.customers.find((x) => x.id === customerId)
  if (c && !openPrint(`Statement ${c.name}`, statementHTML(db, c))) toast.error(BLOCKED)
}

// ─── Small pieces ───────────────────────────────────────────────────────────
export function InvoiceStateBadge({ inv }: { inv: Invoice }) {
  const st = invoiceState(inv)
  if (st === 'paid') return <Badge tone="green" dot>Paid</Badge>
  if (st === 'void') return <Badge tone="slate">Void</Badge>
  if (st === 'overdue') return <Badge tone="red" dot>Past due</Badge>
  if (st === 'due') return <Badge tone="amber" dot>Due today</Badge>
  return <Badge tone="blue" dot>On schedule</Badge>
}

export function PlaceLine({ customer, className }: { customer: Pick<Customer, 'address' | 'farm'>; className?: string }) {
  const place = customerPlace(customer)
  if (!place) return null
  return <span className={cx('inline-flex items-center gap-1', className)}>{place.kind === 'farm' ? <Tractor size={12} /> : <MapPin size={12} />}{place.value}</span>
}

const METHODS: Array<{ value: PaymentMethod; label: string; icon: React.ReactNode }> = [
  { value: 'cash', label: 'Cash', icon: <Banknote size={15} /> },
  { value: 'card', label: 'Card', icon: <CreditCard size={15} /> },
  { value: 'mobile', label: 'Mobile', icon: <Smartphone size={15} /> },
  { value: 'bank_transfer', label: 'Transfer', icon: <Landmark size={15} /> },
  { value: 'store_credit', label: 'Credit', icon: <Wallet size={15} /> },
]

function MethodPicker({ value, onChange, credit }: { value: PaymentMethod; onChange: (m: PaymentMethod) => void; credit: number }) {
  return (
    <div className="grid grid-cols-5 gap-1.5">
      {METHODS.map((m) => {
        const disabled = m.value === 'store_credit' && credit <= 0
        return (
          <button key={m.value} type="button" disabled={disabled} onClick={() => onChange(m.value)} title={m.value === 'store_credit' ? `Store credit available: ${money(credit)}` : PAYMENT_LABELS[m.value]}
            className={cx('rounded-lg border py-2 text-xs font-semibold flex flex-col items-center gap-1 transition-colors', value === m.value ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50', disabled && 'opacity-40 cursor-not-allowed hover:bg-white')}>
            {m.icon}{m.label}
          </button>
        )
      })}
    </div>
  )
}

function CustomerPicker({ value, onChange, onlyWithBalance }: { value: string; onChange: (id: string) => void; onlyWithBalance?: boolean }) {
  const customers = useDB((s) => s.db.customers)
  const invoices = useDB((s) => s.db.invoices)
  const [q, setQ] = useState('')
  const picked = customers.find((c) => c.id === value)
  const matches = useMemo(() => {
    const n = q.trim().toLowerCase()
    const digits = n.replace(/\D/g, '')
    let list = customers
    if (onlyWithBalance) { const owing = new Set(invoices.filter((i) => i.status === 'open').map((i) => i.customerId)); list = customers.filter((c) => owing.has(c.id)) }
    if (n) list = list.filter((c) => c.name.toLowerCase().includes(n) || (digits.length > 2 && c.phone.replace(/\D/g, '').includes(digits)) || (c.farm ?? '').toLowerCase().includes(n) || (c.address ?? '').toLowerCase().includes(n))
    return list.slice(0, 6)
  }, [customers, invoices, q, onlyWithBalance])
  if (picked) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
        <div className="min-w-0">
          <div className="font-semibold text-slate-900 truncate">{picked.name}</div>
          <div className="text-xs text-slate-500 flex items-center gap-2 flex-wrap"><span>{picked.phone || 'No phone'}</span><PlaceLine customer={picked} /></div>
        </div>
        <button type="button" className="text-xs font-medium text-brand-600 shrink-0" onClick={() => onChange('')}>Change</button>
      </div>
    )
  }
  return (
    <div>
      <div className="relative"><Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search customer by name, phone, farm or address" className="pl-9" /></div>
      <ul className="mt-2 rounded-lg border border-slate-200 divide-y divide-slate-100 overflow-hidden">
        {matches.map((c) => (
          <li key={c.id}><button type="button" className="w-full text-left px-3 py-2 text-sm hover:bg-slate-50 flex justify-between gap-3" onClick={() => onChange(c.id)}><span className="font-medium text-slate-800 truncate">{c.name}</span><span className="text-xs text-slate-500 shrink-0">{c.phone || c.farm || c.address || ''}</span></button></li>
        ))}
        {!matches.length && <li className="px-3 py-3 text-sm text-slate-400">{onlyWithBalance ? 'No customer with an open invoice matches.' : 'No customer found.'}</li>}
      </ul>
    </div>
  )
}

// ─── Customer form: one line for where they are, address OR farm ────────────
export function CustomerFormModal({ value, onClose, onSaved, userId, allowPlan }: {
  value?: Partial<Customer>; onClose: () => void; onSaved: (c: Customer, startPlan: boolean) => void; userId: string; allowPlan?: boolean
}) {
  const upsertCustomer = useDB((s) => s.upsertCustomer)
  const [form, setForm] = useState({ name: '', phone: '', email: '', kind: 'address' as 'address' | 'farm', place: '', notes: '', tags: '' })
  useEffect(() => {
    if (value) setForm({ name: value.name ?? '', phone: value.phone ?? '', email: value.email ?? '', kind: value.farm ? 'farm' : 'address', place: value.farm ?? value.address ?? '', notes: value.notes ?? '', tags: (value.tags ?? []).join(', ') })
  }, [value])
  const save = (startPlan: boolean) => {
    if (!form.name.trim()) { toast.error('Name is required'); return }
    const place = form.place.trim() || undefined
    const c = upsertCustomer({
      id: value?.id, name: form.name.trim(), phone: form.phone.trim(), email: form.email.trim() || undefined,
      address: form.kind === 'address' ? place : undefined, farm: form.kind === 'farm' ? place : undefined,
      notes: form.notes.trim() || undefined, tags: form.tags.split(',').map((t) => t.trim()).filter(Boolean),
    }, userId)
    toast.success(value?.id ? 'Customer updated' : `Customer ${c.name} created`)
    onSaved(c, startPlan)
  }
  const isNew = !value?.id
  return (
    <Modal open={!!value} onClose={onClose} size="md" title={isNew ? 'New customer' : 'Edit customer'} subtitle={isNew ? 'Name and phone are enough to start' : undefined}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button>{isNew && allowPlan && <button className="btn-secondary" onClick={() => save(true)}><Smartphone size={14} /> Save &amp; add a phone on payments</button>}<button className="btn-primary" onClick={() => save(false)}>{isNew ? 'Create customer' : 'Save changes'}</button></>}>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-2">
        <Field label="Full name" required className="sm:col-span-2"><Input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label="Phone"><Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="+1 555 010 0000" /></Field>
        <Field label="Email"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
        <div className="sm:col-span-2">
          <div className="flex items-center justify-between mb-1">
            <span className="label !mb-0">{form.kind === 'farm' ? 'Farm' : 'Address'}</span>
            <Segmented value={form.kind} onChange={(kind) => setForm({ ...form, kind })} options={[{ value: 'address', label: 'Address' }, { value: 'farm', label: 'Farm' }]} />
          </div>
          <Input value={form.place} onChange={(e) => setForm({ ...form, place: e.target.value })} placeholder={form.kind === 'farm' ? 'Farm name' : 'Street address'} aria-label={form.kind === 'farm' ? 'Farm' : 'Address'} />
          <div className="text-[11px] text-slate-400 mt-1">A customer has an address or a farm. Only one is saved.</div>
        </div>
        <Field label="Tags" hint="Comma separated" className="sm:col-span-2"><Input value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} placeholder="vip, business" /></Field>
        <Field label="Notes" className="sm:col-span-2"><Textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className="min-h-[64px]" /></Field>
      </div>
    </Modal>
  )
}

// ─── New invoice: device(s), down payment and payment plan ──────────────────
interface Line { key: string; productId?: string; description: string; serial: string; qty: string; price: string; taxable: boolean }
const DEVICE_CATEGORIES = ['cat_phones', 'cat_tablets']
let lineSeq = 0
const blankLine = (): Line => ({ key: `l${++lineSeq}`, description: '', serial: '', qty: '1', price: '', taxable: true })

export function InvoiceFormModal({ open, customerId, onClose, onCreated, actor }: { open: boolean; customerId?: string; onClose: () => void; onCreated: (inv: Invoice) => void; actor: Actor }) {
  const db = useDB((s) => s.db)
  const createInvoice = useDB((s) => s.createInvoice)
  const settings = db.settings
  const [custId, setCustId] = useState('')
  const [lines, setLines] = useState<Line[]>([])
  const [pq, setPq] = useState('')
  const [down, setDown] = useState('')
  const [downMethod, setDownMethod] = useState<PaymentMethod>('cash')
  const [frequency, setFrequency] = useState<PlanFrequency>('biweekly')
  const [planBy, setPlanBy] = useState<'count' | 'amount'>('count')
  const [planValue, setPlanValue] = useState('6')
  const [firstDue, setFirstDue] = useState('')
  const [dueTouched, setDueTouched] = useState(false)
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setCustId(customerId ?? ''); setLines([]); setPq(''); setDown(''); setDownMethod('cash'); setFrequency('biweekly'); setPlanBy('count'); setPlanValue('6')
    setFirstDue(addPeriods(isoDay(), 'biweekly', 1)); setDueTouched(false); setNotes(''); setBusy(false)
  }, [open, customerId])
  useEffect(() => { if (open && !dueTouched) setFirstDue(addPeriods(isoDay(), frequency, 1)) }, [frequency, open, dueTouched])

  const customer = db.customers.find((c) => c.id === custId)
  const products = useMemo(() => {
    const n = pq.trim().toLowerCase()
    const list = db.products.filter((p) => p.active && p.categoryId !== 'cat_service' && (!n ? DEVICE_CATEGORIES.includes(p.categoryId) : p.name.toLowerCase().includes(n) || p.sku.toLowerCase().includes(n) || p.barcode.includes(n) || p.serials.some((s) => s.includes(n))))
    return list.sort((a, b) => Number(DEVICE_CATEGORIES.includes(b.categoryId)) - Number(DEVICE_CATEGORIES.includes(a.categoryId)) || a.name.localeCompare(b.name)).slice(0, 6)
  }, [db.products, pq])

  const addProduct = (p: Product) => {
    const typed = p.serials.find((s) => s === pq.trim())
    setLines((ls) => [...ls, { key: `l${++lineSeq}`, productId: p.id, description: p.name, serial: typed ?? (p.trackSerial && p.serials.length === 1 ? p.serials[0]! : ''), qty: '1', price: String(p.price), taxable: p.taxable }])
    setPq('')
  }
  const patch = (key: string, v: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...v } : l)))

  const items = lines.map((l) => ({ productId: l.productId, description: l.description, serial: l.serial.trim() || undefined, qty: Math.max(1, Math.floor(num(l.qty)) || 1), unitPrice: num(l.price), taxable: l.taxable }))
  const totals = invoiceTotals(items, settings)
  const downNum = Math.min(num(down), totals.total)
  const financed = round2(Math.max(0, totals.total - downNum))
  const planNum = num(planValue)
  const installment = financed <= 0 ? 0 : planBy === 'amount' ? Math.min(round2(planNum), financed) : planNum >= 1 ? Math.ceil((financed / Math.floor(planNum)) * 100) / 100 : 0
  const count = installment > 0 ? Math.ceil(round2(financed / installment) - 1e-9) : 0
  const lastAmount = count > 0 ? round2(financed - installment * (count - 1)) : 0
  const lastDue = count > 0 && firstDue ? addPeriods(firstDue, frequency, count - 1) : undefined
  const credit = customer?.storeCredit ?? 0

  const submit = (print: boolean) => {
    if (busy) return
    if (!customer) { toast.error('Choose the customer'); return }
    if (!items.length || items.some((i) => !i.description.trim())) { toast.error('Add the phone or tablet being sold'); return }
    if (items.some((i) => i.unitPrice <= 0)) { toast.error('Every item needs a price'); return }
    const missing = lines.find((l) => { const p = db.products.find((x) => x.id === l.productId); return p?.trackSerial && !l.serial.trim() })
    if (missing) { toast.error(`Enter the IMEI / serial for ${missing.description}`); return }
    if (financed > 0.005 && installment <= 0) { toast.error('Set the payment plan'); return }
    if (financed > 0.005 && !firstDue) { toast.error('Choose the date of the first payment'); return }
    setBusy(true)
    const res = createInvoice({ customerId: customer.id, registerId: actor.registerId, userId: actor.userId, items, downPayment: downNum, downMethod, frequency, installment, firstDueAt: firstDue || isoDay(), notes })
    setBusy(false)
    if (!res.ok || !res.invoice) { toast.error(res.message ?? 'Could not create the invoice'); return }
    toast.success(`Invoice ${res.invoice.number} created for ${customer.name}`)
    if (print) printInvoice(res.invoice.id)
    onCreated(res.invoice)
  }

  return (
    <Modal open={open} onClose={onClose} size="xl" title="New invoice" subtitle="A phone or tablet on account, paid in regular instalments"
      footer={<><button className="btn-secondary mr-auto" onClick={onClose}>Cancel</button><button className="btn-secondary" disabled={busy} onClick={() => submit(false)}>Save invoice</button><button className="btn-primary" disabled={busy} onClick={() => submit(true)}><Printer size={15} /> Save &amp; print invoice</button></>}>
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-5 pb-2">
        <div className="space-y-4 min-w-0">
          <div>
            <div className="label">Bill to</div>
            <CustomerPicker value={custId} onChange={setCustId} />
          </div>
          <div>
            <div className="label">Items</div>
            {lines.length > 0 && (
              <div className="rounded-lg border border-slate-200 divide-y divide-slate-100 mb-2">
                {lines.map((l) => {
                  const p = l.productId ? db.products.find((x) => x.id === l.productId) : undefined
                  const listId = `serials-${l.key}`
                  return (
                    <div key={l.key} className="p-2.5 grid grid-cols-12 gap-2 items-center">
                      <Input className="col-span-12 sm:col-span-5" value={l.description} onChange={(e) => patch(l.key, { description: e.target.value })} placeholder="Description, e.g. iPhone 13 128GB" aria-label="Description" />
                      <Input className="col-span-6 sm:col-span-3 font-mono text-xs" value={l.serial} onChange={(e) => patch(l.key, { serial: e.target.value })} placeholder="IMEI / serial" list={p?.serials.length ? listId : undefined} aria-label="IMEI or serial" />
                      {p?.serials.length ? <datalist id={listId}>{p.serials.map((s) => <option key={s} value={s} />)}</datalist> : null}
                      <Input className="col-span-2 sm:col-span-1 text-center !px-1" type="number" min={1} value={l.qty} onChange={(e) => patch(l.key, { qty: e.target.value })} aria-label="Quantity" />
                      <div className="col-span-3 sm:col-span-2 relative"><span className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400 text-xs">{settings.currencySymbol}</span><Input className="pl-5 tabular-nums" type="number" min={0} step="0.01" value={l.price} onChange={(e) => patch(l.key, { price: e.target.value })} placeholder="0.00" aria-label="Price" /></div>
                      <button type="button" className="col-span-1 h-9 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} aria-label="Remove item"><Trash2 size={15} /></button>
                      <div className="col-span-12 flex items-center gap-3 text-[11px] text-slate-500">
                        <Toggle checked={l.taxable} onChange={(v) => patch(l.key, { taxable: v })} label={<span className="text-[11px]">{settings.taxName} applies</span>} />
                        {p && <span>{p.stock} in stock{p.trackSerial ? ' · IMEI tracked' : ''}</span>}
                        {!p && <span>Not from the catalog (stock is not changed)</span>}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
            <div className="relative"><Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><Input value={pq} onChange={(e) => setPq(e.target.value)} placeholder="Find a phone or tablet by name, SKU or IMEI" className="pl-9" /></div>
            <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {products.map((p) => (
                <button key={p.id} type="button" disabled={p.stock <= 0 && !settings.allowOversell} onClick={() => addProduct(p)} className="flex items-center gap-2.5 rounded-lg border border-slate-200 px-2.5 py-2 text-left hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed">
                  <span className="w-8 h-8 rounded-md bg-slate-100 flex items-center justify-center text-base shrink-0">{p.emoji}</span>
                  <span className="min-w-0 flex-1"><span className="block text-sm font-medium text-slate-800 truncate">{p.name}</span><span className="block text-[11px] text-slate-500">{p.stock > 0 ? `${p.stock} in stock` : 'Out of stock'}</span></span>
                  <span className="text-sm font-semibold tabular-nums shrink-0">{money(p.price)}</span>
                </button>
              ))}
            </div>
            <button type="button" className="btn-ghost !px-2 text-xs mt-2" onClick={() => setLines((ls) => [...ls, blankLine()])}><Plus size={13} /> Add an item that is not in the catalog</button>
          </div>
          <Field label="Notes (printed on the invoice)"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} className="min-h-[56px]" placeholder="Condition, accessories included, agreement details…" /></Field>
        </div>

        <div className="space-y-4">
          <div className="rounded-xl bg-slate-50 border border-slate-100 p-4 text-sm space-y-1.5">
            <div className="flex justify-between text-slate-600"><span>Subtotal</span><span className="tabular-nums">{money(totals.subtotal)}</span></div>
            <div className="flex justify-between text-slate-600"><span>{settings.taxName} ({settings.taxRate}%)</span><span className="tabular-nums">{money(totals.tax)}</span></div>
            <div className="flex justify-between font-bold text-slate-900 text-base pt-1.5 border-t border-slate-200"><span>Total</span><span className="tabular-nums">{money(totals.total)}</span></div>
          </div>
          <div>
            <Field label="Down payment today">
              <div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400">{settings.currencySymbol}</span><Input type="number" min={0} step="0.01" value={down} onChange={(e) => setDown(e.target.value)} placeholder="0.00" className="pl-7 h-11 text-lg font-bold tabular-nums" /></div>
            </Field>
            {downNum > 0 && <div className="mt-2"><MethodPicker value={downMethod} onChange={setDownMethod} credit={credit} /></div>}
          </div>
          <div className="rounded-xl border border-slate-200 p-4 space-y-3">
            <div className="flex items-center justify-between"><span className="text-sm font-semibold text-slate-800 inline-flex items-center gap-1.5"><CalendarClock size={15} /> Payment plan</span><span className="text-sm font-bold tabular-nums">{money(financed)}</span></div>
            <Segmented value={frequency} onChange={setFrequency} options={[{ value: 'weekly', label: 'Weekly' }, { value: 'biweekly', label: 'Bi-weekly' }, { value: 'monthly', label: 'Monthly' }]} />
            <div className="grid grid-cols-2 gap-2">
              <Field label="Number of payments"><Input type="number" min={1} step={1} value={planBy === 'count' ? planValue : String(count || '')} onChange={(e) => { setPlanBy('count'); setPlanValue(e.target.value) }} className="tabular-nums" /></Field>
              <Field label="Each payment"><Input type="number" min={0} step="0.01" value={planBy === 'amount' ? planValue : installment ? installment.toFixed(2) : ''} onChange={(e) => { setPlanBy('amount'); setPlanValue(e.target.value) }} className="tabular-nums" /></Field>
            </div>
            <Field label="First payment date"><Input type="date" value={firstDue} min={isoDay()} onChange={(e) => { setFirstDue(e.target.value); setDueTouched(true) }} /></Field>
            <div className="text-xs text-slate-600 rounded-lg bg-brand-50 text-brand-800 px-3 py-2">
              {financed <= 0.005 ? 'Paid in full today. No payments to schedule.' : count > 0 ? <><b>{count}</b> payment{count === 1 ? '' : 's'} of <b>{money(installment)}</b> {FREQUENCY_EVERY[frequency]}{count > 1 && Math.abs(lastAmount - installment) > 0.005 ? <> (last one {money(lastAmount)})</> : null}. First {dayLabel(firstDue)}{lastDue && count > 1 ? <>, last {dayLabel(lastDue)}</> : null}.</> : 'Enter the number of payments or the amount of each one.'}
            </div>
          </div>
        </div>
      </div>
    </Modal>
  )
}

// ─── Receive a payment on an invoice ────────────────────────────────────────
export function PaymentModal({ open, customerId, invoiceId, onClose, onPaid, actor }: { open: boolean; customerId?: string; invoiceId?: string; onClose: () => void; onPaid: (inv: Invoice, pay: InvoicePayment) => void; actor: Actor }) {
  const db = useDB((s) => s.db)
  const payInvoice = useDB((s) => s.payInvoice)
  const settings = db.settings
  const [custId, setCustId] = useState('')
  const [invId, setInvId] = useState('')
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [received, setReceived] = useState('')
  const [reference, setReference] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    const startInv = invoiceId ? db.invoices.find((i) => i.id === invoiceId) : undefined
    setCustId(startInv?.customerId ?? customerId ?? ''); setInvId(invoiceId ?? ''); setAmount(''); setMethod('cash'); setReceived(''); setReference(''); setNote(''); setBusy(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, customerId, invoiceId])

  const customer = db.customers.find((c) => c.id === custId)
  const openInvoices = useMemo(() => db.invoices.filter((i) => i.customerId === custId && i.status === 'open').sort((a, b) => (invoiceDue(a).next?.dueAt ?? '9').localeCompare(invoiceDue(b).next?.dueAt ?? '9')), [db.invoices, custId])
  const inv = openInvoices.find((i) => i.id === invId) ?? (openInvoices.length ? openInvoices[0] : undefined)
  const due = inv ? invoiceDue(inv) : undefined
  // suggest what is owed today, else the next instalment
  const suggested = inv && due ? (due.dueNow > 0 ? due.dueNow : Math.min(due.nextAmount || inv.balance, inv.balance)) : 0
  useEffect(() => { if (open && inv) setAmount(suggested ? suggested.toFixed(2) : '') /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [open, inv?.id])

  const amountNum = round2(num(amount))
  const credit = customer?.storeCredit ?? 0
  const receivedNum = received === '' ? amountNum : num(received)
  const change = method === 'cash' ? round2(Math.max(0, receivedNum - amountNum)) : 0
  const tooMuch = !!inv && amountNum > inv.balance + 0.005
  const short = method === 'cash' && received !== '' && receivedNum + 0.005 < amountNum
  const noCredit = method === 'store_credit' && amountNum > credit + 0.005

  const submit = () => {
    if (busy || !inv) return
    if (amountNum <= 0) { toast.error('Enter the amount received'); return }
    if (tooMuch) { toast.error(`The balance is only ${money(inv.balance)}`); return }
    if (short) { toast.error('Cash received is less than the payment'); return }
    setBusy(true)
    const res = payInvoice({ invoiceId: inv.id, amount: amountNum, method, reference, note, userId: actor.userId, registerId: actor.registerId })
    setBusy(false)
    if (!res.ok || !res.invoice || !res.payment) { toast.error(res.message ?? 'Could not record the payment'); return }
    toast.success(res.invoice.status === 'paid' ? `${res.invoice.number} is paid in full` : `${money(amountNum)} received · balance ${money(res.invoice.balance)}`)
    printPayment(res.invoice.id, res.payment.id)
    onPaid(res.invoice, res.payment)
  }
  const chip = (label: string, v: number) => v > 0 && <button key={label} type="button" className={cx('rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors', Math.abs(amountNum - v) < 0.005 ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50')} onClick={() => setAmount(v.toFixed(2))}>{label} <span className="tabular-nums">{money(v)}</span></button>

  return (
    <Modal open={open} onClose={onClose} size="lg" title="Receive payment" subtitle="The receipt prints as soon as the payment is recorded"
      footer={<><button className="btn-secondary mr-auto" onClick={onClose}>Cancel</button><button className="btn-success" disabled={busy || !inv || amountNum <= 0 || tooMuch || short || noCredit} onClick={submit}><HandCoins size={15} /> Record {money(amountNum)} &amp; print receipt</button></>}>
      <div className="space-y-4 pb-2">
        <div>
          <div className="label">Customer</div>
          <CustomerPicker value={custId} onChange={(id) => { setCustId(id); setInvId('') }} onlyWithBalance />
        </div>
        {customer && !openInvoices.length && <div className="rounded-lg bg-emerald-50 text-emerald-800 text-sm px-3 py-3">{customer.name} has no open invoice. Nothing is owed.</div>}
        {inv && due && (
          <>
            {openInvoices.length > 1 && (
              <div>
                <div className="label">Invoice</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {openInvoices.map((i) => (
                    <button key={i.id} type="button" onClick={() => setInvId(i.id)} className={cx('rounded-lg border px-3 py-2 text-left transition-colors', inv.id === i.id ? 'border-brand-600 bg-brand-50 ring-2 ring-brand-500/20' : 'border-slate-200 hover:bg-slate-50')}>
                      <div className="flex items-center justify-between gap-2"><span className="font-mono text-xs font-bold text-slate-800">{i.number}</span><InvoiceStateBadge inv={i} /></div>
                      <div className="text-sm text-slate-700 truncate mt-0.5">{i.items.map((x) => x.description).join(', ')}</div>
                      <div className="text-xs text-slate-500">Balance <b className="text-slate-800">{money(i.balance)}</b></div>
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="rounded-xl bg-slate-50 border border-slate-100 p-3.5 grid grid-cols-3 gap-3 text-sm">
              <div><div className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">Invoice</div><div className="font-mono font-bold text-slate-900">{inv.number}</div><div className="text-xs text-slate-500 truncate">{inv.items.map((x) => x.description).join(', ')}</div></div>
              <div><div className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">Balance</div><div className="font-bold text-slate-900 tabular-nums">{money(inv.balance)}</div><div className="text-xs text-slate-500">of {money(inv.total)}</div></div>
              <div><div className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">{due.overdueAmount > 0 ? 'Past due' : 'Next payment'}</div><div className={cx('font-bold tabular-nums', due.overdueAmount > 0 ? 'text-red-600' : 'text-slate-900')}>{money(due.overdueAmount > 0 ? due.overdueAmount : due.nextAmount)}</div><div className="text-xs text-slate-500">{due.next ? dayLabel(due.next.dueAt) : '—'} · {FREQUENCY_LABELS[inv.frequency]}</div></div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <Field label="Amount received">
                  <div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400">{settings.currencySymbol}</span><Input autoFocus type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className={cx('pl-7 h-12 text-xl font-bold tabular-nums', tooMuch && 'border-red-400')} onKeyDown={(e) => { if (e.key === 'Enter') submit() }} /></div>
                </Field>
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {chip('Due now', due.dueNow)}
                  {due.dueNow <= 0 || Math.abs(due.dueNow - due.nextAmount) > 0.005 ? chip('Next payment', Math.min(due.nextAmount, inv.balance)) : null}
                  {chip('Pay off', inv.balance)}
                </div>
                {tooMuch && <div className="text-xs text-red-600 mt-1.5">More than the balance of {money(inv.balance)}.</div>}
              </div>
              <div>
                <div className="label">Paid with</div>
                <MethodPicker value={method} onChange={setMethod} credit={credit} />
                {method === 'cash' && (
                  <div className="mt-3 flex items-end gap-3">
                    <Field label="Cash handed over" className="flex-1"><Input type="number" min={0} step="0.01" value={received} onChange={(e) => setReceived(e.target.value)} placeholder={amountNum ? amountNum.toFixed(2) : '0.00'} className={cx('tabular-nums', short && 'border-red-400')} /></Field>
                    <div className="pb-2 text-sm text-slate-600">Change <b className="text-slate-900 tabular-nums">{money(change)}</b></div>
                  </div>
                )}
                {method === 'store_credit' && <div className={cx('mt-3 text-xs rounded-lg px-3 py-2', noCredit ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-800')}>Store credit available: <b>{money(credit)}</b>{noCredit ? '. Not enough for this payment.' : ''}</div>}
                {method !== 'cash' && method !== 'store_credit' && <Field label="Reference (optional)" className="mt-3"><Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder={method === 'card' ? 'Last 4 digits or approval code' : 'Transfer or confirmation number'} /></Field>}
              </div>
            </div>
            <Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Printed on the receipt" /></Field>
            {inv.balance - amountNum <= 0.005 && amountNum > 0 && !tooMuch && <div className="rounded-lg bg-emerald-50 text-emerald-800 text-sm px-3 py-2 font-medium">This payment clears the invoice.</div>}
          </>
        )}
      </div>
    </Modal>
  )
}

// ─── Invoice document (side drawer) ─────────────────────────────────────────
export function InvoiceDrawer({ invoiceId, onClose, onPay, authorizeVoid, actor }: {
  invoiceId?: string; onClose: () => void; onPay: (inv: Invoice) => void; actor: Actor
  /** Return false to stop the void (e.g. when a manager PIN was not given). */
  authorizeVoid?: (inv: Invoice) => Promise<boolean>
}) {
  const db = useDB((s) => s.db)
  const voidInvoice = useDB((s) => s.voidInvoice)
  const inv = invoiceId ? db.invoices.find((i) => i.id === invoiceId) : undefined
  const [voiding, setVoiding] = useState(false)
  const [reason, setReason] = useState('')
  const [restock, setRestock] = useState(true)
  useEffect(() => { setVoiding(false); setReason(''); setRestock(true) }, [invoiceId])
  const customer = inv ? db.customers.find((c) => c.id === inv.customerId) : undefined
  const sch = inv ? schedule(inv) : []
  const due = inv ? invoiceDue(inv) : undefined
  const s = db.settings
  const pct = inv && inv.total > 0 ? Math.min(100, (inv.paid / inv.total) * 100) : 0

  const doVoid = async () => {
    if (!inv) return
    if (!reason.trim()) { toast.error('A reason is required'); return }
    if (authorizeVoid && !(await authorizeVoid(inv))) return
    const res = voidInvoice(inv.id, actor.userId, reason.trim(), restock)
    if (!res.ok) { toast.error(res.message ?? 'Could not void the invoice'); return }
    toast.success(res.credited ? `Invoice voided. ${money(res.credited)} moved to store credit.` : 'Invoice voided')
    setVoiding(false)
  }

  return (
    <Drawer open={!!inv} onClose={onClose} width="max-w-2xl" title={inv ? <span className="inline-flex items-center gap-2"><FileText size={17} /> {inv.number} <InvoiceStateBadge inv={inv} /></span> : ''}
      footer={inv && <>
        {inv.status !== 'void' && <button className="btn-ghost text-red-600 hover:bg-red-50 mr-auto" onClick={() => setVoiding(true)}><Ban size={14} /> Void</button>}
        <button className="btn-secondary" onClick={() => printInvoice(inv.id)}><Printer size={15} /> Print invoice</button>
        {inv.status === 'open' && <button className="btn-success" onClick={() => onPay(inv)}><HandCoins size={15} /> Receive payment</button>}
      </>}>
      {inv && due && (
        <div className="space-y-5">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-start justify-between gap-4 pb-4 border-b-2 border-slate-900">
              <div><div className="font-extrabold text-slate-900">{s.storeName}</div><div className="text-xs text-slate-500">{[s.address, s.phone].filter(Boolean).join(' · ')}</div></div>
              <div className="text-right"><div className="text-xl font-extrabold tracking-wide text-slate-900">INVOICE</div><div className="font-mono text-sm font-bold">{inv.number}</div><div className="text-xs text-slate-500">{fmtDate(inv.createdAt)}</div></div>
            </div>
            <div className="grid grid-cols-2 gap-4 mt-4 text-sm">
              <div><div className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">Bill to</div><div className="font-semibold text-slate-900">{customer?.name ?? 'Customer'}</div><div className="text-xs text-slate-500">{customer?.phone}</div>{customer && <div className="text-xs text-slate-500"><PlaceLine customer={customer} /></div>}</div>
              <div><div className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">Payment plan</div>{inv.installment > 0 ? <><div className="font-semibold text-slate-900">{money(inv.installment)} {FREQUENCY_EVERY[inv.frequency]}</div><div className="text-xs text-slate-500">First {dayLabel(inv.firstDueAt)}{due.lastDueAt ? ` · last ${dayLabel(due.lastDueAt)}` : ''}</div></> : <div className="font-semibold text-slate-900">Paid at purchase</div>}<div className="text-xs text-slate-500">Sold by {db.users.find((u) => u.id === inv.userId)?.name ?? '—'}</div></div>
            </div>
            <table className="w-full text-sm mt-4">
              <thead><tr className="text-[11px] uppercase tracking-wide text-slate-400 border-b border-slate-200"><th className="text-left font-semibold py-1.5">Item</th><th className="text-center font-semibold">Qty</th><th className="text-right font-semibold">Amount</th></tr></thead>
              <tbody>{inv.items.map((i) => <tr key={i.id} className="border-b border-slate-100"><td className="py-2"><div className="font-medium text-slate-800">{i.description}</div>{i.serial && <div className="font-mono text-[11px] text-slate-500">IMEI {i.serial}</div>}</td><td className="text-center tabular-nums">{i.qty}</td><td className="text-right tabular-nums">{money(i.qty * i.unitPrice)}</td></tr>)}</tbody>
            </table>
            <div className="ml-auto w-60 mt-3 text-sm space-y-1">
              <div className="flex justify-between text-slate-600"><span>Subtotal</span><span className="tabular-nums">{money(inv.subtotal)}</span></div>
              <div className="flex justify-between text-slate-600"><span>{s.taxName}</span><span className="tabular-nums">{money(inv.tax)}</span></div>
              <div className="flex justify-between font-semibold text-slate-900"><span>Total</span><span className="tabular-nums">{money(inv.total)}</span></div>
              <div className="flex justify-between text-emerald-700"><span>Paid</span><span className="tabular-nums">−{money(inv.paid)}</span></div>
              <div className="flex justify-between font-extrabold text-slate-900 text-base border-t-2 border-slate-900 pt-1.5"><span>Balance due</span><span className="tabular-nums">{money(inv.status === 'void' ? 0 : inv.balance)}</span></div>
            </div>
            <div className="mt-4"><div className="h-2 rounded-full bg-slate-100 overflow-hidden"><div className="h-full rounded-full bg-emerald-500" style={{ width: `${pct}%` }} /></div><div className="text-[11px] text-slate-500 mt-1">{pct.toFixed(0)}% paid</div></div>
            {inv.notes && <div className="mt-3 text-xs text-slate-600 rounded-lg bg-slate-50 px-3 py-2">{inv.notes}</div>}
            {inv.status === 'void' && <div className="mt-3 text-xs text-red-700 rounded-lg bg-red-50 px-3 py-2">Voided {fmtDateTime(inv.voidedAt)} · {inv.voidReason}</div>}
          </div>

          {sch.length > 0 && inv.status !== 'void' && (
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-400 mb-2">Payment schedule</div>
              <ul className="rounded-lg border border-slate-100 divide-y divide-slate-100">
                {sch.map((x) => (
                  <li key={x.n} className="px-3 py-2 text-sm flex items-center gap-3">
                    <span className="w-6 text-xs text-slate-400 tabular-nums">{x.n}</span>
                    <span className="flex-1 text-slate-700">{dayLabel(x.dueAt)}</span>
                    <span className="tabular-nums text-slate-800 font-medium">{money(x.amount)}</span>
                    <span className="w-24 text-right">{x.status === 'paid' ? <Badge tone="green">Paid</Badge> : x.status === 'overdue' ? <Badge tone="red">Past due</Badge> : x.status === 'due' ? <Badge tone="amber">Due today</Badge> : x.status === 'partial' ? <Badge tone="blue">Part paid</Badge> : <Badge tone="slate">Upcoming</Badge>}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-400 mb-2">Payments received</div>
            {!inv.payments.length ? <div className="text-sm text-slate-400">No payments yet.</div> : (
              <ul className="rounded-lg border border-slate-100 divide-y divide-slate-100">
                {[...inv.payments].reverse().map((p) => (
                  <li key={p.id} className="px-3 py-2 text-sm flex items-center gap-3">
                    <div className="min-w-0 flex-1"><div className="flex items-center gap-2"><span className="font-mono text-xs font-semibold text-slate-700">{p.number}</span><span className="text-xs text-slate-400">{fmtDateTime(p.createdAt)}</span></div><div className="text-xs text-slate-500">{PAYMENT_LABELS[p.method] ?? p.method}{p.kind === 'down' ? ' · down payment' : ''} · {db.users.find((u) => u.id === p.userId)?.name ?? '—'}</div></div>
                    <span className="font-semibold tabular-nums">{money(p.amount)}</span>
                    <button className="btn-ghost !px-2 !py-1" onClick={() => printPayment(inv.id, p.id)} title="Print payment receipt" aria-label={`Print receipt ${p.number}`}><Printer size={14} /></button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <Modal open={voiding} onClose={() => setVoiding(false)} size="sm" title={`Void ${inv.number}`} subtitle="The invoice is cancelled and nothing more is owed on it"
            footer={<><button className="btn-secondary" onClick={() => setVoiding(false)}>Cancel</button><button className="btn-danger" onClick={doVoid}><Ban size={14} /> Void invoice</button></>}>
            <div className="space-y-3 pb-2">
              {inv.paid > 0 && <div className="rounded-lg bg-emerald-50 text-emerald-800 text-sm px-3 py-2">The <b>{money(inv.paid)}</b> already paid goes to {customer?.name.split(' ')[0] ?? 'the customer'}'s store credit. No money is given back.</div>}
              <Field label="Reason" required><Textarea autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Device returned, entered by mistake…" className="min-h-[64px]" /></Field>
              <Toggle checked={restock} onChange={setRestock} label={<span className="text-sm">Device is back in the store (return it to stock)</span>} />
            </div>
          </Modal>
        </div>
      )}
    </Drawer>
  )
}

/** Totals across every account, for the KPI strips. */
export function useAccountTotals() {
  const invoices = useDB((s) => s.db.invoices)
  const customers = useDB((s) => s.db.customers)
  return useMemo(() => {
    const open = invoices.filter((i) => i.status === 'open')
    const today = isoDay()
    let overdue = 0, dueToday = 0
    const overdueCustomers = new Set<string>()
    open.forEach((i) => { const d = invoiceDue(i, today); overdue += d.overdueAmount; dueToday += d.dueNow - d.overdueAmount; if (d.overdueAmount > 0.005) overdueCustomers.add(i.customerId) })
    return {
      owed: round2(open.reduce((a, i) => a + i.balance, 0)), openCount: open.length, accounts: new Set(open.map((i) => i.customerId)).size,
      overdue: round2(overdue), overdueCustomers: overdueCustomers.size, dueToday: round2(dueToday),
      credit: round2(customers.reduce((a, c) => a + c.storeCredit, 0)), creditCustomers: customers.filter((c) => c.storeCredit > 0).length,
    }
  }, [invoices, customers])
}

export { accountSummary }
