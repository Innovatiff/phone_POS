import type { Category, Database, Register, Settings } from '@/lib/types'
import { DEFAULT_SETTINGS, DB_VERSION } from './seed'

/** Neutral settings for a brand-new store. The setup wizard fills in the store's own details. */
export const BLANK_SETTINGS: Settings = {
  ...DEFAULT_SETTINGS,
  storeName: 'My Store',
  tagline: 'Phones · Accessories · Repairs',
  address: '',
  phone: '',
  email: '',
  website: '',
  receiptHeader: 'Thank you for your purchase!',
  receiptFooter: 'Keep this receipt for returns and warranty.',
  displayIdleMessages: ['Welcome 👋', 'Ask our team about phone protection and repairs'],
  displayShowPromotions: true,
  openingFloatDefault: 100,
  numberPrefix: 'INV',
  nextTransactionNumber: 1,
  nextPONumber: 1,
  nextRepairNumber: 1,
}

export const BLANK_CATEGORIES: Category[] = [
  { id: 'cat_phones', name: 'Smartphones', color: '#2563eb', icon: '📱', sortOrder: 1 },
  { id: 'cat_tablets', name: 'Tablets', color: '#7c3aed', icon: '📟', sortOrder: 2 },
  { id: 'cat_audio', name: 'Audio', color: '#059669', icon: '🎧', sortOrder: 3 },
  { id: 'cat_cases', name: 'Cases & Protection', color: '#ea580c', icon: '🛡️', sortOrder: 4 },
  { id: 'cat_charge', name: 'Chargers & Cables', color: '#ca8a04', icon: '🔌', sortOrder: 5 },
  { id: 'cat_acc', name: 'Accessories', color: '#0891b2', icon: '🎒', sortOrder: 6 },
  { id: 'cat_service', name: 'Services & Repairs', color: '#64748b', icon: '🔧', sortOrder: 7 },
  { id: 'cat_sim', name: 'SIM & Plans', color: '#4f46e5', icon: '📶', sortOrder: 8 },
]

export const REGISTER_COLORS = ['#2563eb', '#7c3aed', '#059669', '#ea580c', '#db2777', '#0891b2']

export function makeRegisters(count: number): Register[] {
  return Array.from({ length: Math.max(1, Math.min(6, count)) }, (_, i) => ({
    id: `reg_${i + 1}`,
    name: `Register ${i + 1}`,
    location: i === 0 ? 'Front counter' : '',
    active: true,
    color: REGISTER_COLORS[i % REGISTER_COLORS.length]!,
  }))
}

/** An empty database: no users, no products, no history. The app shows the setup wizard until an admin exists. */
export function buildBlank(): Database {
  const now = new Date().toISOString()
  const registers = makeRegisters(2)
  return {
    version: DB_VERSION,
    seededAt: now,
    demo: false,
    users: [],
    categories: BLANK_CATEGORIES.map((c) => ({ ...c })),
    brands: [{ id: 'b_generic', name: 'Generic' }],
    suppliers: [],
    products: [],
    customers: [],
    registers,
    shifts: [],
    transactions: [],
    stockMovements: [],
    activity: [],
    promotions: [],
    purchaseOrders: [],
    repairs: [],
    alerts: [],
    settings: { ...BLANK_SETTINGS, displayIdleMessages: [...BLANK_SETTINGS.displayIdleMessages] },
    carts: [],
    displays: registers.map((r) => ({ registerId: r.id, phase: 'idle' as const, updatedAt: now })),
  }
}
