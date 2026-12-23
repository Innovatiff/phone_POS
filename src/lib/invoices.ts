// Customer invoices: a phone or tablet handed over now and paid off in regular instalments.
import type { Customer, Invoice, InvoiceItem, PlanFrequency, Settings } from './types'
import { round2 } from './utils'

export const FREQUENCY_LABELS: Record<PlanFrequency, string> = { weekly: 'Weekly', biweekly: 'Bi-weekly', monthly: 'Monthly' }
export const FREQUENCY_EVERY: Record<PlanFrequency, string> = { weekly: 'every week', biweekly: 'every 2 weeks', monthly: 'every month' }

/** Local calendar date as YYYY-MM-DD. */
export function isoDay(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
export function parseDay(day: string): Date {
  const [y, m, d] = day.slice(0, 10).split('-').map(Number)
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1)
}
export function addPeriods(day: string, frequency: PlanFrequency, n: number): string {
  const d = parseDay(day)
  if (frequency === 'monthly') d.setMonth(d.getMonth() + n)
  else d.setDate(d.getDate() + n * (frequency === 'weekly' ? 7 : 14))
  return isoDay(d)
}

export function invoiceTotals(items: Array<Pick<InvoiceItem, 'qty' | 'unitPrice' | 'taxable'>>, settings: Pick<Settings, 'taxRate' | 'taxInclusive'>) {
  const gross = round2(items.reduce((a, i) => a + i.qty * i.unitPrice, 0))
  const taxable = items.filter((i) => i.taxable).reduce((a, i) => a + i.qty * i.unitPrice, 0)
  const rate = settings.taxRate / 100
  if (settings.taxInclusive) {
    const tax = round2(taxable - taxable / (1 + rate))
    return { subtotal: round2(gross - tax), tax, total: gross }
  }
  const tax = round2(taxable * rate)
  return { subtotal: gross, tax, total: round2(gross + tax) }
}

export interface Installment {
  n: number
  dueAt: string // YYYY-MM-DD
  amount: number
  paid: number
  status: 'paid' | 'partial' | 'due' | 'overdue' | 'upcoming'
}

/** The payment schedule of an invoice, with each instalment marked against what has been paid so far. */
export function schedule(inv: Invoice, today: string = isoDay()): Installment[] {
  const down = round2(inv.payments.filter((p) => p.kind === 'down').reduce((a, p) => a + p.amount, 0))
  const financed = round2(inv.total - down)
  if (financed <= 0.005) return []
  const per = inv.installment > 0 ? inv.installment : financed
  let covered = round2(inv.payments.filter((p) => p.kind === 'installment').reduce((a, p) => a + p.amount, 0))
  const out: Installment[] = []
  let left = financed
  for (let i = 0; left > 0.005 && i < 520; i++) {
    const amount = round2(Math.min(per, left))
    left = round2(left - amount)
    const paid = round2(Math.min(amount, Math.max(0, covered)))
    covered = round2(covered - paid)
    const dueAt = addPeriods(inv.firstDueAt, inv.frequency, i)
    const settled = paid + 0.005 >= amount
    const status: Installment['status'] = settled ? 'paid' : dueAt < today ? 'overdue' : dueAt === today ? 'due' : paid > 0 ? 'partial' : 'upcoming'
    out.push({ n: i + 1, dueAt, amount, paid, status })
  }
  return out
}

export interface InvoiceDue {
  /** Next instalment that is not fully paid */
  next?: Installment
  /** Amount still owed on the next instalment */
  nextAmount: number
  /** Total owed on instalments whose date has passed */
  overdueAmount: number
  overdueCount: number
  /** What the customer should pay today: everything overdue plus today's instalment */
  dueNow: number
  lastDueAt?: string
}

export function invoiceDue(inv: Invoice, today: string = isoDay()): InvoiceDue {
  if (inv.status !== 'open') return { nextAmount: 0, overdueAmount: 0, overdueCount: 0, dueNow: 0 }
  const sch = schedule(inv, today)
  const unpaid = sch.filter((s) => s.status !== 'paid')
  const overdue = unpaid.filter((s) => s.status === 'overdue')
  const dueToday = unpaid.filter((s) => s.status === 'due')
  const overdueAmount = round2(overdue.reduce((a, s) => a + s.amount - s.paid, 0))
  const next = unpaid[0]
  return {
    next,
    nextAmount: next ? round2(next.amount - next.paid) : 0,
    overdueAmount,
    overdueCount: overdue.length,
    dueNow: round2(overdueAmount + dueToday.reduce((a, s) => a + s.amount - s.paid, 0)),
    lastDueAt: sch[sch.length - 1]?.dueAt,
  }
}

export type AccountState = 'none' | 'current' | 'due' | 'overdue'

export interface AccountSummary {
  open: Invoice[]
  balance: number
  overdueAmount: number
  dueNow: number
  nextDueAt?: string
  nextAmount: number
  state: AccountState
}

/** Everything a customer owes across their open invoices. */
export function accountSummary(invoices: Invoice[], customerId: string, today: string = isoDay()): AccountSummary {
  const open = invoices.filter((i) => i.customerId === customerId && i.status === 'open')
  let overdueAmount = 0, dueNow = 0, nextDueAt: string | undefined, nextAmount = 0
  for (const inv of open) {
    const d = invoiceDue(inv, today)
    overdueAmount += d.overdueAmount
    dueNow += d.dueNow
    if (d.next && (!nextDueAt || d.next.dueAt < nextDueAt)) { nextDueAt = d.next.dueAt; nextAmount = d.nextAmount }
  }
  const balance = round2(open.reduce((a, i) => a + i.balance, 0))
  const state: AccountState = !open.length ? 'none' : overdueAmount > 0.005 ? 'overdue' : dueNow > 0.005 ? 'due' : 'current'
  return { open, balance, overdueAmount: round2(overdueAmount), dueNow: round2(dueNow), nextDueAt, nextAmount, state }
}

/** An account with nothing open. */
export const NO_ACCOUNT: AccountSummary = { open: [], balance: 0, overdueAmount: 0, dueNow: 0, nextDueAt: undefined, nextAmount: 0, state: 'none' }

/** Every customer with an open invoice, in one pass over the invoices (a customer without one is not in the map). */
export function accountMap(invoices: Invoice[], today: string = isoDay()): Map<string, AccountSummary> {
  const byCustomer = new Map<string, Invoice[]>()
  for (const i of invoices) {
    if (i.status !== 'open') continue
    const list = byCustomer.get(i.customerId)
    if (list) list.push(i); else byCustomer.set(i.customerId, [i])
  }
  const out = new Map<string, AccountSummary>()
  byCustomer.forEach((list, id) => out.set(id, accountSummary(list, id, today)))
  return out
}

export function invoiceState(inv: Invoice, today: string = isoDay()): 'paid' | 'void' | 'overdue' | 'due' | 'current' {
  if (inv.status === 'paid') return 'paid'
  if (inv.status === 'void') return 'void'
  const d = invoiceDue(inv, today)
  return d.overdueAmount > 0.005 ? 'overdue' : d.dueNow > 0.005 ? 'due' : 'current'
}

/** Where the customer is: farm or address (only one is ever stored). */
export function customerPlace(c: Pick<Customer, 'address' | 'farm'> | undefined): { kind: 'farm' | 'address'; value: string } | undefined {
  if (!c) return undefined
  if (c.farm) return { kind: 'farm', value: c.farm }
  if (c.address) return { kind: 'address', value: c.address }
  return undefined
}
