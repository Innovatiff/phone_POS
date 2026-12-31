// Printable documents for the 80 mm receipt printer: sale receipts, customer invoices, payment
// receipts, store credit slips, account statements, repair tickets, purchase orders and the
// shift / end of day report. Each builder returns plain HTML; openPrint() puts it in its own
// window, sizes the page to the roll and opens the print dialog.
// (Letter size is used only by the admin Reports page, which prints itself.)
import type { Customer, Database, Invoice, InvoicePayment, PurchaseOrder, RepairTicket, Shift, Transaction } from './types'
import { PAYMENT_LABELS, CASH_DENOMINATIONS } from './pos'
import { FREQUENCY_EVERY, FREQUENCY_LABELS, accountSummary, customerPlace, invoiceDue, schedule } from './invoices'
import { fmtDate, fmtDateTime, fmtTime, money, round2, titleCase } from './utils'

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c)
const day = (d: string | undefined) => (d ? fmtDate(d.length <= 10 ? `${d}T12:00:00` : d) : '—')
const shortDay = (d: string | undefined) => (d ? fmtDate(d.length <= 10 ? `${d}T12:00:00` : d, 'MMM d, yy') : '—')

/** Paper roll width and the width the printer can actually print on (80 mm rolls print 72 mm). */
export const ROLL_MM = 80
export const PRINT_MM = 72

// Thermal printers print pure black at low resolution: no greys, no backgrounds, no thin hairlines.
const CSS = `
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#fff}
body{width:${PRINT_MM}mm;margin:0 auto;padding:3mm 0 6mm;font-family:Arial,Helvetica,"Segoe UI",sans-serif;font-size:12px;line-height:1.35;color:#000;-webkit-print-color-adjust:exact;print-color-adjust:exact;word-wrap:break-word;overflow-wrap:anywhere}
.c{text-align:center}.r{text-align:right}.b{font-weight:700}.sm{font-size:11px}.xs{font-size:10px}.lg{font-size:15px;font-weight:700}.xl{font-size:19px;font-weight:800}
.mono{font-family:"Courier New",Consolas,monospace}
.store{font-size:17px;font-weight:800;text-align:center;text-transform:uppercase;letter-spacing:.02em}
.title{font-size:15px;font-weight:800;text-align:center;letter-spacing:.06em;margin-top:1mm}
.hr{border-top:1px dashed #000;margin:2mm 0}.hr2{border-top:2px solid #000;margin:2mm 0}
.row{display:flex;justify-content:space-between;gap:3mm}.row>span:first-child{flex:1 1 auto;min-width:0}.row>span:last-child{flex:0 0 auto;text-align:right;white-space:nowrap}
.row.wrap>span:last-child{white-space:normal;max-width:62%}
.sec{font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.06em;margin:0 0 1mm}
.item{margin-bottom:1.5mm}.pre{white-space:pre-wrap}
.tag{display:inline-block;border:2px solid #000;padding:0 2mm;font-weight:800;letter-spacing:.06em}
table{width:100%;border-collapse:collapse}th{font-size:10px;text-transform:uppercase;text-align:left;font-weight:800;border-bottom:1px solid #000;padding:.6mm 0}td{padding:.6mm 0;vertical-align:top}
th.r,td.r{text-align:right;padding-left:1.5mm;white-space:nowrap}th.c,td.c{text-align:center}
.sign{margin-top:11mm;border-top:1px solid #000;padding-top:1mm;font-size:10px}
.foot{text-align:center;font-size:11px;margin-top:2mm;white-space:pre-wrap}
.cut{height:4mm}
@page{size:${ROLL_MM}mm 297mm;margin:0}
@media screen{html{background:#e2e8f0}body{background:#fff;margin:12px auto;padding:5mm 4mm 8mm;width:${ROLL_MM}mm;box-shadow:0 1px 6px rgba(0,0,0,.25)}}
`

/**
 * Opens the document in its own window and prints it. The page is made exactly as long as the
 * document, so the roll printer feeds and cuts once at the end instead of splitting it into pages.
 */
/** The complete page for one printed document. */
export function printPageHTML(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${CSS}</style></head><body>${body}<div class="cut"></div></body></html>`
}

/** Page length in millimetres for a document that is `px` CSS pixels tall on screen (the on-screen padding is the feed before the cut). */
export function rollLengthMm(px: number): number {
  return Math.min(3000, Math.max(50, Math.ceil((px * 25.4) / 96) + 1))
}

export function openPrint(title: string, body: string): boolean {
  const w = window.open('', '_blank', 'width=420,height=760')
  if (!w) return false
  w.document.write(printPageHTML(title, body))
  w.document.close()
  w.focus()
  setTimeout(() => {
    try {
      // the height of the document itself, never of the window: a short receipt must not feed a long strip of blank paper
      const px = w.document.body.offsetHeight
      const style = w.document.createElement('style')
      style.textContent = `@page{size:${ROLL_MM}mm ${rollLengthMm(px)}mm;margin:0}`
      w.document.head.appendChild(style)
      // close the window once the document has gone to the printer (or the dialog was cancelled),
      // so registers that print without a dialog do not pile up windows
      w.addEventListener('afterprint', () => { try { w.close() } catch { /* already closed */ } })
      w.print()
    } catch { /* window closed */ }
  }, 300)
  return true
}

const hr = '<div class="hr"></div>'
const hr2 = '<div class="hr2"></div>'
const row = (label: string, value: string, cls = '') => `<div class="row${cls ? ` ${cls}` : ''}"><span>${label}</span><span>${value}</span></div>`
const sec = (title: string) => `<div class="sec">${title}</div>`
const sign = (label: string) => `<div class="sign">${label}</div>`

/** Store name and contact, then the document title with its lines (number, date, status). */
function head(db: Database, docTitle: string, lines: string[] = [], withHeader = false): string {
  const s = db.settings
  return `<div class="store">${esc(s.storeName)}</div>
${[s.address, s.phone].filter(Boolean).map((x) => `<div class="c sm">${esc(x)}</div>`).join('')}
${withHeader && s.receiptHeader ? `<div class="c sm pre" style="margin-top:1mm">${esc(s.receiptHeader)}</div>` : ''}
${hr2}<div class="title">${esc(docTitle)}</div>${lines.join('')}${hr}`
}

function customerBlock(c: Customer | undefined, label = 'Customer'): string {
  const place = customerPlace(c)
  return `${sec(label)}<div class="b" style="font-size:13px">${esc(c?.name ?? 'Customer')}</div>${c?.phone ? `<div>${esc(c.phone)}</div>` : ''}${place ? `<div>${place.kind === 'farm' ? 'Farm: ' : ''}${esc(place.value)}</div>` : ''}${hr}`
}

// ─── Sale receipt ───────────────────────────────────────────────────────────
export function saleReceiptHTML(db: Database, tx: Transaction): string {
  const s = db.settings
  const cashier = db.users.find((u) => u.id === tx.userId)
  const customer = tx.customerId ? db.customers.find((c) => c.id === tx.customerId) : undefined
  const register = db.registers.find((r) => r.id === tx.registerId)
  const orig = tx.refundOf ? db.transactions.find((t) => t.id === tx.refundOf) : undefined
  const kind = tx.type === 'refund' ? 'RETURN' : tx.status === 'voided' ? 'VOIDED SALE' : 'SALE RECEIPT'
  return `
${head(db, kind, [`<div class="c mono b">${esc(tx.number)}</div>`], true)}
${orig ? row('Return of', esc(orig.number)) : ''}${row('Date', fmtDateTime(tx.createdAt))}${row('Register', esc(register?.name ?? tx.registerId))}${row('Served by', esc(cashier?.name ?? '—'))}${customer ? row('Customer', esc(customer.name), 'wrap') : ''}
${hr}
${tx.lines.map((l) => `<div class="item"><div class="b">${esc(l.name)}</div>${l.serial ? `<div class="mono sm">IMEI ${esc(l.serial)}</div>` : ''}${row(`${Math.abs(l.qty)} x ${money(l.unitPrice)}${l.unitPrice !== l.originalPrice ? ` (was ${money(l.originalPrice)})` : ''}${l.discountAmount !== 0 ? ` -${money(Math.abs(l.discountAmount))}` : ''}`, money(l.lineTotal))}</div>`).join('')}
${hr}
${row('Subtotal', money(tx.subtotal))}${tx.discountTotal !== 0 ? row(`Discounts${tx.promoCode ? ` (${esc(tx.promoCode)})` : ''}`, `-${money(Math.abs(tx.discountTotal))}`) : ''}${row(`${esc(s.taxName)} (${s.taxRate}%)`, money(tx.taxTotal))}
${hr2}${row('TOTAL', money(tx.total), 'xl')}${hr}
${tx.payments.map((p) => row(`${esc(PAYMENT_LABELS[p.method] ?? p.method)}${p.cardLast4 ? ` **** ${esc(p.cardLast4)}` : ''}${p.reference ? ` ${esc(p.reference)}` : ''}`, money(p.tendered ?? p.amount))).join('')}
${tx.change > 0 ? row('Change', money(tx.change), 'b') : ''}
${tx.type === 'refund' && customer ? `${hr}<div class="b">Returned to store credit.</div><div>${esc(customer.name)} now has ${money(customer.storeCredit)} store credit.</div>` : ''}
${tx.note ? `<div class="sm" style="margin-top:1mm">Note: ${esc(tx.note)}</div>` : ''}
${tx.status === 'voided' ? `<div class="c b" style="margin-top:2mm">*** VOIDED${tx.voidReason ? `: ${esc(tx.voidReason)}` : ''} ***</div>` : ''}
${hr}<div class="foot">${esc(s.receiptFooter)}</div>${s.website ? `<div class="c xs">${esc(s.website)}</div>` : ''}`
}

// ─── Invoice ────────────────────────────────────────────────────────────────
export function invoiceHTML(db: Database, inv: Invoice): string {
  const c = db.customers.find((x) => x.id === inv.customerId)
  const seller = db.users.find((u) => u.id === inv.userId)
  const sch = schedule(inv)
  const due = invoiceDue(inv)
  const s = db.settings
  const status = inv.status === 'paid' ? 'PAID IN FULL' : inv.status === 'void' ? 'VOID' : due.overdueAmount > 0 ? 'PAST DUE' : 'OPEN'
  const down = inv.payments.filter((p) => p.kind === 'down').reduce((a, p) => a + p.amount, 0)
  const stateOf = (x: (typeof sch)[number]) => (x.status === 'paid' ? 'Paid' : x.status === 'overdue' ? 'PAST DUE' : x.status === 'due' ? 'Due today' : x.status === 'partial' ? `Paid ${money(x.paid)}` : '')
  return `
${head(db, 'INVOICE', [`<div class="c mono lg">${esc(inv.number)}</div>`, `<div class="c" style="margin-top:1mm"><span class="tag">${status}</span></div>`])}
${row('Date', fmtDate(inv.createdAt))}${row('Sold by', esc(seller?.name ?? '—'))}
${hr}${customerBlock(c)}
${sec('Items')}
${inv.items.map((i) => `<div class="item"><div class="b">${esc(i.description)}</div>${i.serial ? `<div class="mono sm">IMEI ${esc(i.serial)}</div>` : ''}${row(`${i.qty} x ${money(i.unitPrice)}`, money(i.qty * i.unitPrice))}</div>`).join('')}
${hr}
${row('Subtotal', money(inv.subtotal))}${row(`${esc(s.taxName)} (${s.taxRate}%)${s.taxInclusive ? ' incl.' : ''}`, money(inv.tax))}${row('Total', money(inv.total), 'b')}
${down > 0 ? row('Down payment', `-${money(down)}`) : ''}${inv.paid - down > 0.005 ? row('Payments received', `-${money(inv.paid - down)}`) : ''}
${hr2}${row('BALANCE DUE', money(inv.status === 'void' ? 0 : inv.balance), 'xl')}${hr}
${sec('Payment plan')}
${inv.installment > 0 ? `<div class="lg">${money(inv.installment)} ${esc(FREQUENCY_EVERY[inv.frequency])}</div><div>First payment ${day(inv.firstDueAt)}</div>${due.lastDueAt ? `<div>Last payment ${day(due.lastDueAt)}</div>` : ''}<div>${sch.length} payment${sch.length === 1 ? '' : 's'} · ${FREQUENCY_LABELS[inv.frequency]}</div>` : '<div class="b">Paid at purchase</div>'}
${sch.length ? `${hr}${sec('Payment schedule')}<table><tbody>
${sch.map((x) => `<tr><td>${x.n}.</td><td>${shortDay(x.dueAt)}</td><td class="r">${money(x.amount)}</td><td class="r${x.status === 'overdue' || x.status === 'due' ? ' b' : ''}">${stateOf(x)}</td></tr>`).join('')}
</tbody></table>` : ''}
${inv.payments.length ? `${hr}${sec('Payments received')}
${inv.payments.map((p) => `<div class="item">${row(`<span class="mono">${esc(p.number)}</span>`, money(p.amount), 'b')}<div class="sm">${fmtDateTime(p.createdAt)} · ${esc(PAYMENT_LABELS[p.method] ?? p.method)}${p.kind === 'down' ? ' (down payment)' : ''}${p.reference ? ` · ${esc(p.reference)}` : ''}</div></div>`).join('')}` : ''}
${inv.notes ? `${hr}${sec('Notes')}<div>${esc(inv.notes)}</div>` : ''}
${inv.status === 'void' ? `${hr}${sec('Voided')}<div>${fmtDateTime(inv.voidedAt)}</div><div>${esc(inv.voidReason ?? '')}</div>` : ''}
${s.invoiceTerms ? `${hr}<div class="sm pre">${esc(s.invoiceTerms)}</div>` : ''}
${sign('Customer signature')}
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
${head(db, 'PAYMENT RECEIPT', [`<div class="c mono lg">${esc(pay.number)}</div>`, balanceAfter <= 0.005 ? '<div class="c" style="margin-top:1mm"><span class="tag">PAID IN FULL</span></div>' : ''])}
${row('Date', fmtDateTime(pay.createdAt))}${row('Received by', esc(taker?.name ?? '—'))}
${hr}${customerBlock(c, 'Received from')}
${sec('Applied to')}
<div class="mono b">${esc(inv.number)}</div>${inv.items.map((i) => `<div>${esc(i.description)}</div>${i.serial ? `<div class="mono sm">IMEI ${esc(i.serial)}</div>` : ''}`).join('')}
${hr2}${row(`PAID${pay.kind === 'down' ? ' (down payment)' : ''}`, money(pay.amount), 'xl')}${row('Method', esc(PAYMENT_LABELS[pay.method] ?? pay.method))}${pay.reference ? row('Reference', esc(pay.reference), 'wrap') : ''}${hr}
${row('Invoice total', money(inv.total))}${row('Paid before', money(round2(paidAfter - pay.amount)))}${row('This payment', money(pay.amount))}
${hr2}${row('Remaining balance', money(balanceAfter), 'lg')}
${isLast && inv.status === 'open' && due.next ? `${hr}${sec('Next payment')}<div class="lg">${money(due.nextAmount)}</div><div>due ${day(due.next.dueAt)} · ${FREQUENCY_LABELS[inv.frequency]} plan</div>${due.overdueAmount > 0 ? `<div class="b">${money(due.overdueAmount)} past due</div>` : ''}` : ''}
${pay.note ? `${hr}<div class="sm">Note: ${esc(pay.note)}</div>` : ''}
${sign('Customer signature')}
<div class="foot">Thank you for your payment.\n${esc(db.settings.storeName)}</div>`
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
${head(db, 'STORE CREDIT')}
${row('Date', fmtDateTime(slip.createdAt))}${row('By', esc(by?.name ?? '—'))}${approver && approver.id !== by?.id ? row('Approved by', esc(approver.name)) : ''}
${hr}${customerBlock(c, 'Credit for')}
${sec('Reason')}<div>${esc(slip.reason)}</div>
${hr2}${row(slip.amount >= 0 ? 'CREDIT ADDED' : 'CREDIT REMOVED', money(Math.abs(slip.amount)), 'xl')}${hr}
${row('Credit before', money(slip.before))}${row('Store credit now', money(slip.after), 'lg')}
${hr}<div class="sm">Store credit is spent in the store on any purchase or on an account payment. It is not paid out as money.</div>
${sign('Customer signature')}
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
${head(db, 'STATEMENT', [`<div class="c sm">As of ${fmtDate(new Date().toISOString())}</div>`, acct.overdueAmount > 0 ? '<div class="c" style="margin-top:1mm"><span class="tag">PAST DUE</span></div>' : ''])}
${customerBlock(customer, 'Account of')}
${row('BALANCE OWED', money(acct.balance), 'xl')}
${acct.overdueAmount > 0 ? row('Past due', money(acct.overdueAmount), 'b') : ''}${acct.nextDueAt ? row(`Next payment ${day(acct.nextDueAt)}`, money(acct.nextAmount)) : ''}${row('Store credit available', money(customer.storeCredit))}
${hr}${sec('Open invoices')}
${acct.open.length ? acct.open.map((i) => { const d = invoiceDue(i); return `<div class="item">${row(`<span class="mono b">${esc(i.number)}</span> ${shortDay(i.createdAt)}`, money(i.balance), 'b')}<div>${i.items.map((x) => esc(x.description)).join(', ')}</div><div class="sm">Total ${money(i.total)} · paid ${money(i.paid)}</div>${d.next ? `<div class="sm">Next ${money(d.nextAmount)} on ${day(d.next.dueAt)}${d.overdueAmount > 0 ? ' (past due)' : ''}</div>` : ''}</div>` }).join('') : '<div>No open invoices. Nothing is owed.</div>'}
${hr}${sec('Activity')}
${rows.length ? rows.map((r) => { running = round2(running + r.charge - r.payment); return `<div class="item">${row(`${shortDay(r.at)} <span class="mono">${esc(r.doc)}</span>`, r.charge ? money(r.charge) : `-${money(r.payment)}`)}<div class="sm">${esc(r.text)}</div>${row('<span class="sm">Balance</span>', `<span class="sm b">${money(running)}</span>`)}</div>` }).join('') : '<div>No invoices on this account yet.</div>'}
${db.settings.invoiceTerms ? `${hr}<div class="sm pre">${esc(db.settings.invoiceTerms)}</div>` : ''}
<div class="foot">${esc(db.settings.storeName)}${db.settings.phone ? ` · ${esc(db.settings.phone)}` : ''}</div>`
}

// ─── Repair ticket ──────────────────────────────────────────────────────────
export function repairTicketHTML(db: Database, t: RepairTicket): string {
  const c = db.customers.find((x) => x.id === t.customerId)
  const tech = t.technicianId ? db.users.find((u) => u.id === t.technicianId) : undefined
  return `
${head(db, 'REPAIR TICKET', [`<div class="c mono xl">${esc(t.number)}</div>`, `<div class="c" style="margin-top:1mm"><span class="tag">${esc(titleCase(t.status).toUpperCase())}</span></div>`])}
${row('Received', fmtDateTime(t.createdAt))}${row('Promised', t.promisedAt ? fmtDate(t.promisedAt) : '—')}${row('Technician', esc(tech?.name ?? 'Unassigned'))}
${hr}${sec('Customer')}<div class="b" style="font-size:13px">${esc(c?.name ?? 'Walk-in')}</div>${c?.phone ? `<div>${esc(c.phone)}</div>` : ''}
${hr}${sec('Device')}<div class="b">${esc(t.device)}</div>${t.imei ? `<div class="mono sm">IMEI ${esc(t.imei)}</div>` : ''}
${hr}${sec('Reported issue')}<div>${esc(t.issue)}</div>
${hr}${row('Estimate', money(t.estimate))}${row('Deposit paid', money(t.deposit))}
${hr2}${row('BALANCE DUE', t.paid ? 'PAID' : money(Math.max(0, t.estimate - t.deposit)), 'lg')}
${t.notes.length ? `${hr}${sec('Notes')}${t.notes.map((n) => `<div class="item"><div class="xs">${fmtDateTime(n.createdAt)}</div><div>${esc(n.text)}</div></div>`).join('')}` : ''}
${sign('Customer signature')}
<div class="foot">Please keep this ticket. Devices not collected within 60 days may be disposed of. Back up your device before the repair: data is not backed up by the store.</div>`
}

// ─── Purchase order ─────────────────────────────────────────────────────────
export function purchaseOrderHTML(db: Database, po: PurchaseOrder): string {
  const supplier = db.suppliers.find((s) => s.id === po.supplierId)
  const creator = db.users.find((u) => u.id === po.userId)
  const total = round2(po.lines.reduce((a, l) => a + l.qty * l.cost, 0))
  const units = po.lines.reduce((a, l) => a + l.qty, 0)
  return `
${head(db, 'PURCHASE ORDER', [`<div class="c mono lg">${esc(po.number)}</div>`, `<div class="c" style="margin-top:1mm"><span class="tag">${esc(titleCase(po.status).toUpperCase())}</span></div>`])}
${row('Date', fmtDate(po.createdAt))}${po.expectedAt ? row('Expected', day(po.expectedAt)) : ''}${po.receivedAt ? row('Received', fmtDate(po.receivedAt)) : ''}${row('Ordered by', esc(creator?.name ?? '—'))}
${hr}${sec('Vendor')}<div class="b" style="font-size:13px">${esc(supplier?.name ?? '—')}</div>${supplier?.contactName ? `<div>${esc(supplier.contactName)}</div>` : ''}${supplier?.phone ? `<div>${esc(supplier.phone)}</div>` : ''}${supplier?.email ? `<div>${esc(supplier.email)}</div>` : ''}
${hr}${sec('Items')}
${po.lines.map((l) => { const p = db.products.find((x) => x.id === l.productId); return `<div class="item"><div class="b">${esc(p?.name ?? 'Product')}</div>${p?.sku ? `<div class="mono sm">${esc(p.sku)}</div>` : ''}${row(`${l.qty} x ${money(l.cost)}${l.received ? ` · received ${l.received}` : ''}`, money(round2(l.qty * l.cost)))}</div>` }).join('')}
${hr}${row('Units', String(units))}
${hr2}${row('TOTAL', money(total), 'lg')}
${po.notes ? `${hr}${sec('Notes')}<div>${esc(po.notes)}</div>` : ''}
<div class="foot">${esc(db.settings.storeName)}</div>`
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
  const kind = (t: (typeof txs)[number]) => (t.status === 'voided' ? 'Voided' : t.type === 'refund' ? 'Return' : 'Sale')
  return `
${head(db, closed ? 'END OF DAY REPORT' : 'SHIFT REPORT (X)', [`<div class="c lg">${esc(reg?.name ?? shift.registerId)}</div>`])}
${row('Employee', esc(user?.name ?? '—'), 'b')}${row('Opened', fmtDateTime(shift.openedAt))}${row('Closed', closed ? fmtDateTime(shift.closedAt) : 'Still open')}${row('Printed', fmtDateTime(new Date().toISOString()))}
${hr2}
${closed ? `${row('Cash counted', money(counted))}${row('Cash expected', money(expected))}<div class="c xl" style="margin:1mm 0">${Math.abs(diff) < 0.005 ? 'DRAWER BALANCED' : diff > 0 ? `OVER BY ${money(diff)}` : `SHORT BY ${money(Math.abs(diff))}`}</div>` : row('Expected cash in drawer', money(expected), 'lg')}
${shift.notes ? `<div class="sm">${esc(shift.notes)}</div>` : ''}
${hr2}${sec('Totals')}
${row(`Sales (${sales.length})`, money(gross), 'lg')}${row(`Account payments (${shift.invoicePaymentsCount ?? 0})`, money(shift.invoicePayments ?? 0), 'b')}${row(`Returns to credit (${refunds.length})`, money(refundTotal))}${row('Money taken in', money(f.taken), 'lg')}
${hr}${sec('Sales summary')}
${row('Sales (incl. tax)', money(gross), 'b')}${row(`${esc(db.settings.taxName)} collected`, money(tax))}${row('Net of tax', money(round2(gross - tax)))}${row('Discounts given', money(discounts))}${row('Voided sales', String(voids.length))}${row('Returns (credited)', money(refundTotal))}${row(`New invoices (${newInvoices.length})`, money(round2(newInvoices.reduce((a, i) => a + i.total, 0))))}
${hr}${sec('Money received by method')}
${f.byMethod.length ? `<table><thead><tr><th>Method</th><th class="r">Sales</th><th class="r">Account</th><th class="r">Total</th></tr></thead><tbody>
${f.byMethod.map((x) => `<tr class="sm"><td>${esc(x.label)}</td><td class="r">${money(x.sales)}</td><td class="r">${money(x.account)}</td><td class="r b">${money(x.total)}</td></tr>`).join('')}
</tbody></table>` : '<div>No payments taken</div>'}
${hr}${sec('Cash drawer')}
${row('Opening float', money(shift.openingFloat))}${row('Cash sales', money(shift.cashSales))}${row('Cash account payments', money(f.invoiceCash))}${f.cashRefunds ? row('Cash refunds', money(f.cashRefunds)) : ''}${row('Paid in', money(f.payIns))}${row('Paid out', `-${money(f.payOuts)}`)}${row('Expected in drawer', money(expected), 'b')}${closed ? row('Counted', money(counted), 'b') + row('Difference', `${diff > 0 ? '+' : ''}${money(diff)}`, 'b') : ''}
${hr}${sec('Cash count by denomination')}
${den ? `<table><tbody>
${CASH_DENOMINATIONS.filter((d) => (den[String(d)] ?? 0) > 0).map((d) => `<tr><td>${money(d)}</td><td class="c">x ${den[String(d)]}</td><td class="r">${money(round2(d * (den[String(d)] ?? 0)))}</td></tr>`).join('') || '<tr><td colspan="3">Nothing counted</td></tr>'}
</tbody></table>${hr2}${row('Total counted', money(counted), 'lg')}` : `<div>${closed ? 'Closed with a total only (no denominations entered).' : 'Counted when the shift is closed.'}</div>`}
${shift.cashMovements.length ? `${hr}${sec('Cash movements')}
${shift.cashMovements.map((m) => `<div class="item">${row(`${fmtTime(m.createdAt)} ${m.type === 'in' ? 'Paid in' : 'Paid out'}`, `${m.type === 'in' ? '' : '-'}${money(m.amount)}`)}<div class="sm">${esc(m.reason)}</div></div>`).join('')}` : ''}
${acctPays.length ? `${hr}${sec('Account payments received')}
${acctPays.map(({ i, p }) => `<div class="item">${row(`${fmtTime(p.createdAt)} <span class="mono">${esc(p.number)}</span>`, money(p.amount), 'b')}<div class="sm">${esc(cname(i.customerId))}</div><div class="sm"><span class="mono">${esc(i.number)}</span> · ${esc(PAYMENT_LABELS[p.method] ?? p.method)}${p.kind === 'down' ? ' (down)' : ''}</div></div>`).join('')}` : ''}
${credits.length ? `${hr}${sec('Store credit added by hand')}
${credits.map((x) => `<div class="item">${row(`${fmtTime(x.createdAt)} ${esc(cname(x.customerId))}`, `${x.amount < 0 ? '-' : ''}${money(Math.abs(x.amount))}`, 'b wrap')}<div class="sm">${esc(x.reason)}</div><div class="sm">Approved by ${esc(uname(x.approvedBy) || uname(x.userId))}</div></div>`).join('')}
${row('Total', money(round2(credits.reduce((a, x) => a + x.amount, 0))), 'b')}` : ''}
${items.size ? `${hr}${sec('Items sold')}
${[...items.values()].sort((a, b) => b.total - a.total).map((x) => `<div class="item"><div>${esc(x.name)}</div>${row(`x ${x.qty}`, money(x.total))}</div>`).join('')}` : ''}
${hr}${sec('Transactions')}
${txs.length ? txs.map((t) => `<div class="item">${row(`${fmtTime(t.createdAt)} <span class="mono">${esc(t.number)}</span>`, money(t.total), t.status === 'voided' ? '' : 'b')}<div class="sm">${kind(t)} · ${esc(cname(t.customerId))}${t.payments.length ? ` · ${t.payments.map((p) => esc(PAYMENT_LABELS[p.method] ?? p.method)).join(' + ')}` : ''}</div></div>`).join('') : '<div>No transactions on this shift.</div>'}
${sign(`Employee: ${esc(user?.name ?? '')}`)}
${sign('Manager')}
<div class="foot">${esc(db.settings.storeName)} · ${esc(reg?.name ?? '')}\n${closed ? fmtDateTime(shift.closedAt) : 'open shift'}</div>`
}
