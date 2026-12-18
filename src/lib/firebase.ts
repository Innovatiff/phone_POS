// Firebase bootstrap. Cloud mode is enabled only when the VITE_FIREBASE_* variables are present at
// build time (Netlify → Site configuration → Environment variables). Without them the app runs in
// local demo mode with data in the browser only, exactly as the public demo does.
import { initializeApp, type FirebaseApp } from 'firebase/app'
import { getAuth, type Auth } from 'firebase/auth'
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, type Firestore } from 'firebase/firestore'

const env = import.meta.env as Record<string, string | undefined>

export const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY ?? '',
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN ?? '',
  projectId: env.VITE_FIREBASE_PROJECT_ID ?? '',
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET ?? '',
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID ?? '',
  appId: env.VITE_FIREBASE_APP_ID ?? '',
}

/** One Firebase project can host several stores; this id namespaces every document. */
export const STORE_ID = env.VITE_STORE_ID?.trim() || 'main'

export const isCloud = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.appId)

let app: FirebaseApp | null = null
let auth: Auth | null = null
let db: Firestore | null = null

export function firebaseApp(): FirebaseApp {
  if (!app) app = initializeApp(firebaseConfig)
  return app
}
export function firebaseAuth(): Auth {
  if (!auth) auth = getAuth(firebaseApp())
  return auth
}
export function firestore(): Firestore {
  if (!db) {
    db = initializeFirestore(firebaseApp(), {
      ignoreUndefinedProperties: true,
      // Offline cache shared between the tabs of one browser: sales keep working through an
      // internet hiccup and are uploaded as soon as the connection is back.
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    })
  }
  return db
}
