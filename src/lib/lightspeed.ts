// Import of Lightspeed exports (Retail R-Series and X-Series) and of any other spreadsheet.
// Pure logic: read a file into a table, guess what it holds, match its columns to our fields,
// build a plan the admin can review, and apply the plan to the database in one step.
import type { Customer, Database, ID, Invoice, PlanFrequency, Product, Supplier } from './types'
import { nowISO, round2, uid } from './utils'

// ─── Reading files ───────────────────────────────────────────────────────────
export interface Table {
  headers: string[]
  rows: string[][]
  /** When several files were joined: where each one's rows are. */
  parts?: { name: string; rows: number }[]
}

/** Join files that have exactly the same columns (Lightspeed splits long lists into files of 1,000 rows). */
export function joinTables(a: Table, aName: string, b: Table, bName: string): Table {
  const parts = [...(a.parts ?? [{ name: aName, rows: a.rows.length }]), ...(b.parts ?? [{ name: bName, rows: b.rows.length }])]
  return { headers: a.headers, rows: [...a.rows, ...b.rows], parts }
}

/** File and line of a row of a joined table (line 1 is the header). */
export function rowOrigin(table: Table, row: number): { file?: string; line: number } {
  if (!table.parts) return { line: row }
  let n = row - 2
  for (const part of table.parts) { if (n < part.rows) return { file: part.name, line: n + 2 }; n -= part.rows }
  return { line: row }
}

/** CSV / TSV / semicolon files, with quoted fields that may contain line breaks. */
export function parseTable(text: string): Table {
  let src = text.replace(/^\uFEFF/, '')
  if (!src.trim()) return { headers: [], rows: [] }
  // Excel sometimes writes "sep=;" as the first line
  let delim = ''
  const sep = /^sep=(.)\r?\n/i.exec(src)
  if (sep) { delim = sep[1]!; src = src.slice(sep[0].length) }
  if (!delim) {
    const first = src.slice(0, src.search(/\r?\n/) === -1 ? src.length : src.search(/\r?\n/))
    const count = (d: string) => { let n = 0, q = false; for (const c of first) { if (c === '"') q = !q; else if (c === d && !q) n++ } return n }
    delim = [',', '\t', ';', '|'].map((d) => [d, count(d)] as const).sort((a, b) => b[1] - a[1])[0]![0]
  }
  const out: string[][] = []
  let row: string[] = [], cur = '', inQ = false
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!
    if (inQ) {
      if (c === '"') { if (src[i + 1] === '"') { cur += '"'; i++ } else inQ = false }
      else cur += c
    } else if (c === '"' && cur === '') inQ = true
    else if (c === delim) { row.push(cur); cur = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      row.push(cur); cur = ''
      out.push(row); row = []
    } else cur += c
  }
  if (cur !== '' || row.length) { row.push(cur); out.push(row) }
  return tidy(out)
}

function tidy(grid: string[][]): Table {
  const rows = grid.map((r) => r.map((c) => (c ?? '').trim())).filter((r) => r.some((c) => c !== ''))
  if (!rows.length) return { headers: [], rows: [] }
  // some reports start with a title line: the header is the first row with at least 2 filled cells
  let h = rows.findIndex((r) => r.filter((c) => c !== '').length >= 2)
  if (h < 0) h = 0
  const seen = new Map<string, number>()
  const headers = rows[h]!.map((name, i) => {
    const base = name || `Column ${i + 1}`
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    return n > 1 ? `${base} (${n})` : base
  })
  return { headers, rows: rows.slice(h + 1).map((r) => headers.map((_, i) => r[i] ?? '')) }
}

/** Excel .xlsx: a zip of XML files. Read with the browser's own inflate, no library needed. */
export async function parseXlsx(buf: ArrayBuffer): Promise<Table> {
  const bytes = new Uint8Array(buf)
  const view = new DataView(buf)
  const dec = new TextDecoder()
  let eocd = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 66000); i--) if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  if (eocd < 0) throw new Error('This file is not a valid Excel workbook')
  const count = view.getUint16(eocd + 10, true)
  let p = view.getUint32(eocd + 16, true)
  const entries = new Map<string, { method: number; size: number; offset: number }>()
  for (let i = 0; i < count; i++) {
    const method = view.getUint16(p + 10, true), size = view.getUint32(p + 20, true)
    const nameLen = view.getUint16(p + 28, true), extra = view.getUint16(p + 30, true), comment = view.getUint16(p + 32, true)
    const offset = view.getUint32(p + 42, true)
    entries.set(dec.decode(bytes.subarray(p + 46, p + 46 + nameLen)), { method, size, offset })
    p += 46 + nameLen + extra + comment
  }
  const read = async (name: string): Promise<string | undefined> => {
    const e = entries.get(name)
    if (!e) return undefined
    const start = e.offset + 30 + view.getUint16(e.offset + 26, true) + view.getUint16(e.offset + 28, true)
    const data = bytes.subarray(start, start + e.size)
    if (e.method === 0) return dec.decode(data)
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
    return await new Response(stream).text()
  }
  const xml = (s: string) => new DOMParser().parseFromString(s, 'application/xml')
  const sharedXml = await read('xl/sharedStrings.xml')
  const shared = sharedXml ? Array.from(xml(sharedXml).getElementsByTagName('si')).map((si) => Array.from(si.getElementsByTagName('t')).map((t) => t.textContent ?? '').join('')) : []
  const sheetName = Array.from(entries.keys()).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => a.length - b.length || a.localeCompare(b))[0]
  const sheetXml = sheetName ? await read(sheetName) : undefined
  if (!sheetXml) throw new Error('The workbook has no sheet to read')
  const grid: string[][] = []
  const colIndex = (ref: string) => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1 }
  for (const r of Array.from(xml(sheetXml).getElementsByTagName('row'))) {
    const line: string[] = []
    let next = 0
    for (const c of Array.from(r.getElementsByTagName('c'))) {
      const ref = c.getAttribute('r')
      const i = ref ? colIndex(ref) : next
      next = i + 1
      const t = c.getAttribute('t')
      const v = c.getElementsByTagName('v')[0]?.textContent ?? ''
      let val = v
      if (t === 's') val = shared[Number(v)] ?? ''
      else if (t === 'inlineStr') val = Array.from(c.getElementsByTagName('t')).map((x) => x.textContent ?? '').join('')
      else if (t === 'b') val = v === '1' ? 'TRUE' : 'FALSE'
      line[i] = val
    }
    grid.push(Array.from(line, (x) => x ?? ''))
  }
  return tidy(grid)
}

export async function readFile(file: File): Promise<Table> {
  const buf = await file.arrayBuffer()
  const head = new Uint8Array(buf.slice(0, 4))
  if (head[0] === 0x50 && head[1] === 0x4b) return parseXlsx(buf)
  if (head[0] === 0xd0 && head[1] === 0xcf) throw new Error('Old Excel format (.xls). Open it in Excel and save it as CSV or .xlsx, then drop it here again.')
  return parseTable(new TextDecoder().decode(buf))
}

// ─── What a file holds and which column is which ─────────────────────────────
export type ImportKind = 'products' | 'customers' | 'suppliers'
export const KIND_LABELS: Record<ImportKind, string> = { products: 'Products & stock', customers: 'Customers & balances', suppliers: 'Vendors' }

export interface FieldDef { key: string; label: string; required?: boolean; hint?: string; aliases: string[] }

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

export const FIELDS: Record<ImportKind, FieldDef[]> = {
  products: [
    { key: 'name', label: 'Item name', required: true, aliases: ['item', 'itemname', 'name', 'productname', 'description', 'itemdescription', 'title'] },
    { key: 'sku', label: 'SKU', aliases: ['customsku', 'sku', 'itemsku', 'productsku', 'manufactsku', 'manufacturersku'] },
    { key: 'barcode', label: 'Barcode (UPC)', aliases: ['upc', 'barcode', 'upccode', 'ean', 'gtin'] },
    { key: 'barcode2', label: 'Second barcode (EAN)', hint: 'Used when the first is empty', aliases: ['ean', 'ean13', 'manufactsku'] },
    { key: 'price', label: 'Selling price', aliases: ['price', 'defaultprice', 'retailprice', 'sellingprice', 'pricedefault', 'defaultpricevalue', 'unitprice', 'msrp'] },
    { key: 'cost', label: 'Cost', aliases: ['defaultcost', 'cost', 'supplyprice', 'avgcost', 'averagecost', 'unitcost'] },
    { key: 'stock', label: 'Quantity in stock', aliases: ['qty', 'quantity', 'quantityonhand', 'qoh', 'onhand', 'stock', 'inventory', 'currentinventory', 'instock', 'totalqoh'] },
    { key: 'category', label: 'Category', aliases: ['category', 'productcategory', 'producttype', 'type', 'department'] },
    { key: 'brand', label: 'Brand', aliases: ['brand', 'brandname', 'manufacturer'] },
    { key: 'supplier', label: 'Vendor', aliases: ['vendor', 'suppliername', 'supplier', 'defaultvendor', 'vendorname'] },
    { key: 'taxable', label: 'Taxable', hint: 'Yes/No, or a tax class', aliases: ['tax', 'taxable', 'taxclass', 'taxname'] },
    { key: 'reorder', label: 'Low-stock level', aliases: ['reorderpoint', 'reorderlevel', 'lowstockthreshold', 'minimumstock'] },
    { key: 'description', label: 'Description', aliases: ['longdescription', 'notes', 'note', 'description'] },
    { key: 'tags', label: 'Tags', aliases: ['tags', 'tag'] },
    { key: 'serialized', label: 'Has serial / IMEI', hint: 'Yes/No, or item type "serialized"', aliases: ['serialized', 'trackserial', 'hasserial', 'itemtype'] },
    { key: 'serials', label: 'Serial / IMEI numbers', aliases: ['serialnumbers', 'serials', 'imei', 'serialnumber', 'serial', 'imeis'] },
    { key: 'active', label: 'Active / archived', aliases: ['active', 'archived', 'enabled', 'isarchived'] },
    { key: 'externalId', label: 'Lightspeed ID', hint: 'Lets a second import update instead of duplicating', aliases: ['systemid', 'itemid', 'productid', 'id'] },
  ],
  customers: [
    { key: 'name', label: 'Full name', aliases: ['name', 'fullname', 'customername', 'customer'] },
    { key: 'firstName', label: 'First name', aliases: ['firstname', 'first', 'givenname'] },
    { key: 'lastName', label: 'Last name', aliases: ['lastname', 'last', 'surname', 'familyname'] },
    { key: 'company', label: 'Company', hint: 'Used as the name when there is no person name', aliases: ['company', 'companyname', 'business'] },
    { key: 'phone', label: 'Phone', aliases: ['mobile', 'mobilenumber', 'mobilephone', 'cell', 'cellphone', 'phone', 'phonenumber', 'phone1', 'home', 'homephone', 'telephone'] },
    { key: 'phone2', label: 'Other phone', hint: 'Used when the first is empty', aliases: ['home', 'homephone', 'work', 'workphone', 'phone', 'phone2', 'phonenumber'] },
    { key: 'email', label: 'Email', aliases: ['email', 'emailaddress', 'email1', 'primaryemail'] },
    { key: 'address1', label: 'Address', aliases: ['address1', 'address', 'street', 'streetaddress', 'shippingaddressstreetaddress', 'billingaddressstreetaddress', 'physicaladdress1', 'addressline1', 'postaladdress1'] },
    { key: 'address2', label: 'Address line 2', aliases: ['address2', 'shippingaddressaptsuiteetc', 'billingaddressaptsuiteetc', 'physicaladdress2', 'addressline2', 'postaladdress2'] },
    { key: 'suburb', label: 'Suburb / house', hint: 'For farm customers: the house or bunk', aliases: ['shippingaddresssuburb', 'billingaddresssuburb', 'suburb', 'physicalsuburb', 'postalsuburb'] },
    { key: 'city', label: 'City', hint: 'Or the farm, when the store writes the farm here', aliases: ['city', 'shippingaddresscity', 'billingaddresscity', 'physicalcity', 'town', 'postalcity'] },
    { key: 'state', label: 'State', aliases: ['state', 'shippingaddressprovincestate', 'billingaddressprovincestate', 'physicalstate', 'province', 'region', 'postalstate'] },
    { key: 'zip', label: 'ZIP', aliases: ['zip', 'zipcode', 'postcode', 'postalcode', 'shippingaddresspostcodezipcode', 'billingaddresspostcodezipcode', 'physicalpostcode', 'postalpostcode'] },
    { key: 'farm', label: 'Farm', hint: 'A customer with a farm keeps the farm, not the address', aliases: ['farm', 'farmname'] },
    { key: 'owed', label: 'Amount owed', hint: 'What the customer still owes on their account', aliases: ['balance', 'accountbalance', 'amountowed', 'owing', 'owed', 'balanceowed', 'balancedue', 'creditaccountbalance', 'outstanding', 'outstandingbalance', 'amountdue'] },
    { key: 'storeCredit', label: 'Store credit', hint: 'Credit the store owes the customer', aliases: ['storecredit', 'storecreditbalance', 'creditbalance', 'giftcardbalance'] },
    { key: 'notes', label: 'Notes', aliases: ['notes', 'note', 'comments', 'comment'] },
    { key: 'tags', label: 'Tags / type', aliases: ['tags', 'customertype', 'type', 'customergroup', 'group', 'customergroupname'] },
    { key: 'createdAt', label: 'Customer since', aliases: ['created', 'createdat', 'createtime', 'datecreated', 'customersince', 'createdate'] },
    { key: 'externalId', label: 'Lightspeed ID', hint: 'Lets a second import update instead of duplicating', aliases: ['customerid', 'customercode', 'systemid', 'id'] },
  ],
  suppliers: [
    { key: 'name', label: 'Vendor name', required: true, aliases: ['vendor', 'vendorname', 'name', 'suppliername', 'supplier', 'company', 'companyname'] },
    { key: 'contactFirst', label: 'Contact first name', aliases: ['contactfirstname', 'firstname', 'contact', 'contactname'] },
    { key: 'contactLast', label: 'Contact last name', aliases: ['contactlastname', 'lastname'] },
    { key: 'phone', label: 'Phone', aliases: ['phone', 'phonenumber', 'work', 'workphone', 'mobile', 'telephone'] },
    { key: 'email', label: 'Email', aliases: ['email', 'emailaddress'] },
    { key: 'address1', label: 'Address', aliases: ['address1', 'address', 'street', 'physicaladdress1'] },
    { key: 'city', label: 'City', aliases: ['city', 'physicalcity'] },
    { key: 'state', label: 'State', aliases: ['state', 'physicalstate'] },
    { key: 'zip', label: 'ZIP', aliases: ['zip', 'zipcode', 'postcode', 'physicalpostcode'] },
    { key: 'notes', label: 'Notes', aliases: ['notes', 'note', 'accountnumber'] },
    { key: 'externalId', label: 'Lightspeed ID', aliases: ['vendorid', 'supplierid', 'id'] },
  ],
}

export function detectKind(headers: string[]): ImportKind {
  const h = new Set(headers.map(norm))
  const has = (...keys: string[]) => keys.some((k) => h.has(k))
  const product = ['upc', 'ean', 'customsku', 'sku', 'manufactsku', 'defaultcost', 'supplyprice', 'retailprice', 'price', 'qty', 'item', 'handle'].filter((k) => h.has(k)).length
  const person = ['firstname', 'lastname', 'mobile', 'customerid', 'customercode', 'birthday', 'dateofbirth', 'customertype', 'customergroup'].filter((k) => h.has(k)).length
  if (product >= 2 && product >= person) return 'products'
  if (person >= 1 && !has('vendorid')) return 'customers'
  if (has('vendor', 'vendorname', 'vendorid', 'suppliername', 'supplier')) return 'suppliers'
  if (has('email', 'phone', 'name') && !has('price')) return 'customers'
  return 'products'
}

export type Mapping = Record<string, string | undefined>

/** Best guess of which column feeds which field. A column is given to one field only. */
export function autoMap(headers: string[], kind: ImportKind): Mapping {
  const byNorm = new Map<string, string>()
  headers.forEach((h) => { const n = norm(h); if (!byNorm.has(n)) byNorm.set(n, h) })
  const used = new Set<string>()
  const map: Mapping = {}
  for (const f of FIELDS[kind]) {
    for (const a of f.aliases) {
      const h = byNorm.get(a)
      if (h && !used.has(h)) { map[f.key] = h; used.add(h); break }
    }
  }
  // X-Series style headers: retail_price_<Price book>, supply_price, etc.
  if (kind === 'products') {
    if (!map.price) { const h = headers.find((x) => /^retail_?price/i.test(x) && !used.has(x)); if (h) { map.price = h; used.add(h) } }
    if (!map.reorder) { const h = headers.find((x) => /^reorder_?point/i.test(x) && !used.has(x)); if (h) { map.reorder = h; used.add(h) } }
  }
  return map
}

/** Columns that are added up for stock when no single stock column is chosen (X-Series: one per outlet). */
export const inventoryColumns = (headers: string[]) => headers.filter((h) => /^inventory[_ ]/i.test(h))
/** Variant option values appended to the item name (X-Series). */
export const variantColumns = (headers: string[]) => headers.filter((h) => /^variant_?option_?(one|two|three|1|2|3)_?value$/i.test(h) || /^option\s?\d\s?value$/i.test(h))

// ─── Reading cells ───────────────────────────────────────────────────────────
export function parseMoney(v: string | undefined): number | undefined {
  if (v == null) return undefined
  let s = v.trim()
  if (!s) return undefined
  const neg = /^\(.*\)$/.test(s) || /^-/.test(s) || /-$/.test(s)
  s = s.replace(/[^0-9.,]/g, '')
  if (!s) return undefined
  // 1.234,56 → 1234.56 ; 1,234.56 → 1234.56
  if (/,\d{1,2}$/.test(s) && !/\.\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.')
  else s = s.replace(/,/g, '')
  const n = Number(s)
  if (!Number.isFinite(n)) return undefined
  return round2(neg ? -n : n)
}
const yes = (v: string) => /^(y|yes|true|1|t|x|active|enabled)$/i.test(v.trim())
const no = (v: string) => /^(n|no|false|0|f|inactive|disabled)$/i.test(v.trim())
const digits = (s: string | undefined) => (s ?? '').replace(/\D/g, '')
const clean = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()

const EMOJI: [RegExp, string][] = [
  [/screen protector|tempered|glass/i, '🪟'], [/case|cover|otterbox|sleeve|folio/i, '🛡️'], [/charger|cable|adapter|usb|cord|plug/i, '🔌'],
  [/headphone|earbud|airpod|speaker|headset|audio|buds/i, '🎧'], [/watch|band/i, '⌚'], [/battery|power ?bank/i, '🔋'], [/sim|plan|top.?up|refill|airtime|activation/i, '📶'],
  [/repair|service|labor|labour|fix|unlock/i, '🔧'], [/tablet|ipad|tab\b/i, '📱'], [/phone|iphone|galaxy|pixel|moto|samsung|android/i, '📱'],
  [/laptop|computer|macbook/i, '💻'], [/memory|sd card|storage|flash/i, '💾'], [/mount|holder|stand/i, '🧲'],
]
const emojiFor = (text: string) => EMOJI.find(([re]) => re.test(text))?.[1] ?? '📦'
const CATEGORY_COLORS = ['#2563eb', '#7c3aed', '#db2777', '#ea580c', '#059669', '#0891b2', '#ca8a04', '#4f46e5', '#dc2626', '#0d9488']

// ─── The plan ────────────────────────────────────────────────────────────────
export type RowAction = 'create' | 'update' | 'skip'

export interface ProductDraft {
  row: number; action: RowAction; reason?: string; matchId?: ID
  externalId?: string; name: string; sku?: string; barcode?: string; price?: number; cost?: number; stock?: number
  category?: string; brand?: string; supplier?: string; taxable?: boolean; reorder?: number; description?: string
  tags?: string[]; active?: boolean; trackSerial?: boolean; serials: string[]
}
export interface CustomerDraft {
  row: number; action: RowAction; reason?: string; matchId?: ID
  externalId?: string; name: string; phone?: string; email?: string; address?: string; farm?: string
  notes?: string; tags?: string[]; storeCredit?: number; owed?: number; createdAt?: string
}
export interface SupplierDraft {
  row: number; action: RowAction; reason?: string; matchId?: ID
  externalId?: string; name: string; contactName?: string; phone?: string; email?: string; address?: string; notes?: string
}

export interface ImportOptions {
  /** Rows that match a record already in the system: update it (true) or leave it alone (false). */
  updateExisting: boolean
  /** Products: take the stock count from the file. */
  setStock: boolean
  /** Products: also bring archived / inactive items (they stay hidden from the sell screen). */
  includeInactive: boolean
  /** Customers: turn the amount owed into an open invoice with a payment plan. */
  owedToInvoice: boolean
  /** Customers: in the file, a negative balance means the customer owes. */
  owedIsNegative: boolean
  /** Customers: the city column holds the farm where the customer lives. */
  cityIsFarm: boolean
  installment: number
  frequency: PlanFrequency
  firstDueAt: string
}

export interface ImportPlan {
  kind: ImportKind
  products: ProductDraft[]
  customers: CustomerDraft[]
  suppliers: SupplierDraft[]
  newCategories: string[]
  newBrands: string[]
  newSuppliers: string[]
  counts: { create: number; update: number; skip: number }
  /** Totals worth checking against Lightspeed before importing. */
  totals: { stockUnits: number; stockValue: number; owed: number; owedCustomers: number; storeCredit: number; serials: number }
  warnings: string[]
  /** Documents that will be written to the database (matters for cloud quotas). */
  writes: number
}

export function defaultOptions(): ImportOptions {
  const d = new Date(); d.setDate(d.getDate() + 14)
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return { updateExisting: true, setStock: true, includeInactive: false, owedToInvoice: true, owedIsNegative: false, cityIsFarm: false, installment: 50, frequency: 'biweekly', firstDueAt: iso }
}

/** True when most non-zero balances in the column are negative (X-Series shows debt as a negative balance). */
export function balancesLookNegative(table: Table, mapping: Mapping): boolean {
  const i = mapping.owed ? table.headers.indexOf(mapping.owed) : -1
  if (i < 0) return false
  let pos = 0, neg = 0
  for (const r of table.rows) { const n = parseMoney(r[i]); if (n && n > 0) pos++; else if (n && n < 0) neg++ }
  return neg > pos
}

/** Lightspeed keeps two addresses per customer; staff usually fill only one of them. */
function twinHeader(headers: string[], header: string | undefined): number {
  if (!header) return -1
  const swap: [RegExp, string][] = [[/^shipping_/i, 'billing_'], [/^billing_/i, 'shipping_'], [/^physical_/i, 'postal_'], [/^postal_/i, 'physical_']]
  for (const [re, to] of swap) if (re.test(header)) { const i = headers.findIndex((h) => h.toLowerCase() === header.replace(re, to).toLowerCase()); if (i >= 0) return i }
  return -1
}

/** True when the city column is filled but almost never comes with a ZIP or a street: the store writes the farm there. */
export function citiesLookLikeFarms(table: Table, mapping: Mapping): boolean {
  const at = (key: string) => { const h = mapping[key]; const i = h ? table.headers.indexOf(h) : -1; return [i, twinHeader(table.headers, h)].filter((x) => x >= 0) }
  const city = at('city'), postal = [...at('zip'), ...at('address1')]
  if (!city.length || mapping.farm) return false
  let withCity = 0, withPostal = 0
  for (const r of table.rows) {
    if (!city.some((i) => (r[i] ?? '').trim())) continue
    withCity++
    if (postal.some((i) => (r[i] ?? '').trim())) withPostal++
  }
  return withCity >= 5 && withPostal < withCity * 0.2
}

export function buildPlan(db: Database, kind: ImportKind, table: Table, mapping: Mapping, opt: ImportOptions): ImportPlan {
  const col = (key: string) => { const h = mapping[key]; return h ? table.headers.indexOf(h) : -1 }
  const plan: ImportPlan = { kind, products: [], customers: [], suppliers: [], newCategories: [], newBrands: [], newSuppliers: [], counts: { create: 0, update: 0, skip: 0 }, totals: { stockUnits: 0, stockValue: 0, owed: 0, owedCustomers: 0, storeCredit: 0, serials: 0 }, warnings: [], writes: 0 }
  const warn = (n: number, one: string, many: string) => { if (n > 0) plan.warnings.push(`${n.toLocaleString()} ${n === 1 ? one : many}`) }
  const idx: Record<string, number> = {}
  for (const f of FIELDS[kind]) idx[f.key] = col(f.key)
  const cell = (r: string[], key: string) => { const i = idx[key]!; return i >= 0 ? clean(r[i]) : '' }
  const raw = (r: string[], key: string) => { const i = idx[key]!; return i >= 0 ? (r[i] ?? '').trim() : '' }

  if (kind === 'products') {
    const invCols = idx.stock! < 0 ? inventoryColumns(table.headers).map((h) => table.headers.indexOf(h)) : []
    const varCols = variantColumns(table.headers).map((h) => table.headers.indexOf(h))
    const archivedCol = mapping.active ? /archiv|deleted/i.test(mapping.active) : false
    const byExt = new Map<string, Product>(), bySku = new Map<string, Product>(), byBarcode = new Map<string, Product>()
    for (const p of db.products) {
      if (p.externalId) byExt.set(p.externalId, p)
      if (p.sku) bySku.set(p.sku.toLowerCase(), p)
      if (p.barcode) byBarcode.set(p.barcode, p)
    }
    const inFile = new Map<string, ProductDraft>()
    let noName = 0, noPrice = 0, negative = 0, inactive = 0, dupes = 0, serialMismatch = 0
    table.rows.forEach((r, n) => {
      let name = cell(r, 'name')
      const variants = varCols.map((i) => clean(r[i])).filter((v) => v && !/^default( title)?$/i.test(v))
      if (name && variants.length) name = `${name} – ${variants.join(' / ')}`
      const d: ProductDraft = { row: n + 2, action: 'create', name, serials: [] }
      if (!name) { d.action = 'skip'; d.reason = 'No item name'; noName++; plan.products.push(d); return }
      d.externalId = cell(r, 'externalId') || undefined
      d.sku = cell(r, 'sku') || undefined
      d.barcode = digitsOrText(cell(r, 'barcode')) || digitsOrText(cell(r, 'barcode2')) || undefined
      d.price = parseMoney(raw(r, 'price'))
      d.cost = parseMoney(raw(r, 'cost'))
      if (opt.setStock) {
        const s = idx.stock! >= 0 ? parseMoney(raw(r, 'stock')) : invCols.length ? invCols.reduce((a, i) => a + (parseMoney(r[i]) ?? 0), 0) : undefined
        if (s !== undefined) { if (s < 0) negative++; d.stock = Math.max(0, Math.round(s)) }
      }
      d.category = cell(r, 'category') || undefined
      d.brand = cell(r, 'brand') || undefined
      d.supplier = cell(r, 'supplier') || undefined
      const tax = cell(r, 'taxable')
      if (tax) d.taxable = !(no(tax) || /non.?tax|exempt|no tax|untaxed|not taxable/i.test(tax))
      const reorder = parseMoney(raw(r, 'reorder')); if (reorder !== undefined && reorder >= 0) d.reorder = Math.round(reorder)
      d.description = cell(r, 'description') || undefined
      const tags = cell(r, 'tags'); if (tags) d.tags = tags.split(/[|;,]/).map((t) => t.trim().toLowerCase()).filter(Boolean)
      const act = cell(r, 'active'); if (act) d.active = archivedCol ? !yes(act) : !no(act)
      const ser = cell(r, 'serialized'); if (ser) d.trackSerial = yes(ser) || /serial/i.test(ser)
      const serials = raw(r, 'serials'); if (serials) { d.serials = serials.split(/[\s|;,]+/).map((s) => s.trim()).filter((s) => s.length >= 4); if (d.serials.length) d.trackSerial = true }
      if (d.active === false && !opt.includeInactive) { d.action = 'skip'; d.reason = 'Archived in Lightspeed'; inactive++; plan.products.push(d); return }
      // the same item on several lines (one line per serial number, or a repeated export): keep one
      const key = d.externalId ? `x:${d.externalId}` : d.sku ? `s:${d.sku.toLowerCase()}` : d.barcode ? `b:${d.barcode}` : `n:${name.toLowerCase()}`
      const twin = inFile.get(key)
      if (twin) {
        for (const s of d.serials) if (!twin.serials.includes(s)) twin.serials.push(s)
        if (twin.serials.length) twin.trackSerial = true
        d.action = 'skip'; d.reason = 'Same item as an earlier line'; dupes++; plan.products.push(d); return
      }
      inFile.set(key, d)
      const match = (d.externalId && byExt.get(d.externalId)) || (d.sku && bySku.get(d.sku.toLowerCase())) || (d.barcode && byBarcode.get(d.barcode)) || undefined
      if (match) { d.matchId = match.id; d.action = opt.updateExisting ? 'update' : 'skip'; if (!opt.updateExisting) d.reason = 'Already in the catalog' }
      if (d.price === undefined && d.action === 'create') noPrice++
      plan.products.push(d)
    })
    const haveCat = new Set(db.categories.map((c) => c.name.toLowerCase())), haveBrand = new Set(db.brands.map((b) => b.name.toLowerCase())), haveSup = new Set(db.suppliers.map((s) => s.name.toLowerCase()))
    const add = (list: string[], have: Set<string>, v?: string) => { if (v && !have.has(v.toLowerCase())) { have.add(v.toLowerCase()); list.push(v) } }
    for (const d of plan.products) {
      if (d.action === 'skip') continue
      add(plan.newCategories, haveCat, d.category); add(plan.newBrands, haveBrand, d.brand); add(plan.newSuppliers, haveSup, d.supplier)
      if (d.stock) { plan.totals.stockUnits += d.stock; plan.totals.stockValue = round2(plan.totals.stockValue + d.stock * (d.cost ?? 0)) }
      plan.totals.serials += d.serials.length
      if (d.serials.length && d.stock !== undefined && d.serials.length !== d.stock) serialMismatch++
    }
    warn(noName, 'line has no item name and is skipped', 'lines have no item name and are skipped')
    warn(dupes, 'line repeats an item that is already in this file (kept once; serial numbers are merged)', 'lines repeat an item that is already in this file (kept once; serial numbers are merged)')
    warn(inactive, 'archived item is left out (turn on "Include archived items" to bring it)', 'archived items are left out (turn on "Include archived items" to bring them)')
    warn(noPrice, 'new item has no price and will be created at $0.00', 'new items have no price and will be created at $0.00')
    warn(negative, 'item has a negative quantity in Lightspeed and will start at 0', 'items have a negative quantity in Lightspeed and will start at 0')
    warn(serialMismatch, 'item has a different number of serial numbers than units in stock', 'items have a different number of serial numbers than units in stock')
  }

  if (kind === 'customers') {
    const byExt = new Map<string, Customer>(), byPhone = new Map<string, Customer>(), byEmail = new Map<string, Customer>()
    for (const c of db.customers) {
      if (c.externalId) byExt.set(c.externalId, c)
      const ph = digits(c.phone); if (ph.length >= 7) byPhone.set(ph.slice(-10), c)
      if (c.email) byEmail.set(c.email.toLowerCase(), c)
    }
    const hasImported = new Set(db.invoices.filter((i) => i.source === 'import' && i.status !== 'void').map((i) => i.customerId))
    const seenPhone = new Map<string, CustomerDraft>(), seenExt = new Set<string>()
    let noName = 0, dupes = 0, noPhone = 0, alreadyInvoiced = 0, credits = 0
    // the address may be in the "shipping" columns, the "billing" columns, or both
    const twin: Record<string, number> = {}
    for (const k of ['address1', 'address2', 'suburb', 'city', 'state', 'zip']) twin[k] = twinHeader(table.headers, mapping[k])
    const addr = (r: string[], key: string) => cell(r, key) || (twin[key]! >= 0 ? clean(r[twin[key]!]) : '')
    const customCols = table.headers.map((h, i) => (/^custom[ _]?field/i.test(h) && !Object.values(mapping).includes(h) ? i : -1)).filter((i) => i >= 0)
    const nameCount = new Map<string, number>(), initials = new Set<string>()
    table.rows.forEach((r, n) => {
      const person = clean(`${cell(r, 'firstName')} ${cell(r, 'lastName')}`)
      const company = cell(r, 'company')
      const name = cell(r, 'name') || person || company || cell(r, 'farm')
      const d: CustomerDraft = { row: n + 2, action: 'create', name }
      if (!name) { d.action = 'skip'; d.reason = 'No name'; noName++; plan.customers.push(d); return }
      d.externalId = cell(r, 'externalId') || undefined
      d.phone = cell(r, 'phone') || cell(r, 'phone2') || undefined
      const email = cell(r, 'email').toLowerCase(); if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) d.email = email
      const city = addr(r, 'city'), state = addr(r, 'state'), zip = addr(r, 'zip'), suburb = addr(r, 'suburb')
      const street = [addr(r, 'address1'), addr(r, 'address2')]
      d.farm = cell(r, 'farm') || undefined
      if (!d.farm && opt.cityIsFarm) {
        // Farm first, then the house or bunk. A street that comes with a ZIP is a postal address, not a house on the farm.
        const parts: string[] = []
        for (const part of [city, suburb, ...(zip ? [] : [street[1]!, street[0]!])]) if (part && !parts.some((x) => x.toLowerCase() === part.toLowerCase())) parts.push(part)
        // nothing in those columns: staff sometimes typed the farm in the state column
        if (!parts.length && !zip && state && !/^(ontario|on)$/i.test(state)) parts.push(state)
        if (parts.length) d.farm = parts.join(', ')
      }
      if (!d.farm) {
        const cityLine = clean(`${city}${city && (state || zip) ? ',' : ''} ${state} ${zip}`)
        const address = [...street, suburb, cityLine].filter(Boolean).join(', ')
        if (address) d.address = address
      }
      const extra = customCols.map((i) => clean(r[i])).filter(Boolean).join(' · ')
      const firstNote = [cell(r, 'notes'), extra].filter(Boolean).join(' · ')
      const notes = [firstNote, company && company !== name ? `Company: ${company}` : ''].filter(Boolean).join('\n'); if (notes) d.notes = notes
      // "All Customers" is the group Lightspeed puts everybody in: it says nothing
      const tags = cell(r, 'tags'); if (tags) { const list = tags.split(/[|;,]/).map((t) => t.trim().toLowerCase()).filter((t) => t && t !== 'all customers'); if (list.length) d.tags = list }
      const credit = parseMoney(raw(r, 'storeCredit')); if (credit && credit > 0) d.storeCredit = credit
      let owed = parseMoney(raw(r, 'owed'))
      if (owed !== undefined) {
        if (opt.owedIsNegative) owed = -owed
        if (owed > 0.005) d.owed = round2(owed)
        // a balance in the customer's favour is credit the store owes them
        else if (owed < -0.005 && d.storeCredit === undefined) { d.storeCredit = round2(-owed); credits++ }
      }
      const created = cell(r, 'createdAt'); if (created) { const t = Date.parse(created); if (Number.isFinite(t)) d.createdAt = new Date(t).toISOString() }
      const ph = digits(d.phone).slice(-10)
      if (d.externalId ? seenExt.has(d.externalId) : ph.length >= 7 && seenPhone.get(ph)?.name.toLowerCase() === name.toLowerCase()) { d.action = 'skip'; d.reason = 'Same customer as an earlier line'; dupes++; plan.customers.push(d); return }
      if (d.externalId) seenExt.add(d.externalId)
      if (ph.length >= 7) seenPhone.set(ph, d)
      // Two Lightspeed customers can share a phone (family, a farm's phone): only the Lightspeed ID decides when both sides have one
      const other = (c: Customer | undefined | false | '') => (c && !(d.externalId && c.externalId && c.externalId !== d.externalId) ? c : undefined)
      const match = (d.externalId && byExt.get(d.externalId)) || other(ph.length >= 7 && byPhone.get(ph)) || other(d.email && byEmail.get(d.email)) || undefined
      const key = name.toLowerCase(); nameCount.set(key, (nameCount.get(key) ?? 0) + 1)
      const initial = name.trim().charAt(0).toUpperCase(); if (initial) initials.add(initial)
      if (match) {
        d.matchId = match.id; d.action = opt.updateExisting ? 'update' : 'skip'; if (!opt.updateExisting) d.reason = 'Already a customer'
        if (d.owed && hasImported.has(match.id)) { d.owed = undefined; alreadyInvoiced++ }
      }
      if (!d.phone && d.action === 'create') noPhone++
      plan.customers.push(d)
    })
    for (const d of plan.customers) {
      if (d.action === 'skip') continue
      if (d.owed && opt.owedToInvoice) { plan.totals.owed = round2(plan.totals.owed + d.owed); plan.totals.owedCustomers++ }
      if (d.storeCredit) plan.totals.storeCredit = round2(plan.totals.storeCredit + d.storeCredit)
    }
    warn(noName, 'line has no name and is skipped', 'lines have no name and are skipped')
    const where = table.parts ? 'these files' : 'this file'
    warn(dupes, `line repeats a customer that is already in ${where} (kept once)`, `lines repeat a customer that is already in ${where} (kept once). The same export file was probably added twice`)
    // A long alphabetical list with nobody under a common letter: one of the export files is missing
    if (plan.customers.length - dupes - noName >= 1000) {
      const missing = 'ABCDEFGHIJLMNOPRSTV'.split('').filter((l) => !initials.has(l))
      if (missing.length) plan.warnings.push(`No customer name starts with ${missing.join(', ')}. If Lightspeed has customers under ${missing.length === 1 ? 'that letter' : 'those letters'}, one of its export files is missing: add it before or after this import.`)
    }
    let sharedNames = 0; nameCount.forEach((c) => { if (c > 1) sharedNames += c })
    warn(sharedNames, 'customer shares a name with another one', 'customers share their name with another customer. Lightspeed has them as separate customers, so they stay separate: check the farm before taking a payment')
    warn(noPhone, 'new customer has no phone number', 'new customers have no phone number')
    warn(credits, 'customer has a balance in their favor: it becomes store credit', 'customers have a balance in their favor: it becomes store credit')
    warn(alreadyInvoiced, 'customer already has their Lightspeed balance in the system: it is not added twice', 'customers already have their Lightspeed balance in the system: it is not added twice')
  }

  if (kind === 'suppliers') {
    const byExt = new Map<string, Supplier>(), byName = new Map<string, Supplier>()
    for (const s of db.suppliers) { if (s.externalId) byExt.set(s.externalId, s); byName.set(s.name.toLowerCase(), s) }
    const seen = new Set<string>()
    let noName = 0, dupes = 0
    table.rows.forEach((r, n) => {
      const name = cell(r, 'name')
      const d: SupplierDraft = { row: n + 2, action: 'create', name }
      if (!name) { d.action = 'skip'; d.reason = 'No vendor name'; noName++; plan.suppliers.push(d); return }
      if (seen.has(name.toLowerCase())) { d.action = 'skip'; d.reason = 'Same vendor as an earlier line'; dupes++; plan.suppliers.push(d); return }
      seen.add(name.toLowerCase())
      d.externalId = cell(r, 'externalId') || undefined
      d.contactName = clean(`${cell(r, 'contactFirst')} ${cell(r, 'contactLast')}`) || undefined
      d.phone = cell(r, 'phone') || undefined
      d.email = cell(r, 'email') || undefined
      const cityLine = clean(`${cell(r, 'city')} ${cell(r, 'state')} ${cell(r, 'zip')}`)
      d.address = [cell(r, 'address1'), cityLine].filter(Boolean).join(', ') || undefined
      d.notes = cell(r, 'notes') || undefined
      const match = (d.externalId && byExt.get(d.externalId)) || byName.get(name.toLowerCase())
      if (match) { d.matchId = match.id; d.action = opt.updateExisting ? 'update' : 'skip'; if (!opt.updateExisting) d.reason = 'Already a vendor' }
      plan.suppliers.push(d)
    })
    warn(noName, 'line has no vendor name and is skipped', 'lines have no vendor name and are skipped')
    warn(dupes, 'line repeats a vendor that is already in this file (kept once)', 'lines repeat a vendor that is already in this file (kept once)')
  }

  const list: { action: RowAction }[] = kind === 'products' ? plan.products : kind === 'customers' ? plan.customers : plan.suppliers
  for (const d of list) plan.counts[d.action]++
  plan.writes = plan.counts.create + plan.counts.update + plan.newCategories.length + plan.newBrands.length + plan.newSuppliers.length + (opt.owedToInvoice ? plan.totals.owedCustomers : 0) + 2
  return plan
}

/** Barcodes are digits; spreadsheets like to turn them into 1.23457E+11 or add ".0". */
function digitsOrText(v: string): string {
  if (!v) return ''
  if (/^\d+\.0+$/.test(v)) return v.replace(/\.0+$/, '')
  if (/^\d(\.\d+)?e\+\d+$/i.test(v)) { const n = Number(v); if (Number.isSafeInteger(n)) return String(n) }
  return v
}

// ─── Applying a plan ─────────────────────────────────────────────────────────
export interface ImportResult { created: number; updated: number; skipped: number; invoices: number; categories: number; brands: number; suppliers: number }

/** Mutates `db` (called inside the store's single update). `nextInvoiceNumber` hands out INV numbers. */
export function applyPlan(db: Database, plan: ImportPlan, opt: ImportOptions, userId: ID, nextInvoiceNumber: () => string): ImportResult {
  const res: ImportResult = { created: 0, updated: 0, skipped: 0, invoices: 0, categories: 0, brands: 0, suppliers: 0 }
  const now = nowISO()

  if (plan.kind === 'products') {
    const cat = new Map(db.categories.map((c) => [c.name.toLowerCase(), c.id] as const))
    const brand = new Map(db.brands.map((b) => [b.name.toLowerCase(), b.id] as const))
    const sup = new Map(db.suppliers.map((s) => [s.name.toLowerCase(), s.id] as const))
    const catId = (name?: string) => {
      if (!name) return undefined
      let id = cat.get(name.toLowerCase())
      if (!id) { id = uid('cat'); db.categories.push({ id, name, color: CATEGORY_COLORS[db.categories.length % CATEGORY_COLORS.length]!, icon: emojiFor(name), sortOrder: db.categories.length + 1 }); cat.set(name.toLowerCase(), id); res.categories++ }
      return id
    }
    const brandId = (name?: string) => {
      if (!name) return undefined
      let id = brand.get(name.toLowerCase())
      if (!id) { id = uid('b'); db.brands.push({ id, name }); brand.set(name.toLowerCase(), id); res.brands++ }
      return id
    }
    const supId = (name?: string) => {
      if (!name) return undefined
      let id = sup.get(name.toLowerCase())
      if (!id) { id = uid('sup'); db.suppliers.push({ id, name, createdAt: now }); sup.set(name.toLowerCase(), id); res.suppliers++ }
      return id
    }
    const byId = new Map(db.products.map((p) => [p.id, p] as const))
    const skus = new Set(db.products.map((p) => p.sku.toLowerCase()))
    let fallbackCat: ID | undefined, fallbackBrand: ID | undefined
    let seq = db.products.length + 1000
    for (const d of plan.products) {
      if (d.action === 'skip') { res.skipped++; continue }
      const ex = d.matchId ? byId.get(d.matchId) : undefined
      if (ex) {
        ex.name = d.name
        if (d.externalId) ex.externalId = d.externalId
        if (d.sku) ex.sku = d.sku
        if (d.barcode) ex.barcode = d.barcode
        if (d.price !== undefined) ex.price = d.price
        if (d.cost !== undefined) ex.cost = d.cost
        if (d.stock !== undefined) ex.stock = d.stock
        const c = catId(d.category); if (c) ex.categoryId = c
        const b = brandId(d.brand); if (b) ex.brandId = b
        const s = supId(d.supplier); if (s) ex.supplierId = s
        if (d.taxable !== undefined) ex.taxable = d.taxable
        if (d.reorder !== undefined) ex.lowStockThreshold = d.reorder
        if (d.description) ex.description = d.description
        if (d.tags) ex.tags = d.tags
        if (d.active !== undefined) ex.active = d.active
        if (d.trackSerial !== undefined) ex.trackSerial = d.trackSerial
        if (d.serials.length) ex.serials = Array.from(new Set(d.serials))
        ex.updatedAt = now
        res.updated++
        continue
      }
      let sku = d.sku || d.externalId || ''
      if (!sku || skus.has(sku.toLowerCase())) { do { sku = `SKU-${seq++}` } while (skus.has(sku.toLowerCase())) }
      skus.add(sku.toLowerCase())
      const categoryId = catId(d.category) ?? (fallbackCat ??= catId('Imported')!)
      const brandIdV = brandId(d.brand) ?? (fallbackBrand ??= db.brands.find((b) => b.id === 'b_generic')?.id ?? brandId('Generic')!)
      const p: Product = {
        id: uid('p'), externalId: d.externalId, sku, barcode: d.barcode ?? '', name: d.name, brandId: brandIdV, categoryId, supplierId: supId(d.supplier), description: d.description,
        price: d.price ?? 0, cost: d.cost ?? 0, taxable: d.taxable ?? true, stock: d.stock ?? 0, lowStockThreshold: d.reorder ?? db.settings.lowStockDefault,
        trackSerial: d.trackSerial ?? false, serials: Array.from(new Set(d.serials)), attrs: {}, emoji: emojiFor(`${d.name} ${d.category ?? ''}`), active: d.active ?? true,
        tags: d.tags ?? [], createdAt: now, updatedAt: now, soldCount: 0,
      }
      db.products.push(p)
      res.created++
    }
  }

  if (plan.kind === 'customers') {
    const byId = new Map(db.customers.map((c) => [c.id, c] as const))
    for (const d of plan.customers) {
      if (d.action === 'skip') { res.skipped++; continue }
      let c = d.matchId ? byId.get(d.matchId) : undefined
      if (c) {
        c.name = d.name
        if (d.externalId) c.externalId = d.externalId
        if (d.phone) c.phone = d.phone
        if (d.email) c.email = d.email
        if (d.farm) { c.farm = d.farm; c.address = undefined } else if (d.address && !c.farm) c.address = d.address
        if (d.notes) c.notes = d.notes
        if (d.tags) c.tags = d.tags
        if (d.storeCredit !== undefined) c.storeCredit = d.storeCredit
        res.updated++
      } else {
        c = { id: uid('c'), externalId: d.externalId, name: d.name, phone: d.phone ?? '', email: d.email, notes: d.notes, storeCredit: d.storeCredit ?? 0, totalSpent: 0, visits: 0, tags: d.tags ?? [], createdAt: d.createdAt ?? now, address: d.farm ? undefined : d.address, farm: d.farm }
        db.customers.push(c)
        res.created++
      }
      if (d.owed && opt.owedToInvoice) {
        const inv: Invoice = {
          id: uid('inv'), number: nextInvoiceNumber(), customerId: c.id, status: 'open', source: 'import',
          items: [{ id: uid('ii'), description: 'Balance carried over from Lightspeed', qty: 1, unitPrice: d.owed, taxable: false }],
          subtotal: d.owed, tax: 0, total: d.owed, payments: [], paid: 0, balance: d.owed,
          frequency: opt.frequency, installment: round2(Math.min(Math.max(opt.installment, 1), d.owed)), firstDueAt: opt.firstDueAt,
          notes: 'Opening balance from the previous system.', userId, createdAt: now,
        }
        db.invoices.push(inv)
        res.invoices++
      }
    }
  }

  if (plan.kind === 'suppliers') {
    const byId = new Map(db.suppliers.map((s) => [s.id, s] as const))
    for (const d of plan.suppliers) {
      if (d.action === 'skip') { res.skipped++; continue }
      const ex = d.matchId ? byId.get(d.matchId) : undefined
      if (ex) {
        ex.name = d.name
        if (d.externalId) ex.externalId = d.externalId
        if (d.contactName) ex.contactName = d.contactName
        if (d.phone) ex.phone = d.phone
        if (d.email) ex.email = d.email
        if (d.address) ex.address = d.address
        if (d.notes) ex.notes = d.notes
        res.updated++
      } else {
        db.suppliers.push({ id: uid('sup'), externalId: d.externalId, name: d.name, contactName: d.contactName, phone: d.phone, email: d.email, address: d.address, notes: d.notes, createdAt: now })
        res.created++
      }
    }
  }
  return res
}
