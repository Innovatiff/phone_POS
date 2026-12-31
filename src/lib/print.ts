// Printable documents: customer invoices, payment receipts, account statements and the end-of-shift report.
// Each builder returns plain HTML; openPrint() puts it in its own window and opens the print dialog.
import type { Customer, Database, Invoice, InvoicePayment, Shift } from './types'
import { PAYMENT_LABELS, CASH_DENOMINATIONS } from './pos'
import { FREQUENCY_EVERY, FREQUENCY_LABELS, accountSummary, customerPlace, invoiceDue, schedule } from './invoices'
import { fmtDate, fmtDateTime, fmtTime, money, round2 } from './utils'

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c)
const day = (d: string | undefined) => (d ? fmtDate(d.length <= 10 ? `${d}T12:00:00` : d) : '—')

const CSS = `
*{box-sizing:border-box}
body{font-family:Inter,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;font-size:12.5px;line-height:1.45;color:#0f172a;margin:0;padding:28px 32px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
h1{font-size:26px;letter-spacing:.04em;margin:0;font-weight:800}
h2{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:#64748b;margin:22px 0 6px;font-weight:700}
table{width:100%;border-collapse:collapse}
th{font-size:10.5px;text-transform:uppercase;letter-spacing:.06em;color:#64748b;text-align:left;padding:7px 8px;border-bottom:2px solid #0f172a;font-weight:700}
td{padding:7px 8px;border-bottom:1px solid #e2e8f0;vertical-align:top}
.r{text-align:right}.c{text-align:center}.b{font-weight:700}.muted{color:#64748b}.small{font-size:11px}.mono{font-family:ui-monospace,Menlo,Consolas,monospace}
.head{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;padding-bottom:16px;border-bottom:3px solid #0f172a}
.store{font-size:18px;font-weight:800}
.grid{display:flex;gap:24px;margin-top:16px}.grid>div{flex:1}
.box{border:1px solid #e2e8f0;border-radius:8px;padding:10px 12px}
.totals{margin-left:auto;width:290px;margin-top:10px}.totals td{border:0;padding:4px 8px}
.totals .grand td{border-top:2px solid #0f172a;font-size:15px;font-weight:800;padding-top:8px}
.badge{display:inline-block;border:2px solid #0f172a;border-radius:6px;padding:2px 10px;font-weight:800;letter-spacing:.08em;font-size:12px}
.paid{border-color:#047857;color:#047857}.void{border-color:#b91c1c;color:#b91c1c}.over{border-color:#b45309;color:#b45309}
.sign{display:flex;gap:40px;margin-top:44px}.sign div{flex:1;border-top:1px solid #0f172a;padding-top:5px;font-size:11px;color:#64748b}
.terms{margin-top:18px;font-size:11px;color:#475569;white-space:pre-wrap}
.foot{margin-top:22px;text-align:center;font-size:11px;color:#94a3b8}
.kpis{display:flex;gap:10px;margin-top:14px}.kpis>div{flex:1;border:1px solid #e2e8f0;border-radius:8px;padding:9px 11px}
.kpis .v{font-size:17px;font-weight:800}.kpis .l{font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:#64748b}
.two{display:flex;gap:24px}.two>div{flex:1}
@page{margin:10mm}
@media print{body{padding:0}.noprint{display:none}}
`

export function openPrint(title: string, body: string): boolean {
  const w = window.open('', '_blank', 'width=900,height=1000')
  if (!w) return false
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${CSS}</style></head><body>${body}</body></html>`)
  w.document.close()
  w.focus()
  setTimeout(() => { try { w.print() } catch { /* window closed */ } }, 300)
  return true
}

function storeHead(db: Database, docTitle: string, right: string): string {
  const s = db.settings
  return `<div class="head"><div><div class="store">${esc(s.storeName)}</div><div class="muted small">${[s.address, s.phone, s.email, s.website].filter(Boolean).map(esc).join(' · ')}</div></div><div class="r"><h1>${esc(docTitle)}</h1>${right}</div></div>`
}

function customerBlock(c: Customer | undefined, label = 'Bill to'): string {
  const place = customerPlace(c)
  return `<div class="box"><h2 style="margin-top:0">${label}</h2><div class="b" style="font-size:14px">${esc(c?.name ?? 'Customer')}</div>${c?.phone ? `<div>${esc(c.phone)}</div>` : ''}${c?.email ? `<div>${esc(c.email)}</div>` : ''}${place ? `<div>${place.kind === 'farm' ? 'Farm: ' : ''}${esc(place.value)}</div>` : ''}</div>`
}

// ─── Invoice ────────────────────────────────────────────────────────────────
export function invoiceHTML(db: Database, inv: Invoice): string {
  const c = db.customers.find((x) => x.id === inv.customerId)
  const seller = db.users.find((u) => u.id === inv.userId)
  const sch = schedule(inv)
  const due = invoiceDue(inv)
  const s = db.settings
  const status = inv.status === 'paid' ? '<span class="badge paid">PAID IN FULL</span>' : inv.status === 'void' ? '<span class="badge void">VOID</span>' : due.overdueAmount > 0 ? '<span class="badge over">PAST DUE</span>' : '<span class="badge">OPEN</span>'
  const down = inv.payments.filter((p) => p.kind === 'down').reduce((a, p) => a + p.amount, 0)
  return `
${storeHead(db, 'INVOICE', `<div class="mono b" style="font-size:15px">${esc(inv.number)}</div><div class="muted small">Date ${fmtDate(inv.createdAt)}</div><div style="margin-top:6px">${status}</div>`)}
<div class="grid">${customerBlock(c)}
<div class="box"><h2 style="margin-top:0">Payment plan</h2>
${inv.installment > 0 ? `<div class="b" style="font-size:14px">${money(inv.installment)} ${esc(FREQUENCY_EVERY[inv.frequency])}</div><div>First payment ${day(inv.firstDueAt)}${due.lastDueAt ? ` · last ${day(due.lastDueAt)}` : ''}</div><div>${sch.length} payment${sch.length === 1 ? '' : 's'} · ${FREQUENCY_LABELS[inv.frequency]}</div>` : '<div class="b" style="font-size:14px">Paid at purchase</div>'}
<div class="muted small">Sold by ${esc(seller?.name ?? '—')}</div></div></div>
<h2>Items</h2>
<table><thead><tr><th>Description</th><th>IMEI / Serial</th><th class="c">Qty</th><th class="r">Price</th><th class="r">Amount</th></tr></thead><tbody>
${inv.items.map((i) => `<tr><td class="b">${esc(i.description)}</td><td class="mono small">${esc(i.serial ?? '—')}</td><td class="c">${i.qty}</td><td class="r">${money(i.unitPrice)}</td><td class="r">${money(i.qty * i.unitPrice)}</td></tr>`).join('')}
</tbody></table>
<table class="totals"><tbody>
<tr><td>Subtotal</td><td class="r">${money(inv.subtotal)}</td></tr>
<tr><td>${esc(s.taxName)} (${s.taxRate}%)${s.taxInclusive ? ' incl.' : ''}</td><td class="r">${money(inv.tax)}</td></tr>
<tr class="b"><td>Total</td><td class="r">${money(inv.total)}</td></tr>
${down > 0 ? `<tr><td>Down payment</td><td class="r">-${money(down)}</td></tr>` : ''}
${inv.paid - down > 0.005 ? `<tr><td>Payments received</td><td class="r">-${money(inv.paid - down)}</td></tr>` : ''}
<tr class="grand"><td>Balance due</td><td class="r">${money(inv.status === 'void' ? 0 : inv.balance)}</td></tr>
</tbody></table>
${sch.length ? `<h2>Payment schedule</h2><table><thead><tr><th>#</th><th>Due date</th><th class="r">Amount</th><th class="r">Paid</th><th>Status</th></tr></thead><tbody>
${sch.map((x) => `<tr><td>${x.n}</td><td>${day(x.dueAt)}</td><td class="r">${money(x.amount)}</td><td class="r">${x.paid > 0 ? money(x.paid) : '—'}</td><td class="${x.status === 'overdue' ? 'b' : ''}">${x.status === 'paid' ? 'Paid' : x.status === 'overdue' ? 'PAST DUE' : x.status === 'due' ? 'Due today' : x.status === 'partial' ? 'Part paid' : 'Upcoming'}</td></tr>`).join('')}
</tbody></table>` : ''}
${inv.payments.length ? `<h2>Payments received</h2><table><thead><tr><th>Receipt</th><th>Date</th><th>Method</th><th class="r">Amount</th></tr></thead><tbody>
${inv.payments.map((p) => `<tr><td class="mono">${esc(p.number)}</td><td>${fmtDateTime(p.createdAt)}</td><td>${esc(PAYMENT_LABELS[p.method] ?? p.method)}${p.kind === 'down' ? ' (down payment)' : ''}${p.reference ? ` · ${esc(p.reference)}` : ''}</td><td class="r">${money(p.amount)}</td></tr>`).join('')}
</tbody></table>` : ''}
${inv.notes ? `<h2>Notes</h2><div>${esc(inv.notes)}</div>` : ''}
${inv.status === 'void' ? `<h2>Voided</h2><div>${fmtDateTime(inv.voidedAt)} · ${esc(inv.voidReason ?? '')}</div>` : ''}
${s.invoiceTerms ? `<div class="terms">${esc(s.invoiceTerms)}</div>` : ''}
<div class="sign"><div>Customer signature</div><div>Date</div><div>Store representative</div></div>
<div class="foot">${esc(s.receiptFooter)}</div>`
}

// ─── Payment receipt ────────────────────────────────────────────────────────
export function paymentReceiptHTML(db: Database, inv: Invoice, pay: InvoicePayment): string {
  const c = db.customers.find((x) => x.id === inv.customerId)
  const taker = db.users.find((u) => u.id === pay.userId)
  const idx = inv.payments.findIndex((p) => p.id === pay.id)
  const paidAfter = round2(inv.payments.slice(0, idx + 1).reduce((a, p) => a + p.amount, 0))
  const balanceAfter = round2(Math.max(0, inv.total - paidAfter))
  const isLast = idx === inv.payments.length - 1
  const due = invoiceDue(inv)
  return `
${storeHead(db, 'PAYMENT RECEIPT', `<div class="mono b" style="font-size:15px">${esc(pay.number)}</div><div class="muted small">${fmtDateTime(pay.createdAt)}</div>${balanceAfter <= 0.005 ? '<div style="margin-top:6px"><span class="badge paid">PAID IN FULL</span></div>' : ''}`)}
<div class="grid">${customerBlock(c, 'Received from')}
<div class="box"><h2 style="margin-top:0">Applied to</h2><div class="b mono" style="font-size:14px">${esc(inv.number)}</div><div>${inv.items.map((i) => esc(i.description)).join(', ')}</div>${inv.items.filter((i) => i.serial).map((i) => `<div class="mono small muted">IMEI ${esc(i.serial)}</div>`).join('')}</div></div>
<div class="kpis">
<div><div class="l">Amount received</div><div class="v">${money(pay.amount)}</div></div>
<div><div class="l">Method</div><div class="v">${esc(PAYMENT_LABELS[pay.method] ?? pay.method)}</div></div>
<div><div class="l">Balance after payment</div><div class="v">${money(balanceAfter)}</div></div>
</div>
<table class="totals" style="width:340px"><tbody>
<tr><td>Invoice total</td><td class="r">${money(inv.total)}</td></tr>
<tr><td>Paid before this payment</td><td class="r">${money(round2(paidAfter - pay.amount))}</td></tr>
<tr class="b"><td>This payment${pay.kind === 'down' ? ' (down payment)' : ''}</td><td class="r">${money(pay.amount)}</td></tr>
<tr class="grand"><td>Remaining balance</td><td class="r">${money(balanceAfter)}</td></tr>
</tbody></table>
${pay.reference ? `<div class="small muted">Reference: ${esc(pay.reference)}</div>` : ''}${pay.note ? `<div class="small muted">Note: ${esc(pay.note)}</div>` : ''}
${isLast && inv.status === 'open' && due.next ? `<h2>Next payment</h2><div class="box"><span class="b" style="font-size:14px">${money(due.nextAmount)}</span> due <span class="b">${day(due.next.dueAt)}</span>${due.overdueAmount > 0 ? ` · <span class="b">${money(due.overdueAmount)} past due</span>` : ''} · ${FREQUENCY_LABELS[inv.frequency]} plan</div>` : ''}
<div class="sign"><div>Received by ${esc(taker?.name ?? '')}</div><div>Customer signature</div></div>
<div class="foot">Thank you for your payment. ${esc(db.settings.storeName)}</div>`
}

// ─── Store credit slip ──────────────────────────────────────────────────────
export interface CreditSlip { customerId: string; amount: number; before: number; after: number; reason: string; userId: string; approvedBy?: string; createdAt: string }

/** Store credit added by hand, as recorded in the activity log. */
export function manualCredits(db: Database, shiftId?: string): (CreditSlip & { id: string })[] {
  const out: (CreditSlip & { id: string })[] = []
  for (const a of db.activity) {
    if (a.action !== 'customer.credit' || !a.entityId || !a.meta) continue
    const m = a.meta as { amount?: number; before?: number; after?: number; reason?: string; approvedBy?: string; shiftId?: string }
    if (typeof m.amount !== 'number' || (shiftId && m.shiftId !== shiftId)) continue
    out.push({ id: a.id, customerId: a.entityId, amount: m.amount, before: m.before ?? 0, after: m.after ?? 0, reason: m.reason ?? '', userId: a.userId, approvedBy: m.approvedBy, createdAt: a.createdAt })
  }
  return out
}

export function creditSlipHTML(db: Database, slip: CreditSlip): string {
  const c = db.customers.find((x) => x.id === slip.customerId)
  const by = db.users.find((u) => u.id === slip.userId)
  const approver = slip.approvedBy ? db.users.find((u) => u.id === slip.approvedBy) : undefined
  return `
${storeHead(db, 'STORE CREDIT', `<div class="muted small">${fmtDateTime(slip.createdAt)}</div>`)}
<div class="grid">${customerBlock(c, 'Credit for')}
<div class="box"><h2 style="margin-top:0">Reason</h2><div>${esc(slip.reason)}</div></div></div>
<div class="kpis">
<div><div class="l">${slip.amount >= 0 ? 'Credit added' : 'Credit removed'}</div><div class="v">${money(Math.abs(slip.amount))}</div></div>
<div><div class="l">Credit before</div><div class="v">${money(slip.before)}</div></div>
<div><div class="l">Store credit now</div><div class="v">${money(slip.after)}</div></div>
</div>
<div class="box" style="margin-top:12px">Store credit is spent in the store on any purchase or on an account payment. It is not paid out as money.</div>
<div class="sign"><div>${esc(by?.name ?? '')}${approver && approver.id !== by?.id ? ` · approved by ${esc(approver.name)}` : ''}</div><div>Customer signature</div></div>
<div class="foot">${esc(db.settings.storeName)}</div>`
}

// ─── Account statement ──────────────────────────────────────────────────────
export function statementHTML(db: Database, customer: Customer): string {
  const invs = db.invoices.filter((i) => i.customerId === customer.id && i.status !== 'void').sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const acct = accountSummary(db.invoices, customer.id)
  const rows: Array<{ at: string; doc: string; text: string; charge: number; payment: number }> = []
  invs.forEach((i) => {
    rows.push({ at: i.createdAt, doc: i.number, text: i.items.map((x) => x.description).join(', '), charge: i.total, payment: 0 })
    i.payments.forEach((p) => rows.push({ at: p.createdAt, doc: p.number, text: `Payment on ${i.number} · ${PAYMENT_LABELS[p.method] ?? p.method}`, charge: 0, payment: p.amount }))
  })
  rows.sort((a, b) => a.at.localeCompare(b.at))
  let running = 0
  return `
${storeHead(db, 'STATEMENT', `<div class="muted small">As of ${fmtDate(new Date().toISOString())}</div>${acct.overdueAmount > 0 ? '<div style="margin-top:6px"><span class="badge over">PAST DUE</span></div>' : ''}`)}
<div class="grid">${customerBlock(customer, 'Account of')}
<div class="box"><h2 style="margin-top:0">Summary</h2><div>Balance owed <span class="b" style="font-size:15px">${money(acct.balance)}</span></div>${acct.overdueAmount > 0 ? `<div class="b">Past due ${money(acct.overdueAmount)}</div>` : ''}${acct.nextDueAt ? `<div>Next payment ${money(acct.nextAmount)} on ${day(acct.nextDueAt)}</div>` : ''}<div>Store credit available ${money(customer.storeCredit)}</div></div></div>
<h2>Open invoices</h2>
${acct.open.length ? `<table><thead><tr><th>Invoice</th><th>Date</th><th>Item</th><th class="r">Total</th><th class="r">Paid</th><th class="r">Balance</th><th>Next due</th></tr></thead><tbody>
${acct.open.map((i) => { const d = invoiceDue(i); return `<tr><td class="mono b">${esc(i.number)}</td><td>${fmtDate(i.createdAt)}</td><td>${i.items.map((x) => esc(x.description)).join(', ')}</td><td class="r">${money(i.total)}</td><td class="r">${money(i.paid)}</td><td class="r b">${money(i.balance)}</td><td>${d.next ? `${money(d.nextAmount)} · ${day(d.next.dueAt)}${d.overdueAmount > 0 ? ' (past due)' : ''}` : '—'}</td></tr>` }).join('')}
</tbody></table>` : '<div class="muted">No open invoices. Nothing is owed.</div>'}
<h2>Activity</h2>
${rows.length ? `<table><thead><tr><th>Date</th><th>Document</th><th>Description</th><th class="r">Charge</th><th class="r">Payment</th><th class="r">Balance</th></tr></thead><tbody>
${rows.map((r) => { running = round2(running + r.charge - r.payment); return `<tr><td>${fmtDate(r.at)}</td><td class="mono">${esc(r.doc)}</td><td>${esc(r.text)}</td><td class="r">${r.charge ? money(r.charge) : ''}</td><td class="r">${r.payment ? money(r.payment) : ''}</td><td class="r b">${money(running)}</td></tr>` }).join('')}
</tbody></table>` : '<div class="muted">No invoices on this account yet.</div>'}
${db.settings.invoiceTerms ? `<div class="terms">${esc(db.settings.invoiceTerms)}</div>` : ''}
<div class="foot">${esc(db.settings.storeName)} · ${esc(db.settings.phone)}</div>`
}

// ─── Shift figures & end-of-shift report ────────────────────────────────────
export interface ShiftFigures {
  cashRefunds: number
  payIns: number
  payOuts: number
  invoiceCash: number
  expectedCash: number
  byMethod: Array<{ method: string; label: string; sales: number; account: number; total: number }>
  taken: number
}

/** Everything that went through a shift's drawer, computed from the shift and its records. */
export function shiftFigures(db: Database, shift: Shift): ShiftFigures {
  const txs = db.transactions.filter((t) => t.shiftId === shift.id)
  const cashRefunds = round2(txs.filter((t) => t.type === 'refund').flatMap((t) => t.payments).filter((p) => p.method === 'cash').reduce((a, p) => a + p.amount, 0))
  const mv = (types: string[]) => round2(shift.cashMovements.filter((m) => types.includes(m.type)).reduce((a, m) => a + m.amount, 0))
  const payIns = mv(['in']), payOuts = mv(['out'])
  const invoiceCash = shift.invoiceCash ?? 0
  const expectedCash = round2(shift.openingFloat + shift.cashSales + invoiceCash + cashRefunds + payIns - payOuts)
  const m = new Map<string, { sales: number; account: number }>()
  const slot = (k: string) => { let x = m.get(k); if (!x) { x = { sales: 0, account: 0 }; m.set(k, x) } return x }
  txs.filter((t) => t.type === 'sale' && t.status !== 'voided').forEach((t) => t.payments.forEach((p) => { slot(p.method).sales += p.amount }))
  db.invoices.forEach((i) => i.payments.filter((p) => p.shiftId === shift.id).forEach((p) => { slot(p.method).account += p.amount }))
  const byMethod = [...m.entries()].map(([method, v]) => ({ method, label: PAYMENT_LABELS[method] ?? method, sales: round2(v.sales), account: round2(v.account), total: round2(v.sales + v.account) })).sort((a, b) => b.total - a.total)
  return { cashRefunds, payIns, payOuts, invoiceCash, expectedCash, byMethod, taken: round2(byMethod.reduce((a, x) => a + x.total, 0)) }
}

export function shiftReportHTML(db: Database, shift: Shift): string {
  const reg = db.registers.find((r) => r.id === shift.registerId)
  const user = db.users.find((u) => u.id === shift.userId)
  const f = shiftFigures(db, shift)
  const closed = shift.status === 'closed'
  const txs = db.transactions.filter((t) => t.shiftId === shift.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const sales = txs.filter((t) => t.type === 'sale' && t.status !== 'voided')
  const refunds = txs.filter((t) => t.type === 'refund')
  const voids = txs.filter((t) => t.status === 'voided')
  const gross = round2(sales.reduce((a, t) => a + t.total, 0))
  const tax = round2(sales.reduce((a, t) => a + t.taxTotal, 0))
  const discounts = round2(sales.reduce((a, t) => a + Math.abs(t.discountTotal), 0))
  const refundTotal = round2(Math.abs(refunds.reduce((a, t) => a + t.total, 0)))
  const acctPays = db.invoices.flatMap((i) => i.payments.filter((p) => p.shiftId === shift.id).map((p) => ({ i, p }))).sort((a, b) => a.p.createdAt.localeCompare(b.p.createdAt))
  const newInvoices = db.invoices.filter((i) => i.registerId === shift.registerId && i.createdAt >= shift.openedAt && (!shift.closedAt || i.createdAt <= shift.closedAt))
  const items = new Map<string, { name: string; qty: number; total: number }>()
  sales.forEach((t) => t.lines.forEach((l) => { const x = items.get(l.productId) ?? { name: l.name, qty: 0, total: 0 }; x.qty += l.qty; x.total = round2(x.total + l.lineTotal); items.set(l.productId, x) }))
  const den = shift.closingDenominations
  const counted = shift.closingCount ?? 0
  const expected = closed ? shift.expectedCash ?? f.expectedCash : f.expectedCash
  const diff = closed ? shift.difference ?? round2(counted - expected) : 0
  const cname = (id?: string) => db.customers.find((c) => c.id === id)?.name ?? 'Walk-in'
  const credits = manualCredits(db, shift.id)
  const uname = (id?: string) => db.users.find((u) => u.id === id)?.name ?? ''
  const line = (l: string, v: string, b = false) => `<tr${b ? ' class="b"' : ''}><td>${l}</td><td class="r">${v}</td></tr>`
  return `
${storeHead(db, closed ? 'END OF DAY REPORT' : 'SHIFT REPORT (X)', `<div class="b" style="font-size:14px">${esc(reg?.name ?? shift.registerId)}</div><div class="muted small">Printed ${fmtDateTime(new Date().toISOString())}</div>`)}
<div class="grid">
<div class="box"><h2 style="margin-top:0">Shift</h2><div class="b" style="font-size:14px">${esc(user?.name ?? '—')}</div><div>Opened ${fmtDateTime(shift.openedAt)}</div><div>${closed ? `Closed ${fmtDateTime(shift.closedAt)}` : 'Still open'}</div></div>
<div class="box"><h2 style="margin-top:0">Result</h2>${closed ? `<div>Cash counted <span class="b">${money(counted)}</span> · expected <span class="b">${money(expected)}</span></div><div class="b" style="font-size:15px">${Math.abs(diff) < 0.005 ? 'Drawer balanced' : diff > 0 ? `Over by ${money(diff)}` : `Short by ${money(Math.abs(diff))}`}</div>` : `<div>Expected cash in drawer <span class="b">${money(expected)}</span></div>`}${shift.notes ? `<div class="small muted">${esc(shift.notes)}</div>` : ''}</div>
</div>
<div class="kpis">
<div><div class="l">Sales</div><div class="v">${money(gross)}</div><div class="small muted">${sales.length} transaction${sales.length === 1 ? '' : 's'}</div></div>
<div><div class="l">Account payments</div><div class="v">${money(shift.invoicePayments ?? 0)}</div><div class="small muted">${shift.invoicePaymentsCount ?? 0} received</div></div>
<div><div class="l">Returns to credit</div><div class="v">${money(refundTotal)}</div><div class="small muted">${refunds.length} return${refunds.length === 1 ? '' : 's'}</div></div>
<div><div class="l">Money taken in</div><div class="v">${money(f.taken)}</div><div class="small muted">all methods</div></div>
</div>
<div class="two">
<div><h2>Sales summary</h2><table><tbody>
${line('Sales (incl. tax)', money(gross), true)}${line(`${esc(db.settings.taxName)} collected`, money(tax))}${line('Net of tax', money(round2(gross - tax)))}${line('Discounts given', money(discounts))}${line('Voided sales', String(voids.length))}${line('Returns (credited to customers)', money(refundTotal))}${line('New invoices on account', `${newInvoices.length} · ${money(round2(newInvoices.reduce((a, i) => a + i.total, 0)))}`)}
</tbody></table></div>
<div><h2>Money received by method</h2><table><thead><tr><th>Method</th><th class="r">Sales</th><th class="r">Account</th><th class="r">Total</th></tr></thead><tbody>
${f.byMethod.length ? f.byMethod.map((x) => `<tr><td>${esc(x.label)}</td><td class="r">${money(x.sales)}</td><td class="r">${money(x.account)}</td><td class="r b">${money(x.total)}</td></tr>`).join('') : '<tr><td colspan="4" class="muted">No payments taken</td></tr>'}
</tbody></table></div>
</div>
<div class="two">
<div><h2>Cash drawer</h2><table><tbody>
${line('Opening float', money(shift.openingFloat))}${line('Cash sales', money(shift.cashSales))}${line('Cash account payments', money(f.invoiceCash))}${f.cashRefunds ? line('Cash refunds', money(f.cashRefunds)) : ''}${line('Paid in', money(f.payIns))}${line('Paid out', `-${money(f.payOuts)}`)}${line('Expected in drawer', money(expected), true)}${closed ? line('Counted', money(counted), true) + line('Difference', `${diff > 0 ? '+' : ''}${money(diff)}`, true) : ''}
</tbody></table></div>
<div><h2>Cash count by denomination</h2>${den ? `<table><thead><tr><th>Denomination</th><th class="c">Count</th><th class="r">Amount</th></tr></thead><tbody>
${CASH_DENOMINATIONS.filter((d) => (den[String(d)] ?? 0) > 0).map((d) => `<tr><td>${money(d)}</td><td class="c">${den[String(d)]}</td><td class="r">${money(round2(d * (den[String(d)] ?? 0)))}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">Nothing counted</td></tr>'}
<tr class="b"><td>Total counted</td><td></td><td class="r">${money(counted)}</td></tr></tbody></table>` : `<div class="muted">${closed ? 'Closed with a total only (no denominations entered).' : 'Counted when the shift is closed.'}</div>`}</div>
</div>
${shift.cashMovements.length ? `<h2>Cash movements</h2><table><thead><tr><th>Time</th><th>Type</th><th>Reason</th><th class="r">Amount</th></tr></thead><tbody>
${shift.cashMovements.map((m) => `<tr><td>${fmtTime(m.createdAt)}</td><td>${m.type === 'in' ? 'Paid in' : 'Paid out'}</td><td>${esc(m.reason)}</td><td class="r">${m.type === 'in' ? '' : '-'}${money(m.amount)}</td></tr>`).join('')}
</tbody></table>` : ''}
${acctPays.length ? `<h2>Account payments received</h2><table><thead><tr><th>Time</th><th>Receipt</th><th>Customer</th><th>Invoice</th><th>Method</th><th class="r">Amount</th></tr></thead><tbody>
${acctPays.map(({ i, p }) => `<tr><td>${fmtTime(p.createdAt)}</td><td class="mono">${esc(p.number)}</td><td>${esc(cname(i.customerId))}</td><td class="mono">${esc(i.number)}</td><td>${esc(PAYMENT_LABELS[p.method] ?? p.method)}${p.kind === 'down' ? ' (down)' : ''}</td><td class="r">${money(p.amount)}</td></tr>`).join('')}
</tbody></table>` : ''}
${credits.length ? `<h2>Store credit added by hand</h2><table><thead><tr><th>Time</th><th>Customer</th><th>Reason</th><th>Approved by</th><th class="r">Amount</th></tr></thead><tbody>
${credits.map((x) => `<tr><td>${fmtTime(x.createdAt)}</td><td>${esc(cname(x.customerId))}</td><td>${esc(x.reason)}</td><td>${esc(uname(x.approvedBy) || uname(x.userId))}</td><td class="r">${x.amount < 0 ? '-' : ''}${money(Math.abs(x.amount))}</td></tr>`).join('')}
<tr class="b"><td colspan="4">Total</td><td class="r">${money(round2(credits.reduce((a, x) => a + x.amount, 0)))}</td></tr></tbody></table>` : ''}
${items.size ? `<h2>Items sold</h2><table><thead><tr><th>Item</th><th class="c">Qty</th><th class="r">Amount</th></tr></thead><tbody>
${[...items.values()].sort((a, b) => b.total - a.total).map((x) => `<tr><td>${esc(x.name)}</td><td class="c">${x.qty}</td><td class="r">${money(x.total)}</td></tr>`).join('')}
</tbody></table>` : ''}
<h2>Transactions</h2>
${txs.length ? `<table><thead><tr><th>Time</th><th>Number</th><th>Type</th><th>Customer</th><th>Paid by</th><th class="r">Total</th></tr></thead><tbody>
${txs.map((t) => `<tr><td>${fmtTime(t.createdAt)}</td><td class="mono">${esc(t.number)}</td><td>${t.status === 'voided' ? 'Voided sale' : t.type === 'refund' ? 'Return' : 'Sale'}</td><td>${esc(cname(t.customerId))}</td><td>${t.payments.map((p) => esc(PAYMENT_LABELS[p.method] ?? p.method)).join(' + ')}</td><td class="r">${money(t.total)}</td></tr>`).join('')}
</tbody></table>` : '<div class="muted">No transactions on this shift.</div>'}
<div class="sign"><div>Employee: ${esc(user?.name ?? '')}</div><div>Manager</div></div>
<div class="foot">${esc(db.settings.storeName)} · ${esc(reg?.name ?? '')} · ${closed ? fmtDateTime(shift.closedAt) : 'open shift'}</div>`
}
