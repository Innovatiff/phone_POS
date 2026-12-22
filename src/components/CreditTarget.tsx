import React, { useMemo, useState } from 'react'
import { Wallet, UserPlus } from 'lucide-react'
import type { Customer } from '@/lib/types'
import { useDB } from '@/store/db'
import { Input, toast } from '@/components/ui'
import { money } from '@/lib/utils'

/**
 * Where a refund goes. The store never hands money back: the amount is added to a customer's
 * store credit. When the sale has no customer, the employee picks or creates one here.
 */
export function CreditTarget({ fixed, value, onChange, amount, userId }: { fixed?: Customer; value: string; onChange: (customerId: string) => void; amount: number; userId: string }) {
  const customers = useDB((s) => s.db.customers)
  const upsertCustomer = useDB((s) => s.upsertCustomer)
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const picked = fixed ?? customers.find((c) => c.id === value)
  const matches = useMemo(() => {
    const n = q.trim().toLowerCase()
    if (!n) return []
    return customers.filter((c) => c.name.toLowerCase().includes(n) || c.phone.replace(/\D/g, '').includes(n.replace(/\D/g, '') || '\u0000') || (c.farm ?? '').toLowerCase().includes(n)).slice(0, 5)
  }, [customers, q])
  const add = () => {
    if (!name.trim()) { toast.error('Customer name is required'); return }
    const c = upsertCustomer({ name: name.trim(), phone: phone.trim() }, userId)
    onChange(c.id)
    setAdding(false); setName(''); setPhone(''); setQ('')
  }

  return (
    <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
      <div className="flex items-start gap-2.5">
        <div className="w-8 h-8 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0"><Wallet size={16} /></div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-emerald-900">Refund goes to store credit</div>
          <div className="text-xs text-emerald-800/80">No money is given back. The customer spends the credit on a later purchase or an invoice.</div>
        </div>
      </div>
      {picked ? (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-lg bg-white border border-emerald-100 px-3 py-2 text-sm">
          <div className="min-w-0">
            <div className="font-semibold text-slate-900 truncate">{picked.name}</div>
            <div className="text-xs text-slate-500">Credit now {money(picked.storeCredit)}{amount > 0 ? <> → <b className="text-emerald-700">{money(picked.storeCredit + amount)}</b> after this refund</> : null}</div>
          </div>
          {!fixed && <button type="button" className="text-xs font-medium text-brand-600 shrink-0" onClick={() => onChange('')}>Change</button>}
        </div>
      ) : adding ? (
        <div className="mt-3 grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2">
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Customer name" />
          <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Phone" onKeyDown={(e) => { if (e.key === 'Enter') add() }} />
          <div className="flex gap-2"><button type="button" className="btn-primary" onClick={add}>Add</button><button type="button" className="btn-ghost" onClick={() => setAdding(false)}>Cancel</button></div>
        </div>
      ) : (
        <div className="mt-3">
          <div className="text-xs font-medium text-amber-700 mb-1.5">This sale has no customer. Choose who receives the credit.</div>
          <div className="flex gap-2">
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search customer by name, phone or farm" />
            <button type="button" className="btn-secondary shrink-0" onClick={() => { setAdding(true); setName(q) }}><UserPlus size={14} /> New</button>
          </div>
          {matches.length > 0 && (
            <ul className="mt-2 rounded-lg border border-slate-200 bg-white divide-y divide-slate-100 overflow-hidden">
              {matches.map((c) => (
                <li key={c.id}><button type="button" className="w-full text-left px-3 py-2 text-sm hover:bg-slate-50 flex justify-between gap-3" onClick={() => { onChange(c.id); setQ('') }}><span className="font-medium text-slate-800 truncate">{c.name}</span><span className="text-xs text-slate-500 shrink-0">{c.phone || c.farm || ''}</span></button></li>
              ))}
            </ul>
          )}
          {q.trim() && !matches.length && <div className="mt-2 text-xs text-slate-500">No customer found. Use “New” to add them.</div>}
        </div>
      )}
    </div>
  )
}
