import React, { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Smartphone, Store, UserRound, Receipt, ArrowRight, ArrowLeft, Check, Cloud, HardDrive } from 'lucide-react'
import { useDB } from '@/store/db'
import { useSession } from '@/store/session'
import { useCloud } from '@/store/cloud'
import { CURRENCIES } from '@/lib/currencies'
import { Field, Input, Select, Toggle, toast } from '@/components/ui'
import { cx } from '@/lib/utils'

type Step = 0 | 1 | 2

/** First-run wizard shown while the database has no users. */
export default function Setup() {
  const setupStore = useDB((s) => s.setupStore)
  const loginAdmin = useSession((s) => s.loginAdmin)
  const cloud = useCloud()
  const navigate = useNavigate()
  const [step, setStep] = useState<Step>(0)
  const [f, setF] = useState({
    storeName: '', tagline: 'Phones · Accessories · Repairs', address: '', phone: '', email: '',
    currency: 'USD', taxName: 'Sales Tax', taxRate: '0', taxInclusive: false, numberPrefix: 'TXN', registers: '2',
    ownerName: '', ownerEmail: '', password: '', password2: '', pin: '',
  })
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }))
  const [error, setError] = useState<string | null>(null)

  const validate = (s: Step): string | null => {
    if (s === 0) {
      if (!f.storeName.trim()) return 'Enter the store name'
      return null
    }
    if (s === 1) {
      const rate = Number(f.taxRate)
      if (Number.isNaN(rate) || rate < 0 || rate > 100) return 'Tax rate must be between 0 and 100'
      if (!f.numberPrefix.trim()) return 'Enter a receipt number prefix (for example TXN)'
      const regs = Number(f.registers)
      if (!Number.isInteger(regs) || regs < 1 || regs > 6) return 'Choose between 1 and 6 registers'
      return null
    }
    if (!f.ownerName.trim()) return 'Enter your name'
    if (!/^\S+@\S+\.\S+$/.test(f.ownerEmail.trim())) return 'Enter a valid email address'
    if (f.password.length < 8) return 'Password must be at least 8 characters'
    if (f.password !== f.password2) return 'Passwords do not match'
    if (!/^\d{4}$/.test(f.pin)) return 'The PIN must be exactly 4 digits'
    if (/^(\d)\1+$/.test(f.pin) || ['1234', '4321', '0000'].includes(f.pin)) return 'Choose a less obvious PIN'
    return null
  }
  const next = () => { const e = validate(step); if (e) { setError(e); return } setError(null); setStep((s) => (s + 1) as Step) }
  const back = () => { setError(null); setStep((s) => (s - 1) as Step) }
  const finish = () => {
    const e = validate(2)
    if (e) { setError(e); return }
    const cur = CURRENCIES.find((c) => c[0] === f.currency) ?? CURRENCIES[0]!
    setupStore({
      storeName: f.storeName, tagline: f.tagline, address: f.address, phone: f.phone, email: f.email,
      currency: cur[0], currencySymbol: cur[1], locale: cur[2], taxName: f.taxName, taxRate: Number(f.taxRate), taxInclusive: f.taxInclusive,
      numberPrefix: f.numberPrefix, registers: Number(f.registers),
      owner: { name: f.ownerName, email: f.ownerEmail, password: f.password, pin: f.pin },
    })
    const r = loginAdmin(f.ownerEmail, f.password)
    toast.success(`${f.storeName.trim()} is ready`)
    navigate(r.ok ? '/admin' : '/admin/login', { replace: true })
  }

  const steps = [
    { icon: <Store size={16} />, label: 'Store' },
    { icon: <Receipt size={16} />, label: 'Sales & registers' },
    { icon: <UserRound size={16} />, label: 'Owner account' },
  ]

  return (
    <div className="min-h-full bg-navy-900 text-white flex flex-col">
      <header className="flex items-center justify-between px-6 md:px-10 py-6">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-brand-600 flex items-center justify-center shadow-lg shadow-brand-600/30"><Smartphone size={22} /></div>
          <div>
            <div className="text-lg font-bold leading-tight">POS setup</div>
            <div className="text-xs text-slate-400">A fresh start for your store</div>
          </div>
        </div>
        <div className="hidden sm:inline-flex items-center gap-1.5 text-xs text-slate-400 rounded-full border border-white/10 px-3 py-1">
          {cloud.enabled ? <><Cloud size={13} className="text-emerald-400" /> Cloud database connected</> : <><HardDrive size={13} className="text-amber-400" /> Data stays in this browser</>}
        </div>
      </header>
      <main className="flex-1 flex items-start md:items-center justify-center px-4 pb-12">
        <div className="w-full max-w-2xl rounded-3xl bg-white text-slate-900 shadow-pop p-6 md:p-8 fade-up">
          <ol className="flex items-center gap-2 text-xs font-medium">
            {steps.map((s, i) => (
              <li key={s.label} className="flex items-center gap-2">
                <span className={cx('inline-flex items-center gap-1.5 rounded-full px-3 py-1.5', i === step ? 'bg-brand-600 text-white' : i < step ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500')}>
                  {i < step ? <Check size={14} /> : s.icon} {s.label}
                </span>
                {i < steps.length - 1 && <span className="w-6 h-px bg-slate-200" />}
              </li>
            ))}
          </ol>

          {step === 0 && (
            <div className="mt-6">
              <h1 className="text-2xl font-bold">Tell us about the store</h1>
              <p className="text-sm text-slate-500 mt-1">This appears on receipts, invoices and the admin console. You can change everything later in Settings.</p>
              <div className="grid sm:grid-cols-2 gap-4 mt-6">
                <Field label="Store name" required className="sm:col-span-2"><Input value={f.storeName} onChange={(e) => set('storeName', e.target.value)} placeholder="The Phone Man" autoFocus /></Field>
                <Field label="Tagline" className="sm:col-span-2"><Input value={f.tagline} onChange={(e) => set('tagline', e.target.value)} /></Field>
                <Field label="Phone"><Input value={f.phone} onChange={(e) => set('phone', e.target.value)} placeholder="+1 555 000 0000" /></Field>
                <Field label="Store email"><Input value={f.email} onChange={(e) => set('email', e.target.value)} placeholder="hello@yourstore.com" type="email" /></Field>
                <Field label="Address" className="sm:col-span-2"><Input value={f.address} onChange={(e) => set('address', e.target.value)} placeholder="Street, city" /></Field>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="mt-6">
              <h1 className="text-2xl font-bold">Sales, tax and registers</h1>
              <p className="text-sm text-slate-500 mt-1">Set the currency and the tax applied to taxable products. Each register is a computer at the counter; you assign them from the cashier portal.</p>
              <div className="grid sm:grid-cols-2 gap-4 mt-6">
                <Field label="Currency"><Select value={f.currency} onChange={(e) => set('currency', e.target.value)}>{CURRENCIES.map((c) => <option key={c[0]} value={c[0]}>{c[0]} ({c[1]})</option>)}</Select></Field>
                <Field label="Receipt number prefix" hint="Sales receipts are numbered like TXN-000001. Customer invoices use INV-0001."><Input value={f.numberPrefix} onChange={(e) => set('numberPrefix', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))} /></Field>
                <Field label="Tax name"><Input value={f.taxName} onChange={(e) => set('taxName', e.target.value)} placeholder="Sales Tax, VAT, GST…" /></Field>
                <Field label="Tax rate (%)"><Input value={f.taxRate} onChange={(e) => set('taxRate', e.target.value)} type="number" step="0.01" min={0} max={100} /></Field>
                <div className="sm:col-span-2 rounded-xl border border-slate-200 p-3">
                  <Toggle checked={f.taxInclusive} onChange={(v) => set('taxInclusive', v)} label={<span className="text-sm"><b>Prices include tax</b> <span className="text-slate-500">— turn on if your shelf prices already contain the tax</span></span>} />
                </div>
                <Field label="Number of registers" hint="Cashiers pick a register when they sign in. You can add more later.">
                  <Select value={f.registers} onChange={(e) => set('registers', e.target.value)}>{[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}</Select>
                </Field>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="mt-6">
              <h1 className="text-2xl font-bold">Create the owner account</h1>
              <p className="text-sm text-slate-500 mt-1">This is the main administrator. The email and password open the admin console; the 4-digit PIN opens a shift on a register and approves refunds and voids. Add cashiers later under Staff.</p>
              <div className="grid sm:grid-cols-2 gap-4 mt-6">
                <Field label="Your name" required><Input value={f.ownerName} onChange={(e) => set('ownerName', e.target.value)} placeholder="Olu" autoFocus /></Field>
                <Field label="Login email" required><Input value={f.ownerEmail} onChange={(e) => set('ownerEmail', e.target.value)} type="email" placeholder="owner@yourstore.com" /></Field>
                <Field label="Password" required hint="At least 8 characters"><Input value={f.password} onChange={(e) => set('password', e.target.value)} type="password" autoComplete="new-password" /></Field>
                <Field label="Repeat password" required><Input value={f.password2} onChange={(e) => set('password2', e.target.value)} type="password" autoComplete="new-password" /></Field>
                <Field label="Cashier PIN" required hint="4 digits, used on the register"><Input value={f.pin} onChange={(e) => set('pin', e.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric" className="font-mono tracking-widest" /></Field>
              </div>
            </div>
          )}

          {error && <div className="mt-4 text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">{error}</div>}

          <div className="mt-6 flex items-center justify-between">
            <button className="btn-secondary" onClick={back} disabled={step === 0}><ArrowLeft size={14} /> Back</button>
            {step < 2
              ? <button className="btn-primary" onClick={next}>Continue <ArrowRight size={14} /></button>
              : <button className="btn-primary" onClick={finish}><Check size={14} /> Finish setup</button>}
          </div>
        </div>
      </main>
    </div>
  )
}
