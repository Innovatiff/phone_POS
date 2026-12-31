import { create } from 'zustand'
import { produce } from 'immer'
import type {
  Database, Product, Customer, User, Category, Brand, Supplier, Register, Shift, Cart, CartLine, LineDiscount, Payment,
  Transaction, StockMovementType, ActivityLog, ActivitySeverity, Promotion, PurchaseOrder, RepairTicket, RepairStatus,
  Alert, AlertType, Settings, ID, POStatus, Invoice, InvoiceItem, InvoicePayment, PaymentMethod, PlanFrequency,
} from '@/lib/types'
import { buildSeed, DB_VERSION } from '@/data/seed'
import { buildBlank, makeRegisters } from '@/data/blank'
import { isCloud, STORE_ID, firebaseConfig } from '@/lib/firebase'
import { keyOf, pushDatabase, startCloud, SORTERS_FOR_APPLY, type Item, type RemoteChange } from './cloud'
import { calcCart, toTransactionLines } from '@/lib/pos'
import { invoiceTotals } from '@/lib/invoices'
import { applyPlan, type ImportOptions, type ImportPlan, type ImportResult } from '@/lib/lightspeed'
import { configureCurrency, nowISO, pad, round2, uid } from '@/lib/utils'

// In cloud mode the browser copy is only a fast-start cache of the Firestore data, kept under its own key
// so it never mixes with demo data from the same browser.
const STORAGE_KEY = isCloud ? `phoneman.pos.db.cloud.${firebaseConfig.projectId}.${STORE_ID}` : 'phoneman.pos.db'
const CHANNEL = 'phoneman-pos-sync'
const TAB_ID = uid('tab')

// ─── Persistence ─────────────────────────────────────────────────────────────
function load(): Database {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Database
      if (parsed && parsed.version === DB_VERSION) return parsed
    }
  } catch {
    /* ignore */
  }
  // A real store never starts with generated demo data: in cloud mode it starts empty and fills
  // from Firestore (or shows the setup wizard when the store is brand new).
  const db = isCloud ? buildBlank() : buildSeed()
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(db)) } catch { /* ignore */ }
  return db
}

// Cross-tab sync through a BroadcastChannel is only needed in local mode; in cloud mode every tab
// listens to Firestore, whose shared offline cache propagates changes between tabs.
let channel: BroadcastChannel | null = null
try { channel = isCloud ? null : new BroadcastChannel(CHANNEL) } catch { channel = null }

/** Whether the browser copy could be written. `full` is true once the browser refuses it (quota). */
export const useLocalCopy = create<{ full: boolean }>(() => ({ full: false }))

/**
 * Keep a copy in the browser. In demo mode it is the only copy. In cloud mode it is just a fast-start
 * cache, so when the browser has no room for it we drop it (the next start loads from the cloud)
 * and stop trying: a full cache must never get in the way of saving to the cloud.
 */
function writeLocalCopy(db: Database) {
  if (isCloud && useLocalCopy.getState().full) return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db))
    if (useLocalCopy.getState().full) useLocalCopy.setState({ full: false })
  } catch (e) {
    console.warn('The browser copy could not be saved (storage full)', e)
    useLocalCopy.setState({ full: true })
    if (isCloud) { try { localStorage.removeItem(STORAGE_KEY) } catch { /* ignore */ } }
  }
}

let saveTimer: number | null = null
function persist(db: Database) {
  if (saveTimer) window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    // The cloud database is the store's real record: send to it first, independently of the browser copy.
    if (isCloud) { try { pushDatabase(db) } catch (e) { console.error('Saving to the cloud failed', e) } }
    writeLocalCopy(db)
    // Send the snapshot itself: localStorage writes propagate to other tabs asynchronously in
    // Chromium, so a receiver that re-reads storage on message could still see the previous value.
    try { channel?.postMessage({ type: 'db', from: TAB_ID, db }) } catch (e) { console.warn('Could not sync other tabs', e) }
  }, 40)
}

// ─── Store ───────────────────────────────────────────────────────────────────
export interface CheckoutInput {
  registerId: ID
  userId: ID
  payments: Array<Omit<Payment, 'id' | 'createdAt'>>
  note?: string
  approvedBy?: ID
}

export interface RefundInput {
  transactionId: ID
  registerId: ID
  userId: ID
  approvedBy?: ID
  lines: Array<{ lineId: ID; qty: number; restock: boolean }>
  /** The store never pays money back: the refund is added to this customer's store credit.
   *  Defaults to the customer on the original sale. */
  customerId?: ID
  reason: string
}

export interface InvoiceInput {
  customerId: ID
  registerId?: ID
  userId: ID
  items: Array<Omit<InvoiceItem, 'id'>>
  downPayment: number
  downMethod: PaymentMethod
  downReference?: string
  frequency: PlanFrequency
  installment: number
  firstDueAt: string
  notes?: string
}

export interface InvoicePaymentInput {
  invoiceId: ID
  amount: number
  method: PaymentMethod
  reference?: string
  note?: string
  userId: ID
  registerId?: ID
}

export interface SetupInput {
  storeName: string
  tagline?: string
  address?: string
  phone?: string
  email?: string
  currency: string
  currencySymbol: string
  locale: string
  taxName: string
  taxRate: number
  taxInclusive: boolean
  numberPrefix: string
  registers: number
  owner: { name: string; email: string; password: string; pin: string; phone?: string }
}

interface DBState {
  db: Database
  hydrate: (snapshot?: Database) => void
  mutate: (fn: (db: Database) => void) => void
  // helpers
  log: (entry: Omit<ActivityLog, 'id' | 'createdAt' | 'userName'> & { userName?: string }) => void
  addAlert: (a: Omit<Alert, 'id' | 'createdAt' | 'read'>) => void
  // catalog
  upsertProduct: (p: Partial<Product> & { id?: ID }, userId: ID) => Product
  deleteProduct: (id: ID, userId: ID) => void
  bulkUpdateProducts: (ids: ID[], patch: Partial<Product>, userId: ID) => void
  upsertCategory: (c: Partial<Category> & { id?: ID }, userId: ID) => void
  deleteCategory: (id: ID, userId: ID) => void
  upsertBrand: (b: Partial<Brand> & { id?: ID }, userId: ID) => void
  deleteBrand: (id: ID, userId: ID) => void
  upsertSupplier: (s: Partial<Supplier> & { id?: ID }, userId: ID) => void
  deleteSupplier: (id: ID, userId: ID) => void
  // inventory
  adjustStock: (productId: ID, qty: number, type: StockMovementType, reason: string, userId: ID, refId?: ID, serials?: string[]) => void
  // customers
  upsertCustomer: (c: Partial<Customer> & { id?: ID }, userId: ID) => Customer
  deleteCustomer: (id: ID, userId: ID) => void
  /** Add (or, with a negative amount, remove) store credit by hand. Always written to the activity log. */
  adjustStoreCredit: (customerId: ID, amount: number, reason: string, userId: ID, by?: { approvedBy?: ID; registerId?: ID; shiftId?: ID }) => { ok: boolean; message?: string; balance?: number }
  // staff
  upsertUser: (u: Partial<User> & { id?: ID }, actorId: ID) => User
  deleteUser: (id: ID, actorId: ID) => void
  // registers & shifts
  upsertRegister: (r: Partial<Register> & { id?: ID }, userId: ID) => void
  openShift: (registerId: ID, userId: ID, openingFloat: number, notes?: string) => Shift
  closeShift: (shiftId: ID, closingCount: number, userId: ID, notes?: string, denominations?: Record<string, number>) => Shift | undefined
  cashMovement: (shiftId: ID, type: 'in' | 'out', amount: number, reason: string, userId: ID) => void
  // carts
  getActiveCart: (registerId: ID, userId: ID) => Cart
  addToCart: (registerId: ID, userId: ID, productId: ID, qty?: number, serial?: string) => { ok: boolean; message?: string }
  updateLine: (registerId: ID, lineId: ID, patch: Partial<CartLine>) => void
  removeLine: (registerId: ID, lineId: ID) => void
  setCartDiscount: (registerId: ID, discount?: LineDiscount) => void
  setCartCustomer: (registerId: ID, customerId?: ID) => void
  setCartPromo: (registerId: ID, code?: string) => { ok: boolean; message?: string }
  setCartNote: (registerId: ID, note?: string) => void
  clearCart: (registerId: ID, userId: ID, reason?: string) => void
  holdCart: (registerId: ID, userId: ID, label?: string) => void
  recallCart: (registerId: ID, userId: ID, cartId: ID) => void
  deleteHeldCart: (cartId: ID, userId: ID) => void
  // checkout
  checkout: (input: CheckoutInput) => { ok: boolean; transaction?: Transaction; message?: string }
  refund: (input: RefundInput) => { ok: boolean; transaction?: Transaction; message?: string }
  voidTransaction: (transactionId: ID, userId: ID, reason: string, approvedBy?: ID) => { ok: boolean; message?: string }
  // customer invoices (phones on account)
  createInvoice: (input: InvoiceInput) => { ok: boolean; invoice?: Invoice; payment?: InvoicePayment; message?: string }
  payInvoice: (input: InvoicePaymentInput) => { ok: boolean; invoice?: Invoice; payment?: InvoicePayment; message?: string }
  voidInvoice: (invoiceId: ID, userId: ID, reason: string, restock: boolean) => { ok: boolean; credited?: number; message?: string }
  // promotions
  upsertPromotion: (p: Partial<Promotion> & { id?: ID }, userId: ID) => void
  deletePromotion: (id: ID, userId: ID) => void
  // purchase orders
  upsertPurchaseOrder: (po: Partial<PurchaseOrder> & { id?: ID }, userId: ID) => PurchaseOrder
  setPOStatus: (id: ID, status: POStatus, userId: ID) => void
  receivePO: (id: ID, received: Record<ID, number>, userId: ID) => void
  deletePurchaseOrder: (id: ID, userId: ID) => void
  // repairs
  upsertRepair: (t: Partial<RepairTicket> & { id?: ID }, userId: ID) => RepairTicket
  setRepairStatus: (id: ID, status: RepairStatus, userId: ID, note?: string) => void
  addRepairNote: (id: ID, text: string, userId: ID) => void
  deleteRepair: (id: ID, userId: ID) => void
  // alerts
  markAlertRead: (id: ID, read?: boolean) => void
  markAllAlertsRead: () => void
  dismissAlert: (id: ID) => void
  // settings & data
  updateSettings: (patch: Partial<Settings>, userId: ID) => void
  /** First-run wizard: creates the owner account, store settings and registers on an empty database. */
  setupStore: (input: SetupInput) => User
  /** Erase everything (locally and in the cloud) and return to the setup wizard. */
  startFresh: () => void
  resetDemo: () => void
  /** Apply a reviewed import (Lightspeed export or spreadsheet) in one step. */
  importPlan: (plan: ImportPlan, options: ImportOptions, userId: ID, fileName?: string) => ImportResult
  importDatabase: (db: Database) => boolean
  exportDatabase: () => string
}

export const useDB = create<DBState>((set, get) => {
  const initial = load()
  configureCurrency(initial.settings.locale, initial.settings.currency)

  const mutate: DBState['mutate'] = (fn) => {
    const next = produce(get().db, (draft) => { fn(draft) })
    if (next !== get().db) {
      set({ db: next })
      persist(next)
    }
  }

  const findUserName = (db: Database, userId: ID) => db.users.find((u) => u.id === userId)?.name ?? 'System'

  const pushLog = (db: Database, e: Omit<ActivityLog, 'id' | 'createdAt' | 'userName'> & { userName?: string }) => {
    db.activity.push({ ...e, id: uid('act'), createdAt: nowISO(), userName: e.userName ?? findUserName(db, e.userId) })
    if (db.activity.length > 5000) db.activity.splice(0, db.activity.length - 5000)
  }
  const pushAlert = (db: Database, a: Omit<Alert, 'id' | 'createdAt' | 'read'>) => {
    db.alerts.unshift({ ...a, id: uid('al'), createdAt: nowISO(), read: false })
    if (db.alerts.length > 300) db.alerts.length = 300
  }
  const checkStockAlerts = (db: Database, p: Product) => {
    if (p.categoryId === 'cat_service') return
    const type: AlertType | null = p.stock <= 0 ? 'out_of_stock' : p.stock <= p.lowStockThreshold ? 'low_stock' : null
    if (!type) return
    const dup = db.alerts.find((a) => a.type === type && !a.read && a.link === `/admin/catalog/${p.id}`)
    if (dup) return
    pushAlert(db, { type, title: type === 'out_of_stock' ? 'Out of stock' : 'Low stock', message: `${p.name} — ${p.stock} left (threshold ${p.lowStockThreshold})`, severity: type === 'out_of_stock' ? 'critical' : 'warning', link: `/admin/catalog/${p.id}` })
  }
  const moveStock = (db: Database, productId: ID, qty: number, type: StockMovementType, userId: ID, reason?: string, refId?: ID, serial?: string) => {
    const p = db.products.find((x) => x.id === productId)
    if (!p) return
    const before = p.stock
    p.stock = before + qty
    p.updatedAt = nowISO()
    db.stockMovements.push({ id: uid('sm'), productId, type, qty, before, after: p.stock, reason, refId, userId, createdAt: nowISO(), serial })
    checkStockAlerts(db, p)
  }
  // Receipt numbers come from a shared counter; when several registers sell at the same moment the
  // counter from another device can arrive late, so skip any number already used.
  const nextTxNumber = (db: Database): string => {
    const used = new Set(db.transactions.map((t) => t.number))
    let n = db.settings.nextTransactionNumber
    let num = `${db.settings.numberPrefix}-${pad(n)}`
    while (used.has(num)) { n += 1; num = `${db.settings.numberPrefix}-${pad(n)}` }
    db.settings.nextTransactionNumber = n + 1
    return num
  }
  const ensureActiveCart = (db: Database, registerId: ID, userId: ID): Cart => {
    let cart = db.carts.find((c) => c.registerId === registerId && !c.heldAt)
    if (!cart) {
      cart = { id: uid('cart'), registerId, userId, lines: [], createdAt: nowISO(), updatedAt: nowISO() }
      db.carts.push(cart)
    }
    return cart
  }
  const sym = (db: Database) => db.settings.currencySymbol
  /** An object taken from inside mutate() can be a dead draft afterwards: return the stored copy instead. */
  const saved = <K extends 'products' | 'customers' | 'users' | 'carts' | 'purchaseOrders' | 'repairs'>(col: K, item: Database[K][number], knownId?: ID): Database[K][number] => {
    let id = knownId
    if (!id) { try { id = item.id } catch { return item } }
    return (get().db[col] as Database[K][number][]).find((x) => x.id === id) ?? item
  }
  /** Objects captured inside mutate() are drafts that die when it ends: hand back the saved copies. */
  const settled = (ok: { invoiceId: ID; paymentId?: ID } | undefined, res: { ok: boolean; invoice?: Invoice; payment?: InvoicePayment; message?: string }) => {
    if (!ok) return res
    const invoice = get().db.invoices.find((i) => i.id === ok.invoiceId)
    return { ok: true, invoice, payment: ok.paymentId ? invoice?.payments.find((p) => p.id === ok.paymentId) : undefined }
  }
  /** Next INV-/PAY- number. Skips numbers already used (two registers can be offline at once). */
  const nextDocNumber = (db: Database, kind: 'INV' | 'PAY'): string => {
    const key = kind === 'INV' ? 'nextInvoiceNumber' : 'nextPaymentNumber'
    const used = new Set(kind === 'INV' ? db.invoices.map((i) => i.number) : db.invoices.flatMap((i) => i.payments.map((p) => p.number)))
    let n = Math.max(1, Math.floor(Number(db.settings[key]) || 1))
    while (used.has(`${kind}-${pad(n, 4)}`)) n++
    db.settings[key] = n + 1
    return `${kind}-${pad(n, 4)}`
  }
  /** Book money received on an invoice into the register's open shift so the drawer balances. */
  const bookInvoicePayment = (db: Database, registerId: ID | undefined, method: PaymentMethod, amount: number): ID | undefined => {
    const shift = registerId ? db.shifts.find((x) => x.registerId === registerId && x.status === 'open') : undefined
    if (!shift) return undefined
    shift.invoicePayments = round2((shift.invoicePayments ?? 0) + amount)
    shift.invoicePaymentsCount = (shift.invoicePaymentsCount ?? 0) + 1
    if (method === 'cash') shift.invoiceCash = round2((shift.invoiceCash ?? 0) + amount)
    else if (method === 'card') shift.invoiceCard = round2((shift.invoiceCard ?? 0) + amount)
    else shift.invoiceOther = round2((shift.invoiceOther ?? 0) + amount)
    return shift.id
  }

  return {
    db: initial,
    hydrate: (snapshot?: Database) => {
      const fresh = snapshot ?? load()
      configureCurrency(fresh.settings.locale, fresh.settings.currency)
      set({ db: fresh })
    },
    mutate,
    log: (e) => mutate((db) => pushLog(db, e)),
    addAlert: (a) => mutate((db) => pushAlert(db, a)),

    // ── Catalog ──────────────────────────────────────────────────────────
    upsertProduct: (p, userId) => {
      let result!: Product
      mutate((db) => {
        const existing = p.id ? db.products.find((x) => x.id === p.id) : undefined
        if (existing) {
          const before = { price: existing.price, stock: existing.stock, name: existing.name }
          Object.assign(existing, p, { updatedAt: nowISO() })
          if (p.stock !== undefined && p.stock !== before.stock) {
            const diff = p.stock - before.stock
            existing.stock = before.stock
            moveStock(db, existing.id, diff, 'adjustment', userId, 'Edited in catalog')
          }
          pushLog(db, { userId, action: 'product.updated', entity: 'product', entityId: existing.id, description: `Updated product ${existing.name}${before.price !== existing.price ? ` (price ${before.price} → ${existing.price})` : ''}`, severity: before.price !== existing.price ? 'warning' : 'info', meta: { before, after: { price: existing.price, stock: existing.stock, name: existing.name } } })
          result = existing
        } else {
          const id = p.id ?? uid('p')
          const np: Product = {
            id, sku: p.sku || `SKU-${pad(db.products.length + 1000, 4)}`, barcode: p.barcode || String(Date.now()).slice(-13), name: p.name || 'New product',
            brandId: p.brandId || db.brands[0]?.id || '', categoryId: p.categoryId || db.categories[0]?.id || '', supplierId: p.supplierId, description: p.description,
            price: p.price ?? 0, cost: p.cost ?? 0, taxable: p.taxable ?? true, stock: 0, lowStockThreshold: p.lowStockThreshold ?? db.settings.lowStockDefault,
            trackSerial: p.trackSerial ?? false, serials: p.serials ?? [], attrs: p.attrs ?? {}, emoji: p.emoji || '📦', image: p.image, active: p.active ?? true,
            tags: p.tags ?? [], createdAt: nowISO(), updatedAt: nowISO(), soldCount: 0,
          }
          db.products.push(np)
          if (p.stock) moveStock(db, id, p.stock, 'initial', userId, 'Initial stock')
          pushLog(db, { userId, action: 'product.created', entity: 'product', entityId: id, description: `Created product ${np.name} (${np.sku})`, severity: 'info' })
          result = np
        }
      })
      return saved('products', result, p.id)
    },
    deleteProduct: (id, userId) => mutate((db) => {
      const p = db.products.find((x) => x.id === id)
      if (!p) return
      db.products = db.products.filter((x) => x.id !== id)
      pushLog(db, { userId, action: 'product.deleted', entity: 'product', entityId: id, description: `Deleted product ${p.name} (${p.sku})`, severity: 'warning' })
    }),
    bulkUpdateProducts: (ids, patch, userId) => mutate((db) => {
      db.products.forEach((p) => { if (ids.includes(p.id)) Object.assign(p, patch, { updatedAt: nowISO() }) })
      pushLog(db, { userId, action: 'product.bulk_updated', entity: 'product', description: `Bulk updated ${ids.length} product(s): ${Object.keys(patch).join(', ')}`, severity: 'info' })
    }),
    upsertCategory: (c, userId) => mutate((db) => {
      const ex = c.id ? db.categories.find((x) => x.id === c.id) : undefined
      if (ex) Object.assign(ex, c)
      else db.categories.push({ id: uid('cat'), name: c.name || 'New category', color: c.color || '#64748b', icon: c.icon || '📦', sortOrder: db.categories.length + 1 })
      pushLog(db, { userId, action: ex ? 'category.updated' : 'category.created', entity: 'category', entityId: c.id, description: `${ex ? 'Updated' : 'Created'} category ${c.name ?? ex?.name}`, severity: 'info' })
    }),
    deleteCategory: (id, userId) => mutate((db) => {
      const c = db.categories.find((x) => x.id === id)
      if (!c) return
      const fallback = db.categories.find((x) => x.id !== id)
      if (fallback) db.products.forEach((p) => { if (p.categoryId === id) p.categoryId = fallback.id })
      db.categories = db.categories.filter((x) => x.id !== id)
      pushLog(db, { userId, action: 'category.deleted', entity: 'category', entityId: id, description: `Deleted category ${c.name}`, severity: 'warning' })
    }),
    upsertBrand: (b, userId) => mutate((db) => {
      const ex = b.id ? db.brands.find((x) => x.id === b.id) : undefined
      if (ex) Object.assign(ex, b)
      else db.brands.push({ id: uid('b'), name: b.name || 'New brand' })
      pushLog(db, { userId, action: ex ? 'brand.updated' : 'brand.created', entity: 'brand', entityId: b.id, description: `${ex ? 'Updated' : 'Created'} brand ${b.name}`, severity: 'info' })
    }),
    deleteBrand: (id, userId) => mutate((db) => {
      const b = db.brands.find((x) => x.id === id)
      if (!b) return
      const fallback = db.brands.find((x) => x.id !== id)
      if (fallback) db.products.forEach((p) => { if (p.brandId === id) p.brandId = fallback.id })
      db.brands = db.brands.filter((x) => x.id !== id)
      pushLog(db, { userId, action: 'brand.deleted', entity: 'brand', entityId: id, description: `Deleted brand ${b.name}`, severity: 'warning' })
    }),
    upsertSupplier: (s, userId) => mutate((db) => {
      const ex = s.id ? db.suppliers.find((x) => x.id === s.id) : undefined
      if (ex) Object.assign(ex, s)
      else db.suppliers.push({ id: uid('sup'), name: s.name || 'New supplier', contactName: s.contactName, phone: s.phone, email: s.email, address: s.address, notes: s.notes, createdAt: nowISO() })
      pushLog(db, { userId, action: ex ? 'supplier.updated' : 'supplier.created', entity: 'supplier', entityId: s.id, description: `${ex ? 'Updated' : 'Created'} supplier ${s.name ?? ex?.name}`, severity: 'info' })
    }),
    deleteSupplier: (id, userId) => mutate((db) => {
      const s = db.suppliers.find((x) => x.id === id)
      if (!s) return
      db.suppliers = db.suppliers.filter((x) => x.id !== id)
      db.products.forEach((p) => { if (p.supplierId === id) p.supplierId = undefined })
      pushLog(db, { userId, action: 'supplier.deleted', entity: 'supplier', entityId: id, description: `Deleted supplier ${s.name}`, severity: 'warning' })
    }),

    // ── Inventory ────────────────────────────────────────────────────────
    adjustStock: (productId, qty, type, reason, userId, refId, serials) => mutate((db) => {
      const p = db.products.find((x) => x.id === productId)
      if (!p) return
      moveStock(db, productId, qty, type, userId, reason, refId)
      if (p.trackSerial && serials?.length) {
        if (qty > 0) p.serials.push(...serials)
        else p.serials = p.serials.filter((s) => !serials.includes(s))
      }
      pushLog(db, { userId, action: `stock.${type}`, entity: 'product', entityId: productId, description: `${qty > 0 ? '+' : ''}${qty} × ${p.name} (${type.replace(/_/g, ' ')})${reason ? ` – ${reason}` : ''}`, severity: qty < 0 && type !== 'sale' ? 'warning' : 'info', meta: { qty, type, reason } })
    }),

    // ── Customers ────────────────────────────────────────────────────────
    upsertCustomer: (c, userId) => {
      let result!: Customer
      mutate((db) => {
        const ex = c.id ? db.customers.find((x) => x.id === c.id) : undefined
        if (ex) { Object.assign(ex, c); result = ex }
        else {
          const nc: Customer = { id: uid('c'), name: c.name || 'Walk-in customer', phone: c.phone || '', email: c.email, notes: c.notes, storeCredit: c.storeCredit ?? 0, totalSpent: 0, visits: 0, tags: c.tags ?? [], createdAt: nowISO(), address: c.address, farm: c.farm, birthday: c.birthday }
          db.customers.push(nc)
          result = nc
        }
        // a customer has an address or a farm, never both: the farm wins when both are sent
        if (result.farm) result.address = undefined
        pushLog(db, { userId, action: ex ? 'customer.updated' : 'customer.created', entity: 'customer', entityId: result.id, description: `${ex ? 'Updated' : 'Created'} customer ${result.name}`, severity: 'info' })
      })
      return saved('customers', result, c.id)
    },
    deleteCustomer: (id, userId) => mutate((db) => {
      const c = db.customers.find((x) => x.id === id)
      if (!c) return
      db.customers = db.customers.filter((x) => x.id !== id)
      pushLog(db, { userId, action: 'customer.deleted', entity: 'customer', entityId: id, description: `Deleted customer ${c.name}`, severity: 'warning' })
    }),
    adjustStoreCredit: (customerId, amount, reason, userId, by) => {
      let res: { ok: boolean; message?: string; balance?: number } = { ok: false, message: 'Customer not found' }
      mutate((db) => {
        const c = db.customers.find((x) => x.id === customerId)
        if (!c) return
        const value = round2(amount)
        if (!Number.isFinite(value) || Math.abs(value) < 0.005) { res = { ok: false, message: 'Enter an amount greater than zero' }; return }
        if (!reason.trim()) { res = { ok: false, message: 'A reason is required' }; return }
        if (c.storeCredit + value < -0.005) { res = { ok: false, message: 'Store credit cannot go below zero' }; return }
        const before = c.storeCredit
        c.storeCredit = round2(Math.max(0, c.storeCredit + value))
        const approver = by?.approvedBy && by.approvedBy !== userId ? findUserName(db, by.approvedBy) : undefined
        pushLog(db, {
          userId, action: 'customer.credit', entity: 'customer', entityId: customerId, registerId: by?.registerId, severity: 'warning',
          description: `${value >= 0 ? 'Added' : 'Removed'} ${Math.abs(value).toFixed(2)} store credit by hand for ${c.name}: ${reason.trim()}${approver ? ` (approved by ${approver})` : ''}`,
          meta: { amount: value, before, after: c.storeCredit, reason: reason.trim(), approvedBy: by?.approvedBy, shiftId: by?.shiftId, customerName: c.name },
        })
        res = { ok: true, balance: c.storeCredit }
      })
      return res
    },

    // ── Staff ────────────────────────────────────────────────────────────
    upsertUser: (u, actorId) => {
      let result!: User
      mutate((db) => {
        const ex = u.id ? db.users.find((x) => x.id === u.id) : undefined
        if (ex) { Object.assign(ex, u); result = ex }
        else {
          const nu: User = { id: uid('u'), name: u.name || 'New staff', role: u.role || 'cashier', email: u.email || '', pin: u.pin || '1234', password: u.password, color: u.color || '#2563eb', active: u.active ?? true, permissions: u.permissions ?? ['sell', 'customers'], createdAt: nowISO(), phone: u.phone }
          db.users.push(nu)
          result = nu
        }
        pushLog(db, { userId: actorId, action: ex ? 'staff.updated' : 'staff.created', entity: 'user', entityId: result.id, description: `${ex ? 'Updated' : 'Created'} staff member ${result.name} (${result.role})`, severity: 'info' })
      })
      return saved('users', result, u.id)
    },
    deleteUser: (id, actorId) => mutate((db) => {
      const u = db.users.find((x) => x.id === id)
      if (!u || u.id === 'u_admin') return
      db.users = db.users.filter((x) => x.id !== id)
      pushLog(db, { userId: actorId, action: 'staff.deleted', entity: 'user', entityId: id, description: `Removed staff member ${u.name}`, severity: 'warning' })
    }),

    // ── Registers & shifts ───────────────────────────────────────────────
    upsertRegister: (r, userId) => mutate((db) => {
      const ex = r.id ? db.registers.find((x) => x.id === r.id) : undefined
      if (ex) Object.assign(ex, r)
      else {
        const id = uid('reg')
        db.registers.push({ id, name: r.name || `Register ${db.registers.length + 1}`, location: r.location || '', active: r.active ?? true, color: r.color || '#2563eb' })
      }
      pushLog(db, { userId, action: ex ? 'register.updated' : 'register.created', entity: 'register', entityId: r.id, description: `${ex ? 'Updated' : 'Created'} ${r.name ?? ex?.name}`, severity: 'info' })
    }),
    openShift: (registerId, userId, openingFloat, notes) => {
      let s!: Shift
      mutate((db) => {
        const existing = db.shifts.find((x) => x.registerId === registerId && x.status === 'open')
        if (existing) { s = existing; return }
        s = { id: uid('sh'), registerId, userId, status: 'open', openedAt: nowISO(), openingFloat, cashMovements: [], notes, salesTotal: 0, salesCount: 0, refundsTotal: 0, refundsCount: 0, cashSales: 0, cardSales: 0, otherSales: 0 }
        db.shifts.push(s)
        const reg = db.registers.find((x) => x.id === registerId)
        pushLog(db, { userId, action: 'shift.opened', entity: 'shift', entityId: s.id, description: `Opened ${reg?.name ?? registerId} with float ${db.settings.currencySymbol}${openingFloat.toFixed(2)}`, severity: 'info', registerId })
      })
      // return the saved shift, not the draft used inside mutate()
      return get().db.shifts.find((x) => x.registerId === registerId && x.status === 'open') ?? s
    },
    closeShift: (shiftId, closingCount, userId, notes, denominations) => {
      let s: Shift | undefined
      mutate((db) => {
        s = db.shifts.find((x) => x.id === shiftId)
        if (!s || s.status === 'closed') return
        const ins = s.cashMovements.filter((m) => m.type === 'in').reduce((a, m) => a + m.amount, 0)
        const outs = s.cashMovements.filter((m) => m.type === 'out').reduce((a, m) => a + m.amount, 0)
        s.expectedCash = round2(s.openingFloat + s.cashSales - Math.abs(s.refundsTotal) * 0 + ins - outs)
        // refunds paid in cash reduce expected cash: approximate via cash refunds recorded in transactions
        const cashRefunds = db.transactions.filter((t) => t.shiftId === s!.id && t.type === 'refund').reduce((a, t) => a + t.payments.filter((p) => p.method === 'cash').reduce((b, p) => b + p.amount, 0), 0)
        s.expectedCash = round2(s.expectedCash + cashRefunds + (s.invoiceCash ?? 0))
        s.closingCount = closingCount
        if (denominations) s.closingDenominations = denominations
        s.difference = round2(closingCount - s.expectedCash)
        s.closedAt = nowISO()
        s.status = 'closed'
        if (notes) s.notes = notes
        const reg = db.registers.find((x) => x.id === s!.registerId)
        pushLog(db, { userId, action: 'shift.closed', entity: 'shift', entityId: s.id, description: `Closed ${reg?.name} · sales ${db.settings.currencySymbol}${s.salesTotal.toFixed(2)} · variance ${db.settings.currencySymbol}${s.difference.toFixed(2)}`, severity: Math.abs(s.difference) >= 5 ? 'warning' : 'info', registerId: s.registerId, meta: { expected: s.expectedCash, counted: closingCount } })
        if (Math.abs(s.difference) >= 5) pushAlert(db, { type: 'shift_variance', title: 'Cash drawer variance', message: `${reg?.name} closed with ${s.difference > 0 ? 'surplus' : 'shortage'} of ${db.settings.currencySymbol}${Math.abs(s.difference).toFixed(2)} (${findUserName(db, s.userId)})`, severity: 'warning', link: '/admin/shifts' })
        // clear active cart on close
        db.carts = db.carts.filter((c) => !(c.registerId === s!.registerId && !c.heldAt))
      })
      return get().db.shifts.find((x) => x.id === shiftId)
    },
    cashMovement: (shiftId, type, amount, reason, userId) => mutate((db) => {
      const s = db.shifts.find((x) => x.id === shiftId)
      if (!s) return
      s.cashMovements.push({ id: uid('cm'), type, amount, reason, userId, createdAt: nowISO() })
      pushLog(db, { userId, action: `cash.${type}`, entity: 'shift', entityId: shiftId, description: `Cash ${type} ${db.settings.currencySymbol}${amount.toFixed(2)} – ${reason}`, severity: type === 'out' && amount >= 100 ? 'warning' : 'info', registerId: s.registerId })
    }),

    // ── Carts ────────────────────────────────────────────────────────────
    getActiveCart: (registerId, userId) => {
      const existing = get().db.carts.find((c) => c.registerId === registerId && !c.heldAt)
      if (existing) return existing
      let cart!: Cart
      mutate((db) => { cart = ensureActiveCart(db, registerId, userId) })
      return saved('carts', cart)
    },
    addToCart: (registerId, userId, productId, qty = 1, serial) => {
      let res: { ok: boolean; message?: string } = { ok: true }
      mutate((db) => {
        const p = db.products.find((x) => x.id === productId)
        if (!p) { res = { ok: false, message: 'Product not found' }; return }
        if (!p.active) { res = { ok: false, message: 'Product is inactive' }; return }
        const cart = ensureActiveCart(db, registerId, userId)
        const inCart = cart.lines.filter((l) => l.productId === productId && !l.isRefund).reduce((a, l) => a + l.qty, 0)
        if (p.categoryId !== 'cat_service' && !db.settings.allowOversell && p.stock - inCart < qty) { res = { ok: false, message: `Only ${Math.max(0, p.stock - inCart)} in stock for ${p.name}` }; return }
        if (p.trackSerial) {
          const used = cart.lines.filter((l) => l.productId === productId).map((l) => l.serial)
          const pickSerial = serial ?? p.serials.find((s) => !used.includes(s))
          for (let i = 0; i < qty; i++) {
            const s = i === 0 ? pickSerial : p.serials.find((x) => !used.includes(x) && x !== pickSerial)
            cart.lines.push({ id: uid('ln'), productId, name: p.name, sku: p.sku, emoji: p.emoji, unitPrice: p.price, originalPrice: p.price, qty: 1, taxable: p.taxable, serial: s })
            if (s) used.push(s)
          }
        } else {
          const line = cart.lines.find((l) => l.productId === productId && !l.isRefund && !l.discount && l.unitPrice === p.price)
          if (line) line.qty += qty
          else cart.lines.push({ id: uid('ln'), productId, name: p.name, sku: p.sku, emoji: p.emoji, unitPrice: p.price, originalPrice: p.price, qty, taxable: p.taxable })
        }
        cart.updatedAt = nowISO()
      })
      return res
    },
    updateLine: (registerId, lineId, patch) => mutate((db) => {
      const cart = db.carts.find((c) => c.registerId === registerId && !c.heldAt)
      const line = cart?.lines.find((l) => l.id === lineId)
      if (!cart || !line) return
      Object.assign(line, patch)
      if (line.qty <= 0) cart.lines = cart.lines.filter((l) => l.id !== lineId)
      cart.updatedAt = nowISO()
    }),
    removeLine: (registerId, lineId) => mutate((db) => {
      const cart = db.carts.find((c) => c.registerId === registerId && !c.heldAt)
      if (!cart) return
      cart.lines = cart.lines.filter((l) => l.id !== lineId)
      cart.updatedAt = nowISO()
    }),
    setCartDiscount: (registerId, discount) => mutate((db) => {
      const cart = db.carts.find((c) => c.registerId === registerId && !c.heldAt)
      if (!cart) return
      cart.discount = discount && discount.value > 0 ? discount : undefined
      cart.updatedAt = nowISO()
    }),
    setCartCustomer: (registerId, customerId) => mutate((db) => {
      const cart = db.carts.find((c) => c.registerId === registerId && !c.heldAt)
      if (!cart) return
      cart.customerId = customerId
      cart.updatedAt = nowISO()
    }),
    setCartPromo: (registerId, code) => {
      let res: { ok: boolean; message?: string } = { ok: true }
      mutate((db) => {
        const cart = db.carts.find((c) => c.registerId === registerId && !c.heldAt)
        if (!cart) return
        if (!code) { cart.promoCode = undefined; return }
        const promo = db.promotions.find((p) => p.code?.toLowerCase() === code.toLowerCase())
        if (!promo) { res = { ok: false, message: 'Unknown promo code' }; return }
        if (!promo.active) { res = { ok: false, message: 'Promotion is inactive' }; return }
        const now = Date.now()
        if (new Date(promo.startsAt).getTime() > now) { res = { ok: false, message: 'Promotion has not started yet' }; return }
        if (new Date(promo.endsAt).getTime() < now) { res = { ok: false, message: 'Promotion has expired' }; return }
        cart.promoCode = promo.code
        cart.updatedAt = nowISO()
      })
      return res
    },
    setCartNote: (registerId, note) => mutate((db) => {
      const cart = db.carts.find((c) => c.registerId === registerId && !c.heldAt)
      if (cart) cart.note = note
    }),
    clearCart: (registerId, userId, reason) => mutate((db) => {
      const cart = db.carts.find((c) => c.registerId === registerId && !c.heldAt)
      if (!cart) return
      if (cart.lines.length) pushLog(db, { userId, action: 'cart.cleared', entity: 'cart', entityId: cart.id, description: `Cleared cart with ${cart.lines.length} line(s)${reason ? ` – ${reason}` : ''}`, severity: 'info', registerId })
      db.carts = db.carts.filter((c) => c.id !== cart.id)
    }),
    holdCart: (registerId, userId, label) => mutate((db) => {
      const cart = db.carts.find((c) => c.registerId === registerId && !c.heldAt)
      if (!cart || !cart.lines.length) return
      cart.heldAt = nowISO()
      cart.label = label || `Hold ${db.carts.filter((c) => c.heldAt).length + 1}`
      pushLog(db, { userId, action: 'cart.held', entity: 'cart', entityId: cart.id, description: `Put sale on hold: ${cart.label} (${cart.lines.length} lines)`, severity: 'info', registerId })
    }),
    recallCart: (registerId, userId, cartId) => mutate((db) => {
      const held = db.carts.find((c) => c.id === cartId)
      if (!held) return
      const active = db.carts.find((c) => c.registerId === registerId && !c.heldAt)
      if (active && active.lines.length) { active.heldAt = nowISO(); active.label = active.label || `Hold ${db.carts.filter((c) => c.heldAt).length + 1}` }
      else if (active) db.carts = db.carts.filter((c) => c.id !== active.id)
      held.heldAt = undefined
      held.registerId = registerId
      held.userId = userId
      pushLog(db, { userId, action: 'cart.recalled', entity: 'cart', entityId: held.id, description: `Recalled held sale: ${held.label}`, severity: 'info', registerId })
    }),
    deleteHeldCart: (cartId, userId) => mutate((db) => {
      const c = db.carts.find((x) => x.id === cartId)
      if (!c) return
      db.carts = db.carts.filter((x) => x.id !== cartId)
      pushLog(db, { userId, action: 'cart.discarded', entity: 'cart', entityId: cartId, description: `Discarded held sale: ${c.label}`, severity: 'info', registerId: c.registerId })
    }),

    // ── Checkout ─────────────────────────────────────────────────────────
    checkout: (input) => {
      let res: { ok: boolean; transaction?: Transaction; message?: string } = { ok: false, message: 'Unknown error' }
      mutate((db) => {
        const cart = db.carts.find((c) => c.registerId === input.registerId && !c.heldAt)
        if (!cart || !cart.lines.length) { res = { ok: false, message: 'Cart is empty' }; return }
        const shift = db.shifts.find((s) => s.registerId === input.registerId && s.status === 'open')
        if (!shift) { res = { ok: false, message: 'No open shift on this register' }; return }
        const promo = cart.promoCode ? db.promotions.find((p) => p.code === cart.promoCode) : undefined
        const totals = calcCart(cart, db.settings, promo, db.products)
        const customer = cart.customerId ? db.customers.find((c) => c.id === cart.customerId) : undefined
        const due = round2(totals.total)
        const paid = round2(input.payments.reduce((a, p) => a + p.amount, 0))
        if (paid + 0.005 < due) { res = { ok: false, message: `Payment short by ${db.settings.currencySymbol}${(due - paid).toFixed(2)}` }; return }
        // validate stock again
        for (const l of cart.lines) {
          const p = db.products.find((x) => x.id === l.productId)
          if (!p) { res = { ok: false, message: `Product missing: ${l.name}` }; return }
          if (p.categoryId !== 'cat_service' && !db.settings.allowOversell && !l.isRefund && p.stock < l.qty) { res = { ok: false, message: `Insufficient stock for ${p.name}` }; return }
        }
        // store credit check
        const credit = input.payments.filter((p) => p.method === 'store_credit').reduce((a, p) => a + p.amount, 0)
        if (credit > 0 && (!customer || customer.storeCredit + 0.005 < credit)) { res = { ok: false, message: 'Insufficient store credit' }; return }

        const tendered = input.payments.reduce((a, p) => a + (p.tendered ?? p.amount), 0)
        const change = round2(Math.max(0, tendered - due))
        const lines = toTransactionLines(cart, totals, db.products)
        const number = nextTxNumber(db)
        const tx: Transaction = {
          id: uid('tx'), number, type: 'sale', status: 'completed', registerId: input.registerId, shiftId: shift.id, userId: input.userId, customerId: cart.customerId,
          lines, subtotal: totals.subtotal, discountTotal: totals.discountTotal, cartDiscount: cart.discount, promoCode: cart.promoCode, taxTotal: totals.tax, total: due,
          payments: input.payments.map((p) => ({ ...p, id: uid('pay'), createdAt: nowISO() })), change, note: input.note ?? cart.note, createdAt: nowISO(),
          costTotal: round2(lines.reduce((a, l) => a + l.cost * l.qty, 0)),
        }
        db.transactions.push(tx)
        // stock & serials
        for (const l of cart.lines) {
          const p = db.products.find((x) => x.id === l.productId)!
          if (p.categoryId !== 'cat_service') moveStock(db, p.id, -l.qty, 'sale', input.userId, undefined, tx.id, l.serial)
          if (l.serial) p.serials = p.serials.filter((s) => s !== l.serial)
          p.soldCount += l.qty
        }
        // shift totals
        shift.salesTotal = round2(shift.salesTotal + due)
        shift.salesCount++
        tx.payments.forEach((p) => {
          if (p.method === 'cash') shift.cashSales = round2(shift.cashSales + p.amount - (p.tendered ? 0 : 0))
          else if (p.method === 'card') shift.cardSales = round2(shift.cardSales + p.amount)
          else shift.otherSales = round2(shift.otherSales + p.amount)
        })
        // cash: amount recorded is amount applied (tendered - change is handled since amount = due share)
        // customer
        if (customer) {
          customer.totalSpent = round2(customer.totalSpent + due)
          customer.visits++
          customer.lastVisitAt = nowISO()
          if (credit > 0) customer.storeCredit = round2(customer.storeCredit - credit)
        }
        if (promo) promo.usageCount++
        // log & alerts
        pushLog(db, { userId: input.userId, action: 'sale.completed', entity: 'transaction', entityId: tx.id, description: `Sale ${tx.number} · ${lines.length} item(s) · ${db.settings.currencySymbol}${due.toFixed(2)} (${tx.payments.map((p) => p.method).join(' + ')})`, severity: 'info', registerId: input.registerId, meta: { total: due } })
        if (tx.discountTotal > 0) {
          const pctOff = totals.subtotal > 0 ? (tx.discountTotal / totals.subtotal) * 100 : 0
          const big = pctOff >= db.settings.largeDiscountThreshold
          pushLog(db, { userId: input.userId, action: 'sale.discount', entity: 'transaction', entityId: tx.id, description: `Discount of ${db.settings.currencySymbol}${tx.discountTotal.toFixed(2)} (${pctOff.toFixed(0)}%) applied on ${tx.number}${input.approvedBy ? ` · approved by ${findUserName(db, input.approvedBy)}` : ''}`, severity: big ? 'warning' : 'info', registerId: input.registerId })
          if (big) pushAlert(db, { type: 'large_discount', title: 'Large discount applied', message: `${findUserName(db, input.userId)} applied ${pctOff.toFixed(0)}% off on ${tx.number} (${db.settings.currencySymbol}${tx.discountTotal.toFixed(2)})`, severity: 'warning', link: `/admin/transactions/${tx.id}` })
        }
        cart.lines.forEach((l) => {
          if (l.unitPrice !== l.originalPrice) {
            pushLog(db, { userId: input.userId, action: 'sale.price_override', entity: 'transaction', entityId: tx.id, description: `Price override on ${l.name}: ${l.originalPrice} → ${l.unitPrice} (${tx.number})`, severity: 'warning', registerId: input.registerId })
            pushAlert(db, { type: 'price_override', title: 'Price override', message: `${findUserName(db, input.userId)} changed ${l.name} from ${db.settings.currencySymbol}${l.originalPrice.toFixed(2)} to ${db.settings.currencySymbol}${l.unitPrice.toFixed(2)} on ${tx.number}`, severity: 'warning', link: `/admin/transactions/${tx.id}` })
          }
        })
        // remove cart
        db.carts = db.carts.filter((c) => c.id !== cart.id)
        res = { ok: true, transaction: tx }
      })
      return res
    },
    refund: (input) => {
      let res: { ok: boolean; transaction?: Transaction; message?: string } = { ok: false, message: 'Unknown error' }
      mutate((db) => {
        const orig = db.transactions.find((t) => t.id === input.transactionId)
        if (!orig || orig.type !== 'sale') { res = { ok: false, message: 'Original sale not found' }; return }
        if (orig.status === 'voided' || orig.status === 'refunded') { res = { ok: false, message: 'Transaction already fully refunded or voided' }; return }
        // No money goes back to the customer: every return is paid into their store credit.
        const customer = db.customers.find((c) => c.id === (orig.customerId ?? input.customerId))
        if (!customer) { res = { ok: false, message: 'Choose the customer who receives the store credit' }; return }
        const shift = db.shifts.find((s) => s.registerId === input.registerId && s.status === 'open')
        const lines = input.lines.filter((l) => l.qty > 0).map((l) => {
          const ol = orig.lines.find((x) => x.id === l.lineId)!
          const avail = ol.qty - ol.refundedQty
          const qty = Math.min(l.qty, avail)
          const per = ol.lineTotal / ol.qty
          const perTax = ol.taxAmount / ol.qty
          const perDisc = ol.discountAmount / ol.qty
          return { ol, qty, restock: l.restock, per, perTax, perDisc }
        }).filter((x) => x.qty > 0)
        if (!lines.length) { res = { ok: false, message: 'Nothing to refund' }; return }
        const total = -round2(lines.reduce((a, x) => a + x.per * x.qty, 0))
        const number = nextTxNumber(db)
        const tx: Transaction = {
          id: uid('tx'), number, type: 'refund', status: 'completed', registerId: input.registerId, shiftId: shift?.id, userId: input.userId, customerId: customer.id,
          lines: lines.map((x) => ({ ...x.ol, id: uid('ln'), qty: -x.qty, lineTotal: -round2(x.per * x.qty), taxAmount: -round2(x.perTax * x.qty), discountAmount: -round2(x.perDisc * x.qty), refundedQty: 0 })),
          subtotal: -round2(lines.reduce((a, x) => a + x.ol.unitPrice * x.qty, 0)), discountTotal: -round2(lines.reduce((a, x) => a + x.perDisc * x.qty, 0)), taxTotal: -round2(lines.reduce((a, x) => a + x.perTax * x.qty, 0)),
          total, payments: [{ id: uid('pay'), method: 'store_credit', amount: total, createdAt: nowISO() }], change: 0, note: input.reason, createdAt: nowISO(), refundOf: orig.id,
          costTotal: -round2(lines.reduce((a, x) => a + x.ol.cost * x.qty, 0)),
        }
        db.transactions.push(tx)
        lines.forEach((x) => {
          x.ol.refundedQty += x.qty
          const p = db.products.find((pp) => pp.id === x.ol.productId)
          if (p) {
            p.soldCount -= x.qty
            if (x.restock && p.categoryId !== 'cat_service') {
              moveStock(db, p.id, x.qty, 'refund', input.userId, input.reason, tx.id, x.ol.serial)
              if (x.ol.serial && p.trackSerial) p.serials.push(x.ol.serial)
            } else if (!x.restock && p.categoryId !== 'cat_service') {
              db.stockMovements.push({ id: uid('sm'), productId: p.id, type: 'damage', qty: 0, before: p.stock, after: p.stock, reason: `Refund without restock – ${input.reason}`, refId: tx.id, userId: input.userId, createdAt: nowISO(), serial: x.ol.serial })
            }
          }
        })
        const allRefunded = orig.lines.every((l) => l.refundedQty >= l.qty)
        orig.status = allRefunded ? 'refunded' : 'partially_refunded'
        if (shift) { shift.refundsTotal = round2(shift.refundsTotal + total); shift.refundsCount++ }
        if (!orig.customerId) orig.customerId = customer.id
        customer.totalSpent = round2(customer.totalSpent + total)
        customer.storeCredit = round2(customer.storeCredit + Math.abs(total))
        const big = Math.abs(total) >= db.settings.largeRefundThreshold
        pushLog(db, { userId: input.userId, action: 'refund.completed', entity: 'transaction', entityId: tx.id, description: `Refund ${tx.number} for ${orig.number} · ${db.settings.currencySymbol}${Math.abs(total).toFixed(2)} to ${customer.name}'s store credit – ${input.reason}${input.approvedBy ? ` · approved by ${findUserName(db, input.approvedBy)}` : ''}`, severity: big ? 'warning' : 'info', registerId: input.registerId, meta: { approvedBy: input.approvedBy } })
        if (big) pushAlert(db, { type: 'large_refund', title: 'Large refund processed', message: `${findUserName(db, input.userId)} refunded ${db.settings.currencySymbol}${Math.abs(total).toFixed(2)} on ${orig.number}`, severity: 'warning', link: `/admin/transactions/${tx.id}` })
        res = { ok: true, transaction: tx }
      })
      return res
    },
    voidTransaction: (transactionId, userId, reason, approvedBy) => {
      let res: { ok: boolean; message?: string } = { ok: false, message: 'Unknown error' }
      mutate((db) => {
        const tx = db.transactions.find((t) => t.id === transactionId)
        if (!tx) { res = { ok: false, message: 'Transaction not found' }; return }
        if (tx.status !== 'completed' || tx.type !== 'sale') { res = { ok: false, message: 'Only completed sales can be voided' }; return }
        if (tx.lines.some((l) => l.refundedQty > 0)) { res = { ok: false, message: 'Transaction has refunds; void not allowed' }; return }
        tx.status = 'voided'
        tx.voidedAt = nowISO()
        tx.voidReason = reason
        tx.lines.forEach((l) => {
          const p = db.products.find((x) => x.id === l.productId)
          if (!p) return
          p.soldCount -= l.qty
          if (p.categoryId !== 'cat_service') moveStock(db, p.id, l.qty, 'refund', userId, `Void ${tx.number}`, tx.id, l.serial)
          if (l.serial && p.trackSerial) p.serials.push(l.serial)
        })
        const shift = tx.shiftId ? db.shifts.find((s) => s.id === tx.shiftId) : undefined
        if (shift && shift.status === 'open') {
          shift.salesTotal = round2(shift.salesTotal - tx.total)
          shift.salesCount--
          tx.payments.forEach((p) => {
            if (p.method === 'cash') shift.cashSales = round2(shift.cashSales - p.amount)
            else if (p.method === 'card') shift.cardSales = round2(shift.cardSales - p.amount)
            else shift.otherSales = round2(shift.otherSales - p.amount)
          })
        }
        const customer = tx.customerId ? db.customers.find((c) => c.id === tx.customerId) : undefined
        if (customer) {
          customer.totalSpent = round2(customer.totalSpent - tx.total)
          // store credit spent on the voided sale goes back to the customer
          const creditUsed = tx.payments.filter((p) => p.method === 'store_credit').reduce((a, p) => a + p.amount, 0)
          if (creditUsed > 0) customer.storeCredit = round2(customer.storeCredit + creditUsed)
        }
        pushLog(db, { userId, action: 'sale.voided', entity: 'transaction', entityId: tx.id, description: `Voided ${tx.number} (${db.settings.currencySymbol}${tx.total.toFixed(2)}) – ${reason}${approvedBy ? ` · approved by ${findUserName(db, approvedBy)}` : ''}`, severity: 'critical', registerId: tx.registerId })
        pushAlert(db, { type: 'void', title: 'Transaction voided', message: `${findUserName(db, userId)} voided ${tx.number} for ${db.settings.currencySymbol}${tx.total.toFixed(2)} – ${reason}`, severity: 'critical', link: `/admin/transactions/${tx.id}` })
        res = { ok: true }
      })
      return res
    },

    // ── Customer invoices (phones and tablets on account) ────────────────
    createInvoice: (input) => {
      let res: { ok: boolean; invoice?: Invoice; payment?: InvoicePayment; message?: string } = { ok: false, message: 'Unknown error' }
      let done: { invoiceId: ID; paymentId?: ID } | undefined
      mutate((db) => {
        const customer = db.customers.find((c) => c.id === input.customerId)
        if (!customer) { res = { ok: false, message: 'Customer not found' }; return }
        const items = input.items.filter((i) => i.description.trim() && i.qty > 0)
        if (!items.length) { res = { ok: false, message: 'Add at least one item' }; return }
        // stock check for catalog items
        for (const it of items) {
          if (!it.productId) continue
          const p = db.products.find((x) => x.id === it.productId)
          if (!p) { res = { ok: false, message: `Product missing: ${it.description}` }; return }
          if (p.categoryId !== 'cat_service' && !db.settings.allowOversell && p.stock < it.qty) { res = { ok: false, message: `Only ${p.stock} in stock for ${p.name}` }; return }
        }
        const totals = invoiceTotals(items, db.settings)
        const down = round2(Math.max(0, input.downPayment))
        if (down > totals.total + 0.005) { res = { ok: false, message: 'Down payment is more than the invoice total' }; return }
        const financed = round2(totals.total - down)
        if (financed > 0.005 && !(input.installment > 0)) { res = { ok: false, message: 'Enter the amount of each payment' }; return }
        if (down > 0 && input.downMethod === 'store_credit' && customer.storeCredit + 0.005 < down) { res = { ok: false, message: 'Not enough store credit for the down payment' }; return }
        const now = nowISO()
        const inv: Invoice = {
          id: uid('inv'), number: nextDocNumber(db, 'INV'), customerId: customer.id, status: 'open',
          items: items.map((i) => ({ ...i, id: uid('ii'), description: i.description.trim(), serial: i.serial?.trim() || undefined, unitPrice: round2(i.unitPrice) })),
          subtotal: totals.subtotal, tax: totals.tax, total: totals.total, payments: [], paid: 0, balance: totals.total,
          frequency: input.frequency, installment: financed > 0.005 ? round2(Math.min(input.installment, financed)) : 0, firstDueAt: input.firstDueAt.slice(0, 10),
          notes: input.notes?.trim() || undefined, userId: input.userId, registerId: input.registerId, createdAt: now,
        }
        let payment: InvoicePayment | undefined
        if (down > 0) {
          const shiftId = bookInvoicePayment(db, input.registerId, input.downMethod, down)
          payment = { id: uid('ipay'), number: nextDocNumber(db, 'PAY'), kind: 'down', amount: down, method: input.downMethod, reference: input.downReference?.trim() || undefined, userId: input.userId, registerId: input.registerId, shiftId, createdAt: now }
          inv.payments.push(payment)
          inv.paid = down
          inv.balance = round2(totals.total - down)
          if (input.downMethod === 'store_credit') customer.storeCredit = round2(customer.storeCredit - down)
          customer.totalSpent = round2(customer.totalSpent + down)
        }
        if (inv.balance <= 0.005) { inv.balance = 0; inv.status = 'paid'; inv.paidAt = now }
        // the device leaves the shop now
        for (const it of inv.items) {
          if (!it.productId) continue
          const p = db.products.find((x) => x.id === it.productId)!
          if (p.categoryId !== 'cat_service') moveStock(db, p.id, -it.qty, 'sale', input.userId, `Invoice ${inv.number}`, inv.id, it.serial)
          if (it.serial) p.serials = p.serials.filter((x) => x !== it.serial)
          p.soldCount += it.qty
        }
        customer.visits++
        customer.lastVisitAt = now
        db.invoices.push(inv)
        pushLog(db, { userId: input.userId, action: 'invoice.created', entity: 'invoice', entityId: inv.id, description: `Invoice ${inv.number} for ${customer.name} · ${inv.items.map((i) => i.description).join(', ')} · ${sym(db)}${inv.total.toFixed(2)}${down > 0 ? ` · ${sym(db)}${down.toFixed(2)} down` : ''}${inv.balance > 0 ? ` · ${sym(db)}${inv.installment.toFixed(2)} ${inv.frequency}` : ''}`, severity: 'info', registerId: input.registerId, meta: { total: inv.total, balance: inv.balance } })
        done = { invoiceId: inv.id, paymentId: payment?.id }
      })
      return settled(done, res)
    },
    payInvoice: (input) => {
      let res: { ok: boolean; invoice?: Invoice; payment?: InvoicePayment; message?: string } = { ok: false, message: 'Unknown error' }
      let done: { invoiceId: ID; paymentId?: ID } | undefined
      mutate((db) => {
        const inv = db.invoices.find((i) => i.id === input.invoiceId)
        if (!inv) { res = { ok: false, message: 'Invoice not found' }; return }
        if (inv.status !== 'open') { res = { ok: false, message: inv.status === 'paid' ? 'This invoice is already paid in full' : 'This invoice was voided' }; return }
        const amount = round2(input.amount)
        if (!(amount > 0)) { res = { ok: false, message: 'Enter the amount received' }; return }
        if (amount > inv.balance + 0.005) { res = { ok: false, message: `The balance is only ${sym(db)}${inv.balance.toFixed(2)}` }; return }
        const customer = db.customers.find((c) => c.id === inv.customerId)
        if (input.method === 'store_credit' && (!customer || customer.storeCredit + 0.005 < amount)) { res = { ok: false, message: 'Not enough store credit' }; return }
        const now = nowISO()
        const shiftId = bookInvoicePayment(db, input.registerId, input.method, amount)
        const payment: InvoicePayment = { id: uid('ipay'), number: nextDocNumber(db, 'PAY'), kind: 'installment', amount, method: input.method, reference: input.reference?.trim() || undefined, note: input.note?.trim() || undefined, userId: input.userId, registerId: input.registerId, shiftId, createdAt: now }
        inv.payments.push(payment)
        inv.paid = round2(inv.paid + amount)
        inv.balance = round2(Math.max(0, inv.total - inv.paid))
        if (inv.balance <= 0.005) { inv.balance = 0; inv.status = 'paid'; inv.paidAt = now }
        if (customer) {
          if (input.method === 'store_credit') customer.storeCredit = round2(customer.storeCredit - amount)
          customer.totalSpent = round2(customer.totalSpent + amount)
          customer.lastVisitAt = now
        }
        pushLog(db, { userId: input.userId, action: 'invoice.payment', entity: 'invoice', entityId: inv.id, description: `Payment ${payment.number} of ${sym(db)}${amount.toFixed(2)} (${input.method.replace('_', ' ')}) on ${inv.number} · ${customer?.name ?? 'customer'} · balance ${sym(db)}${inv.balance.toFixed(2)}`, severity: 'info', registerId: input.registerId, meta: { amount, balance: inv.balance } })
        if (inv.status === 'paid') pushLog(db, { userId: input.userId, action: 'invoice.paid', entity: 'invoice', entityId: inv.id, description: `Invoice ${inv.number} paid in full by ${customer?.name ?? 'customer'}`, severity: 'info', registerId: input.registerId })
        done = { invoiceId: inv.id, paymentId: payment?.id }
      })
      return settled(done, res)
    },
    voidInvoice: (invoiceId, userId, reason, restock) => {
      let res: { ok: boolean; credited?: number; message?: string } = { ok: false, message: 'Unknown error' }
      mutate((db) => {
        const inv = db.invoices.find((i) => i.id === invoiceId)
        if (!inv) { res = { ok: false, message: 'Invoice not found' }; return }
        if (inv.status === 'void') { res = { ok: false, message: 'Invoice already voided' }; return }
        const customer = db.customers.find((c) => c.id === inv.customerId)
        const credited = inv.paid
        inv.status = 'void'
        inv.voidedAt = nowISO()
        inv.voidReason = reason
        // what the customer already paid is never handed back as money: it becomes store credit
        if (customer && credited > 0) customer.storeCredit = round2(customer.storeCredit + credited)
        for (const it of inv.items) {
          const p = it.productId ? db.products.find((x) => x.id === it.productId) : undefined
          if (!p) continue
          p.soldCount -= it.qty
          if (restock && p.categoryId !== 'cat_service') {
            moveStock(db, p.id, it.qty, 'refund', userId, `Void ${inv.number}`, inv.id, it.serial)
            if (it.serial && p.trackSerial) p.serials.push(it.serial)
          }
        }
        pushLog(db, { userId, action: 'invoice.voided', entity: 'invoice', entityId: inv.id, description: `Voided invoice ${inv.number} (${customer?.name ?? 'customer'}) – ${reason}${credited > 0 ? ` · ${sym(db)}${credited.toFixed(2)} moved to store credit` : ''}`, severity: 'critical', registerId: inv.registerId })
        pushAlert(db, { type: 'void', title: 'Invoice voided', message: `${findUserName(db, userId)} voided ${inv.number} for ${customer?.name ?? 'customer'} – ${reason}`, severity: 'critical', link: '/admin/invoices' })
        res = { ok: true, credited }
      })
      return res
    },

    // ── Promotions ───────────────────────────────────────────────────────
    upsertPromotion: (p, userId) => mutate((db) => {
      const ex = p.id ? db.promotions.find((x) => x.id === p.id) : undefined
      if (ex) Object.assign(ex, p)
      else db.promotions.push({ id: uid('promo'), name: p.name || 'New promotion', code: p.code, type: p.type || 'percent', value: p.value ?? 0, scope: p.scope || 'all', targetIds: p.targetIds ?? [], minQty: p.minQty, startsAt: p.startsAt || nowISO(), endsAt: p.endsAt || nowISO(), active: p.active ?? true, usageCount: 0, description: p.description })
      pushLog(db, { userId, action: ex ? 'promotion.updated' : 'promotion.created', entity: 'promotion', entityId: p.id, description: `${ex ? 'Updated' : 'Created'} promotion ${p.name ?? ex?.name}`, severity: 'info' })
    }),
    deletePromotion: (id, userId) => mutate((db) => {
      const p = db.promotions.find((x) => x.id === id)
      db.promotions = db.promotions.filter((x) => x.id !== id)
      if (p) pushLog(db, { userId, action: 'promotion.deleted', entity: 'promotion', entityId: id, description: `Deleted promotion ${p.name}`, severity: 'warning' })
    }),

    // ── Purchase orders ──────────────────────────────────────────────────
    upsertPurchaseOrder: (po, userId) => {
      let result!: PurchaseOrder
      mutate((db) => {
        const ex = po.id ? db.purchaseOrders.find((x) => x.id === po.id) : undefined
        if (ex) { Object.assign(ex, po); result = ex }
        else {
          const n: PurchaseOrder = { id: uid('po'), number: `PO-${pad(db.settings.nextPONumber++, 4)}`, supplierId: po.supplierId || db.suppliers[0]?.id || '', lines: po.lines ?? [], status: po.status || 'draft', createdAt: nowISO(), expectedAt: po.expectedAt, userId, notes: po.notes }
          db.purchaseOrders.push(n)
          result = n
        }
        pushLog(db, { userId, action: ex ? 'po.updated' : 'po.created', entity: 'purchase_order', entityId: result.id, description: `${ex ? 'Updated' : 'Created'} purchase order ${result.number}`, severity: 'info' })
      })
      return saved('purchaseOrders', result, po.id)
    },
    setPOStatus: (id, status, userId) => mutate((db) => {
      const po = db.purchaseOrders.find((x) => x.id === id)
      if (!po) return
      po.status = status
      pushLog(db, { userId, action: 'po.status', entity: 'purchase_order', entityId: id, description: `${po.number} marked as ${status}`, severity: status === 'cancelled' ? 'warning' : 'info' })
    }),
    receivePO: (id, received, userId) => mutate((db) => {
      const po = db.purchaseOrders.find((x) => x.id === id)
      if (!po) return
      po.lines.forEach((l) => {
        const q = Math.max(0, Math.min(received[l.id] ?? 0, l.qty - l.received))
        if (q > 0) {
          l.received += q
          moveStock(db, l.productId, q, 'purchase', userId, `Received on ${po.number}`, po.id)
          const p = db.products.find((x) => x.id === l.productId)
          if (p) { p.cost = l.cost; if (p.trackSerial) for (let i = 0; i < q; i++) p.serials.push(`35${String(Date.now() + i).slice(-13)}`) }
        }
      })
      const full = po.lines.every((l) => l.received >= l.qty)
      po.status = full ? 'received' : 'partial'
      if (full) po.receivedAt = nowISO()
      const sup = db.suppliers.find((s) => s.id === po.supplierId)
      pushLog(db, { userId, action: full ? 'po.received' : 'po.partial', entity: 'purchase_order', entityId: id, description: `${full ? 'Fully' : 'Partially'} received ${po.number} from ${sup?.name}`, severity: 'info' })
      if (full) pushAlert(db, { type: 'po_received', title: 'Purchase order received', message: `${po.number} from ${sup?.name} has been fully received into stock.`, severity: 'info', link: '/admin/purchase-orders' })
    }),
    deletePurchaseOrder: (id, userId) => mutate((db) => {
      const po = db.purchaseOrders.find((x) => x.id === id)
      db.purchaseOrders = db.purchaseOrders.filter((x) => x.id !== id)
      if (po) pushLog(db, { userId, action: 'po.deleted', entity: 'purchase_order', entityId: id, description: `Deleted ${po.number}`, severity: 'warning' })
    }),

    // ── Repairs ──────────────────────────────────────────────────────────
    upsertRepair: (t, userId) => {
      let result!: RepairTicket
      mutate((db) => {
        const ex = t.id ? db.repairs.find((x) => x.id === t.id) : undefined
        if (ex) { Object.assign(ex, t, { updatedAt: nowISO() }); result = ex }
        else {
          const n: RepairTicket = { id: uid('rep'), number: `RP-${pad(db.settings.nextRepairNumber++, 4)}`, customerId: t.customerId || '', device: t.device || '', imei: t.imei, issue: t.issue || '', status: t.status || 'received', estimate: t.estimate ?? 0, deposit: t.deposit ?? 0, technicianId: t.technicianId, createdAt: nowISO(), updatedAt: nowISO(), promisedAt: t.promisedAt, notes: [], paid: false }
          db.repairs.push(n)
          result = n
        }
        pushLog(db, { userId, action: ex ? 'repair.updated' : 'repair.created', entity: 'repair', entityId: result.id, description: `${ex ? 'Updated' : 'Opened'} repair ticket ${result.number} – ${result.device}: ${result.issue}`, severity: 'info' })
      })
      return saved('repairs', result, t.id)
    },
    setRepairStatus: (id, status, userId, note) => mutate((db) => {
      const t = db.repairs.find((x) => x.id === id)
      if (!t) return
      t.status = status
      t.updatedAt = nowISO()
      if (status === 'collected') t.paid = true
      if (note) t.notes.push({ id: uid('rn'), userId, text: note, createdAt: nowISO() })
      pushLog(db, { userId, action: 'repair.status', entity: 'repair', entityId: id, description: `${t.number} → ${status.replace(/_/g, ' ')}`, severity: 'info' })
      if (status === 'ready') {
        const c = db.customers.find((x) => x.id === t.customerId)
        pushAlert(db, { type: 'repair_ready', title: 'Repair ready for pickup', message: `${t.number} · ${t.device} is ready. Notify ${c?.name ?? 'customer'}.`, severity: 'info', link: '/admin/repairs' })
      }
    }),
    addRepairNote: (id, text, userId) => mutate((db) => {
      const t = db.repairs.find((x) => x.id === id)
      if (!t) return
      t.notes.push({ id: uid('rn'), userId, text, createdAt: nowISO() })
      t.updatedAt = nowISO()
    }),
    deleteRepair: (id, userId) => mutate((db) => {
      const t = db.repairs.find((x) => x.id === id)
      db.repairs = db.repairs.filter((x) => x.id !== id)
      if (t) pushLog(db, { userId, action: 'repair.deleted', entity: 'repair', entityId: id, description: `Deleted repair ticket ${t.number}`, severity: 'warning' })
    }),

    // ── Alerts ───────────────────────────────────────────────────────────
    markAlertRead: (id, read = true) => mutate((db) => { const a = db.alerts.find((x) => x.id === id); if (a) a.read = read }),
    markAllAlertsRead: () => mutate((db) => db.alerts.forEach((a) => (a.read = true))),
    dismissAlert: (id) => mutate((db) => { db.alerts = db.alerts.filter((a) => a.id !== id) }),

    // ── Settings & data ──────────────────────────────────────────────────
    updateSettings: (patch, userId) => {
      mutate((db) => {
        Object.assign(db.settings, patch)
        pushLog(db, { userId, action: 'settings.updated', entity: 'settings', description: `Updated settings: ${Object.keys(patch).join(', ')}`, severity: 'warning' })
      })
      const s = get().db.settings
      configureCurrency(s.locale, s.currency)
    },
    setupStore: (input) => {
      let result!: User
      mutate((db) => {
        const now = nowISO()
        const owner: User = {
          id: uid('u'), name: input.owner.name.trim(), role: 'admin', email: input.owner.email.trim().toLowerCase(), pin: input.owner.pin,
          password: input.owner.password, color: '#2563eb', active: true,
          permissions: ['sell', 'refund', 'discount', 'price_override', 'void', 'cash_drawer', 'reports', 'catalog', 'inventory', 'customers', 'staff', 'settings'],
          createdAt: now, phone: input.owner.phone?.trim() || undefined,
        }
        db.users.push(owner)
        Object.assign(db.settings, {
          storeName: input.storeName.trim(), tagline: input.tagline?.trim() ?? db.settings.tagline, address: input.address?.trim() ?? '', phone: input.phone?.trim() ?? '', email: input.email?.trim() ?? '',
          currency: input.currency, currencySymbol: input.currencySymbol, locale: input.locale, taxName: input.taxName.trim() || 'Tax', taxRate: input.taxRate, taxInclusive: input.taxInclusive,
          numberPrefix: input.numberPrefix.trim().toUpperCase() || 'TXN',
          receiptHeader: `Thank you for shopping at ${input.storeName.trim()}!`,
        } satisfies Partial<Settings>)
        db.registers = makeRegisters(input.registers)
        db.demo = false
        db.seededAt = now
        pushLog(db, { userId: owner.id, userName: owner.name, action: 'system.setup', entity: 'system', description: `Store "${db.settings.storeName}" set up with ${db.registers.length} register${db.registers.length === 1 ? '' : 's'}`, severity: 'warning' })
        result = owner
      })
      const st = get().db.settings
      configureCurrency(st.locale, st.currency)
      return saved('users', result)
    },
    startFresh: () => {
      const db = buildBlank()
      configureCurrency(db.settings.locale, db.settings.currency)
      set({ db })
      persist(db)
    },
    resetDemo: () => {
      const db = buildSeed()
      configureCurrency(db.settings.locale, db.settings.currency)
      set({ db })
      persist(db)
    },
    importPlan: (plan, options, userId, fileName) => {
      let result: ImportResult = { created: 0, updated: 0, skipped: 0, invoices: 0, categories: 0, brands: 0, suppliers: 0 }
      mutate((db) => {
        result = applyPlan(db, plan, options, userId, () => nextDocNumber(db, 'INV'))
        const what = plan.kind === 'products' ? 'products' : plan.kind === 'customers' ? 'customers' : 'vendors'
        pushLog(db, { userId, action: 'data.imported', entity: 'settings', description: `Imported ${what}${fileName ? ` from ${fileName}` : ''}: ${result.created} new, ${result.updated} updated, ${result.skipped} skipped${result.invoices ? `, ${result.invoices} opening balances (${db.settings.currencySymbol}${plan.totals.owed.toFixed(2)})` : ''}`, severity: 'warning' })
      })
      return result
    },
    importDatabase: (db) => {
      if (!db || typeof db !== 'object' || !Array.isArray(db.products) || !db.settings) return false
      const next: Database = { ...db, version: DB_VERSION, invoices: Array.isArray(db.invoices) ? db.invoices : [], settings: { ...db.settings, invoiceTerms: db.settings.invoiceTerms ?? '', nextInvoiceNumber: db.settings.nextInvoiceNumber || 1, nextPaymentNumber: db.settings.nextPaymentNumber || 1 } }
      configureCurrency(next.settings.locale, next.settings.currency)
      set({ db: next })
      persist(next)
      return true
    },
    exportDatabase: () => JSON.stringify(get().db, null, 2),
  }
})

// ─── Cross-tab sync ──────────────────────────────────────────────────────────
if (channel) {
  channel.onmessage = (ev) => {
    if (ev.data?.type === 'db' && ev.data.from !== TAB_ID) useDB.getState().hydrate(ev.data.db as Database | undefined)
  }
}
window.addEventListener('storage', (e) => {
  if (e.key === STORAGE_KEY && !channel && !isCloud) useDB.getState().hydrate()
})

// ─── Cloud sync (inbound) ────────────────────────────────────────────────────
let cacheTimer: number | null = null
function saveCache(db: Database) {
  if (cacheTimer) window.clearTimeout(cacheTimer)
  cacheTimer = window.setTimeout(() => writeLocalCopy(db), 250)
}
function applyRemote(change: RemoteChange) {
  const { db } = useDB.getState()
  const col = change.col
  let arr: Item[]
  if (change.all) {
    arr = change.all
  } else {
    const removes = new Set(change.removes ?? [])
    const upserts = new Map((change.upserts ?? []).map((i) => [keyOf(col, i), i]))
    arr = (db[col] as unknown as Item[])
      .filter((i) => !removes.has(keyOf(col, i)))
      .map((i) => { const k = keyOf(col, i); const u = upserts.get(k); if (u) upserts.delete(k); return u ?? i })
    upserts.forEach((u) => arr.push(u))
    const sorter = SORTERS_FOR_APPLY[col]
    if (sorter && upserts.size) arr.sort(sorter)
  }
  const next = { ...db, [col]: arr, demo: false } as Database
  useDB.setState({ db: next })
  saveCache(next)
}
function applyRemoteSettings(settings: Settings | null) {
  if (!settings) return
  const { db } = useDB.getState()
  const next = { ...db, settings: { ...db.settings, ...settings } }
  configureCurrency(next.settings.locale, next.settings.currency)
  useDB.setState({ db: next })
  saveCache(next)
}
startCloud(applyRemote, applyRemoteSettings)

// ─── Selectors / hooks ───────────────────────────────────────────────────────
export const useSettings = () => useDB((s) => s.db.settings)
export const useProducts = () => useDB((s) => s.db.products)
export const useCustomers = () => useDB((s) => s.db.customers)
export const useUsers = () => useDB((s) => s.db.users)
export const useRegisters = () => useDB((s) => s.db.registers)
export const useTransactions = () => useDB((s) => s.db.transactions)
export const useCategories = () => useDB((s) => s.db.categories)
export const useBrands = () => useDB((s) => s.db.brands)
export const useActiveCart = (registerId: ID | undefined) => useDB((s) => (registerId ? s.db.carts.find((c) => c.registerId === registerId && !c.heldAt) : undefined))
export const useOpenShift = (registerId: ID | undefined) => useDB((s) => (registerId ? s.db.shifts.find((x) => x.registerId === registerId && x.status === 'open') : undefined))
