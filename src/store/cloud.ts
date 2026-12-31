// Firestore synchronisation. Every record of the local Database is mirrored as one Firestore
// document under stores/{STORE_ID}/{collection}/{id}; settings live in stores/{STORE_ID}/meta/settings.
//
// Outbound: after each local change the store calls `pushDatabase(next)`. We diff `next` against
// the last state we know the cloud has (reference equality first, then a stable deep compare) and
// write only the documents that changed, in batches. Writes are queued by the SDK while offline.
//
// Inbound: one listener per collection applies remote additions, changes and deletions to the local
// store through `applyRemote`, which the store registers at start-up.
import { create } from 'zustand'
import { onAuthStateChanged, signInWithEmailAndPassword, signOut, type User as FirebaseUser } from 'firebase/auth'
import { collection, doc, onSnapshot, writeBatch, type DocumentData, type Unsubscribe } from 'firebase/firestore'
import { firebaseAuth, firestore, isCloud, STORE_ID } from '@/lib/firebase'
import type { Database, Settings } from '@/lib/types'

export type CollectionKey = Exclude<keyof Database, 'version' | 'seededAt' | 'demo' | 'settings'>
export const COLLECTIONS: CollectionKey[] = [
  'users', 'categories', 'brands', 'suppliers', 'products', 'customers', 'registers', 'shifts', 'transactions',
  'stockMovements', 'activity', 'promotions', 'purchaseOrders', 'repairs', 'alerts', 'carts', 'invoices',
]
export type Item = Record<string, unknown>

export const keyOf = (_col: CollectionKey, item: Item): string => String(item.id)

/** Deterministic JSON (sorted keys, undefined dropped) so a Firestore round-trip compares equal. */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null'
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : stableStringify(x))).join(',')}]`
  const o = v as Record<string, unknown>
  const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(',')}}`
}
const same = (a: unknown, b: unknown) => a === b || stableStringify(a) === stableStringify(b)

const timeField = (item: Item): string => String(item.createdAt ?? item.openedAt ?? item.startsAt ?? item.updatedAt ?? '')
const SORTERS: Partial<Record<CollectionKey, (a: Item, b: Item) => number>> = {
  transactions: (a, b) => timeField(a).localeCompare(timeField(b)),
  activity: (a, b) => timeField(a).localeCompare(timeField(b)),
  stockMovements: (a, b) => timeField(a).localeCompare(timeField(b)),
  shifts: (a, b) => timeField(a).localeCompare(timeField(b)),
  purchaseOrders: (a, b) => timeField(a).localeCompare(timeField(b)),
  repairs: (a, b) => timeField(a).localeCompare(timeField(b)),
  customers: (a, b) => timeField(a).localeCompare(timeField(b)),
  products: (a, b) => timeField(a).localeCompare(timeField(b)),
  suppliers: (a, b) => timeField(a).localeCompare(timeField(b)),
  carts: (a, b) => timeField(a).localeCompare(timeField(b)),
  alerts: (a, b) => timeField(b).localeCompare(timeField(a)),
  categories: (a, b) => Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0),
  brands: (a, b) => String(a.name).localeCompare(String(b.name)),
  registers: (a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true }),
  invoices: (a, b) => timeField(a).localeCompare(timeField(b)),
}

// ─── Public state ────────────────────────────────────────────────────────────
export interface CloudState {
  enabled: boolean
  /** Firebase Auth has reported whether a device account is signed in. */
  authReady: boolean
  user: FirebaseUser | null
  /** Every collection has delivered its first snapshot; the local store mirrors the cloud. */
  ready: boolean
  online: boolean
  pendingWrites: number
  lastSyncAt?: string
  error?: string
  signIn: (email: string, password: string) => Promise<{ ok: boolean; message?: string }>
  signOutDevice: () => Promise<void>
}

export const useCloud = create<CloudState>(() => ({
  enabled: isCloud,
  authReady: !isCloud,
  user: null,
  ready: !isCloud,
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  pendingWrites: 0,
  signIn: async (email, password) => {
    try {
      await signInWithEmailAndPassword(firebaseAuth(), email.trim(), password)
      return { ok: true }
    } catch (e) {
      const code = (e as { code?: string }).code ?? ''
      const message =
        code.includes('invalid-credential') || code.includes('wrong-password') || code.includes('user-not-found') ? 'Email or password is incorrect'
        : code.includes('too-many-requests') ? 'Too many attempts. Wait a minute and try again.'
        : code.includes('network') ? 'No internet connection'
        : code.includes('operation-not-allowed') ? 'Email/password sign-in is not enabled in Firebase Authentication'
        : code.includes('configuration-not-found') ? 'Firebase Authentication has not been set up for this project yet (Firebase console → Authentication → Get started → Email/Password)'
        : `Sign-in failed (${code || 'unknown error'})`
      return { ok: false, message }
    }
  },
  signOutDevice: async () => {
    await signOut(firebaseAuth())
  },
}))

// ─── Outbound ────────────────────────────────────────────────────────────────
// Last state known to be in the cloud, per collection (key → item) plus settings.
const known: Record<CollectionKey, Map<string, Item>> = Object.fromEntries(COLLECTIONS.map((c) => [c, new Map()])) as Record<CollectionKey, Map<string, Item>>
let knownSettings: Settings | null = null
let knownArrays: Partial<Record<CollectionKey, unknown[]>> = {}

const path = (col: string) => `stores/${STORE_ID}/${col}`
const BATCH_LIMIT = 400

type Op = { kind: 'set'; col: string; id: string; data: Item } | { kind: 'delete'; col: string; id: string }

function commitOps(ops: Op[]) {
  if (!ops.length) return
  const fs = firestore()
  for (let i = 0; i < ops.length; i += BATCH_LIMIT) {
    const batch = writeBatch(fs)
    for (const op of ops.slice(i, i + BATCH_LIMIT)) {
      const ref = doc(fs, path(op.col), op.id)
      if (op.kind === 'set') batch.set(ref, op.data)
      else batch.delete(ref)
    }
    useCloud.setState((s) => ({ pendingWrites: s.pendingWrites + 1 }))
    batch.commit()
      .then(() => useCloud.setState((s) => ({ pendingWrites: Math.max(0, s.pendingWrites - 1), lastSyncAt: new Date().toISOString(), error: undefined })))
      .catch((e: { code?: string; message?: string }) => {
        console.error('cloud write failed', e)
        useCloud.setState((s) => ({ pendingWrites: Math.max(0, s.pendingWrites - 1), error: e.code === 'permission-denied' ? 'Cloud write refused: check the Firestore security rules and that this device is signed in.' : `Cloud write failed: ${e.message ?? e.code ?? 'unknown error'}` }))
      })
  }
}

/** Mirror `next` to Firestore: writes only what differs from the last known cloud state. */
export function pushDatabase(next: Database) {
  if (!isCloud || !useCloud.getState().user) return
  const ops: Op[] = []
  for (const col of COLLECTIONS) {
    const arr = next[col] as unknown as Item[]
    if (knownArrays[col] === arr) continue
    const map = known[col]
    const seen = new Set<string>()
    for (const item of arr) {
      const k = keyOf(col, item)
      seen.add(k)
      const prev = map.get(k)
      if (prev === item) continue
      if (prev && same(prev, item)) { map.set(k, item); continue }
      map.set(k, item)
      ops.push({ kind: 'set', col, id: k, data: item })
    }
    for (const k of Array.from(map.keys())) {
      if (!seen.has(k)) { map.delete(k); ops.push({ kind: 'delete', col, id: k }) }
    }
    knownArrays[col] = arr
  }
  if (knownSettings !== next.settings && !same(knownSettings, next.settings)) {
    ops.push({ kind: 'set', col: 'meta', id: 'settings', data: next.settings as unknown as Item })
  }
  knownSettings = next.settings
  commitOps(ops)
}

// ─── Inbound ─────────────────────────────────────────────────────────────────
export interface RemoteChange {
  col: CollectionKey
  /** Full replacement of the collection (first snapshot). */
  all?: Item[]
  upserts?: Item[]
  removes?: string[]
}
type ApplyFn = (change: RemoteChange) => void
type ApplySettingsFn = (settings: Settings | null) => void

let unsubs: Unsubscribe[] = []
let firstSeen = new Set<string>()

function stopListeners() {
  unsubs.forEach((u) => u())
  unsubs = []
  firstSeen = new Set()
  COLLECTIONS.forEach((c) => known[c].clear())
  knownArrays = {}
  knownSettings = null
}

function markFirst(name: string) {
  firstSeen.add(name)
  if (firstSeen.size === COLLECTIONS.length + 1) useCloud.setState({ ready: true })
}

function startListeners(apply: ApplyFn, applySettings: ApplySettingsFn) {
  const fs = firestore()
  for (const col of COLLECTIONS) {
    const un = onSnapshot(
      collection(fs, path(col)),
      // The users list waits for the server when the saved copy is empty (see below). The server
      // confirming "still empty" changes nothing but the snapshot's metadata, and Firestore only
      // reports that when asked to: without it a new, empty store never finished loading.
      { includeMetadataChanges: col === 'users' },
      (snap) => {
        const sorter = SORTERS[col]
        if (!firstSeen.has(col)) {
          // An empty users list decides whether the setup wizard runs, so never trust an empty cache
          // for it while offline: wait for the server's answer.
          if (col === 'users' && snap.empty && snap.metadata.fromCache) return
          const items = snap.docs.map((d) => d.data() as Item)
          if (sorter) items.sort(sorter)
          known[col] = new Map(items.map((i) => [keyOf(col, i), i]))
          knownArrays[col] = undefined
          apply({ col, all: items })
          markFirst(col)
          return
        }
        const upserts: Item[] = []
        const removes: string[] = []
        for (const ch of snap.docChanges()) {
          const k = ch.doc.id
          if (ch.type === 'removed') { known[col].delete(k); removes.push(k); continue }
          const data = ch.doc.data() as Item
          const prev = known[col].get(k)
          known[col].set(k, data)
          if (prev && same(prev, data)) continue // echo of our own write
          upserts.push(data)
        }
        if (upserts.length || removes.length) { knownArrays[col] = undefined; apply({ col, upserts, removes }) }
      },
      (err) => {
        console.error('cloud listener failed', col, err)
        useCloud.setState({ error: err.code === 'permission-denied' ? 'Cloud read refused: check the Firestore security rules and that this device is signed in.' : `Cloud connection error: ${err.message}` })
      },
    )
    unsubs.push(un)
  }
  // Same for the settings document: "does not exist" from the saved copy must be confirmed by the server.
  unsubs.push(onSnapshot(doc(fs, path('meta'), 'settings'), { includeMetadataChanges: true }, (snap) => {
    const data = snap.exists() ? (snap.data() as DocumentData as Settings) : null
    const first = !firstSeen.has('settings')
    if (first && !data && snap.metadata.fromCache) return
    if (data && knownSettings && same(knownSettings, data)) { knownSettings = data; if (first) markFirst('settings'); return }
    knownSettings = data
    applySettings(data)
    if (first) markFirst('settings')
  }, (err) => useCloud.setState({ error: `Cloud connection error: ${err.message}` })))
}

/** Call once at start-up (no-op in local mode). */
export function startCloud(apply: ApplyFn, applySettings: ApplySettingsFn) {
  if (!isCloud) return
  window.addEventListener('online', () => useCloud.setState({ online: true }))
  window.addEventListener('offline', () => useCloud.setState({ online: false }))
  onAuthStateChanged(firebaseAuth(), (user) => {
    stopListeners()
    useCloud.setState({ user, authReady: true, ready: false, error: undefined })
    if (user) startListeners(apply, applySettings)
  })
}

export const SORTERS_FOR_APPLY = SORTERS
