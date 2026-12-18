import React, { useEffect, useState } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { Smartphone, Lock, Mail, ArrowRight, Cloud, WifiOff, LogOut } from 'lucide-react'
import { useCloud } from '@/store/cloud'
import { useDB } from '@/store/db'
import { Spinner } from '@/components/ui'

/**
 * Wraps the whole app. In cloud mode it makes sure the device is signed in to the store's Firebase
 * account and that the local store mirrors Firestore before any screen renders. In both modes it
 * sends a database without users to the setup wizard.
 */
export function CloudGate({ children }: { children: React.ReactNode }) {
  const cloud = useCloud()
  const userCount = useDB((s) => s.db.users.length)
  const location = useLocation()

  if (cloud.enabled) {
    if (!cloud.authReady) return <FullScreen><Spinner /><div className="text-sm text-slate-400 mt-4">Starting…</div></FullScreen>
    if (!cloud.user) return <ConnectDevice />
    if (!cloud.ready) return <Connecting />
  }
  if (userCount === 0 && location.pathname !== '/setup') return <Navigate to="/setup" replace />
  if (userCount > 0 && location.pathname === '/setup') return <Navigate to="/" replace />
  return <>{children}</>
}

function FullScreen({ children }: { children: React.ReactNode }) {
  return <div className="min-h-full bg-navy-900 text-white flex flex-col items-center justify-center p-6 text-center">{children}</div>
}

function Connecting() {
  const { error, online, signOutDevice } = useCloud()
  const [slow, setSlow] = useState(false)
  useEffect(() => { const t = window.setTimeout(() => setSlow(true), 8000); return () => window.clearTimeout(t) }, [])
  return (
    <FullScreen>
      {error ? <WifiOff size={28} className="text-red-400" /> : <Spinner />}
      <div className="text-lg font-semibold mt-4">{error ? 'Cannot reach the store database' : 'Loading your store…'}</div>
      <div className="text-sm text-slate-400 mt-1 max-w-md">
        {error ? error : slow ? (online ? 'This is taking longer than usual. The first load on a new device downloads the whole catalog and history.' : 'This device is offline. Connect it to the internet to load the store for the first time.') : 'Syncing products, sales and settings from the cloud.'}
      </div>
      {(error || slow) && <button className="btn-secondary mt-6" onClick={() => void signOutDevice()}><LogOut size={14} /> Disconnect this device</button>}
    </FullScreen>
  )
}

function ConnectDevice() {
  const signIn = useCloud((s) => s.signIn)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true); setError(null)
    const r = await signIn(email, password)
    setBusy(false)
    if (!r.ok) setError(r.message ?? 'Sign-in failed')
  }
  return (
    <div className="min-h-full bg-navy-900 text-white flex flex-col">
      <header className="flex items-center gap-3 px-6 md:px-10 py-6">
        <div className="w-11 h-11 rounded-xl bg-brand-600 flex items-center justify-center shadow-lg shadow-brand-600/30"><Smartphone size={22} /></div>
        <div>
          <div className="text-lg font-bold leading-tight">POS</div>
          <div className="text-xs text-slate-400">Device connection</div>
        </div>
      </header>
      <main className="flex-1 flex items-center justify-center px-4 pb-12">
        <form onSubmit={submit} className="w-full max-w-md rounded-3xl bg-white text-slate-900 shadow-pop p-8 fade-up">
          <div className="w-12 h-12 rounded-2xl bg-brand-600/10 text-brand-600 flex items-center justify-center"><Cloud size={22} /></div>
          <h1 className="text-2xl font-bold mt-4">Connect this device</h1>
          <p className="text-sm text-slate-500 mt-1">Sign in with the <b>store account</b> to link this computer, tablet or display to your store's database. You only do this once per device; staff then sign in with their own PIN or password.</p>
          <label className="block mt-6">
            <span className="label">Store account email</span>
            <div className="relative"><Mail size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input className="input pl-9" value={email} onChange={(e) => setEmail(e.target.value)} type="email" autoFocus autoComplete="username" /></div>
          </label>
          <label className="block mt-4">
            <span className="label">Password</span>
            <div className="relative"><Lock size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input className="input pl-9" value={password} onChange={(e) => setPassword(e.target.value)} type="password" autoComplete="current-password" /></div>
          </label>
          {error && <div className="mt-3 text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">{error}</div>}
          <button className="btn-primary w-full mt-6 !py-2.5" disabled={busy || !email || !password}>{busy ? 'Connecting…' : 'Connect'} <ArrowRight size={16} /></button>
          <p className="text-[11px] text-slate-400 mt-4">The store account is created by your POS provider in Firebase Authentication. It is not a cashier login.</p>
        </form>
      </main>
    </div>
  )
}
