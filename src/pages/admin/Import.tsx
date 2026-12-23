// Bring a store's data over from Lightspeed (or any spreadsheet): drop the export files, check how the
// columns were matched, review the numbers, import. Also shows what is still missing before opening day.
import React, { useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { UploadCloud, FileSpreadsheet, Trash2, CheckCircle2, AlertTriangle, Circle, ChevronDown, ChevronRight, Package, Users, Truck, ClipboardPaste, Download, ArrowRight } from 'lucide-react'
import { useDB, useLocalCopy } from '@/store/db'
import { useCloud } from '@/store/cloud'
import { isCloud } from '@/lib/firebase'
import { useSaveState } from '@/components/SaveStatus'
import { useAdminUser } from '@/store/session'
import { Badge, Card, Input, PageHeader, Segmented, Select, Textarea, Toggle, confirm, toast } from '@/components/ui'
import { cx, downloadFile, money, toCSV, uid } from '@/lib/utils'
import {
  FIELDS, KIND_LABELS, autoMap, balancesLookNegative, buildPlan, citiesLookLikeFarms, defaultOptions, detectKind, inventoryColumns, joinTables, parseTable, readFile, rowOrigin, variantColumns,
  type ImportKind, type ImportOptions, type ImportPlan, type ImportResult, type Mapping, type Table,
} from '@/lib/lightspeed'

interface Job { id: string; name: string; table: Table; kind: ImportKind; mapping: Mapping; options: ImportOptions; result?: ImportResult }

const KIND_ICON: Record<ImportKind, React.ReactNode> = { products: <Package size={14} />, customers: <Users size={14} />, suppliers: <Truck size={14} /> }
/** Firebase's free plan allows 20,000 document writes a day. */
const DAILY_WRITE_LIMIT = 20000

function makeJob(name: string, table: Table): Job {
  const kind = detectKind(table.headers)
  const mapping = autoMap(table.headers, kind)
  const options = defaultOptions()
  if (kind === 'customers') { options.owedIsNegative = balancesLookNegative(table, mapping); options.cityIsFarm = citiesLookLikeFarms(table, mapping) }
  return { id: uid('job'), name, table, kind, mapping, options }
}

/** Lightspeed exports long lists as several files of 1,000 rows: files with the same columns are reviewed as one. */
function addTable(jobs: Job[], name: string, table: Table): Job[] {
  const sig = table.headers.join('\u0001')
  const same = jobs.find((j) => !j.result && j.table.headers.join('\u0001') === sig)
  if (!same) return [...jobs, makeJob(name, table)]
  const joined = joinTables(same.table, same.name, table, name)
  const options = { ...same.options }
  if (same.kind === 'customers') { options.owedIsNegative = balancesLookNegative(joined, same.mapping); options.cityIsFarm = citiesLookLikeFarms(joined, same.mapping) }
  return jobs.map((j) => (j === same ? { ...j, name: `${joined.parts!.length} files`, table: joined, options } : j))
}

export default function ImportPage() {
  const [jobs, setJobs] = useState<Job[]>([])
  const [dragging, setDragging] = useState(false)
  const [pasting, setPasting] = useState(false)
  const [pasted, setPasted] = useState('')
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const addFiles = async (files: File[]) => {
    setBusy(true)
    const added: { name: string; table: Table }[] = []
    for (const f of files) {
      try {
        const table = await readFile(f)
        if (!table.headers.length || !table.rows.length) { toast.error(`${f.name} has no rows to import`); continue }
        added.push({ name: f.name, table })
      } catch (e) {
        toast.error(`${f.name}: ${e instanceof Error ? e.message : 'could not be read'}`)
      }
    }
    setBusy(false)
    if (added.length) setJobs((j) => added.reduce((list, a) => addTable(list, a.name, a.table), j))
  }
  const addPasted = () => {
    const table = parseTable(pasted)
    if (!table.headers.length || !table.rows.length) { toast.error('Paste the header line and at least one row'); return }
    setJobs((j) => [...j, makeJob('Pasted rows', table)])
    setPasted(''); setPasting(false)
  }
  const patch = (id: string, p: Partial<Job>) => setJobs((list) => list.map((j) => (j.id === id ? { ...j, ...p } : j)))

  return (
    <div>
      <PageHeader title="Import from Lightspeed" subtitle="Bring products, stock, customers, balances owed and vendors into this system. Nothing is saved until you press Import." />
      <WhereItSaves />

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5 items-start">
        <div className="xl:col-span-2 space-y-5 min-w-0">
          <div
            onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); void addFiles(Array.from(e.dataTransfer.files)) }}
            className={cx('card border-2 border-dashed p-8 text-center transition-colors', dragging ? 'border-brand-500 bg-brand-50' : 'border-slate-200')}>
            <div className="mx-auto w-12 h-12 rounded-2xl bg-brand-50 text-brand-600 flex items-center justify-center"><UploadCloud size={24} /></div>
            <div className="mt-3 font-semibold text-slate-900">Drop your Lightspeed export files here</div>
            <div className="text-sm text-slate-500 mt-1">Items, customers and vendors. CSV or Excel (.xlsx). Several files at once is fine.</div>
            <div className="mt-4 flex items-center justify-center gap-2 flex-wrap">
              <input ref={fileRef} type="file" multiple accept=".csv,.tsv,.txt,.xlsx,text/csv" className="hidden" onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ''; if (f.length) void addFiles(f) }} />
              <button className="btn-primary" disabled={busy} onClick={() => fileRef.current?.click()}><FileSpreadsheet size={15} /> {busy ? 'Reading…' : 'Choose files'}</button>
              <button className="btn-secondary" onClick={() => setPasting((v) => !v)}><ClipboardPaste size={15} /> Paste rows instead</button>
            </div>
            {pasting && (
              <div className="mt-4 text-left">
                <Textarea value={pasted} onChange={(e) => setPasted(e.target.value)} className="min-h-[140px] font-mono text-xs" placeholder="Paste the rows copied from Excel or the CSV text, including the header line" aria-label="Pasted rows" />
                <div className="mt-2 flex justify-end"><button className="btn-primary" onClick={addPasted}>Read pasted rows</button></div>
              </div>
            )}
          </div>

          {jobs.map((j) => <JobCard key={j.id} job={j} onChange={(p) => patch(j.id, p)} onRemove={() => setJobs((list) => list.filter((x) => x.id !== j.id))} />)}

          {!jobs.length && <HowToExport />}
        </div>

        <div className="space-y-5">
          <OpeningChecklist />
          {!!jobs.length && <HowToExport compact />}
        </div>
      </div>
    </div>
  )
}

// ─── Where the import is saved ───────────────────────────────────────────────
function WhereItSaves() {
  const { state, detail } = useSaveState()
  if (state === 'saved' || state === 'saving') return (
    <div className="mb-5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex items-start gap-2.5">
      <CheckCircle2 size={17} className="mt-0.5 shrink-0" />
      <div><b>Connected to the store database.</b> What you import here is saved in the cloud and appears on every register.</div>
    </div>
  )
  return (
    <div role="alert" className="mb-5 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800 flex items-start gap-2.5">
      <AlertTriangle size={17} className="mt-0.5 shrink-0" />
      {state === 'demo'
        ? <div><b>This site is not connected to the store database.</b> It is the demo: anything imported here stays in this browser only, is not shared with the registers, and is lost if the browser data is cleared. Import the real files on the live store site (the one built with the Firebase settings).</div>
        : <div><b>{state === 'offline' ? 'This computer is offline.' : 'The store database is not saving.'}</b> {detail} Wait until this is solved before importing.</div>}
    </div>
  )
}

/** After an import: has it reached the database yet? */
function SavedWhere() {
  const { state, detail } = useSaveState()
  if (state === 'saved') return <div className="mt-2 text-sm font-medium text-emerald-700 flex items-center gap-1.5"><CheckCircle2 size={15} /> Saved in the store database.</div>
  if (state === 'saving') return <div className="mt-2 text-sm font-medium text-brand-700 flex items-center gap-1.5"><UploadCloud size={15} className="animate-pulse" /> Uploading to the store database. Keep this page open until this line says it is saved.</div>
  return <div className="mt-2 text-sm font-medium text-red-700 flex items-start gap-1.5"><AlertTriangle size={15} className="mt-0.5 shrink-0" /> <span>{state === 'demo' ? 'Saved in this browser only (demo site, no database).' : detail}</span></div>
}

// ─── One file ────────────────────────────────────────────────────────────────
function JobCard({ job, onChange, onRemove }: { job: Job; onChange: (p: Partial<Job>) => void; onRemove: () => void }) {
  const admin = useAdminUser()!
  const db = useDB((s) => s.db)
  const importPlan = useDB((s) => s.importPlan)
  const { table, kind, mapping, options } = job
  const fields = FIELDS[kind]
  const plan = useMemo<ImportPlan>(() => buildPlan(db, kind, table, mapping, options), [db, kind, table, mapping, options])
  const missing = fields.filter((f) => f.required && !mapping[f.key])
  const noName = kind === 'customers' && !mapping.name && !mapping.firstName && !mapping.lastName && !mapping.company
  const matched = fields.filter((f) => mapping[f.key]).length
  const [showCols, setShowCols] = useState(missing.length > 0 || noName)
  const [working, setWorking] = useState(false)
  const todo = plan.counts.create + plan.counts.update
  const noun = kind === 'products' ? 'product' : kind === 'customers' ? 'customer' : 'vendor'
  const plural = (n: number) => `${n.toLocaleString()} ${noun}${n === 1 ? '' : 's'}`
  const invCols = kind === 'products' && !mapping.stock ? inventoryColumns(table.headers) : []
  const varCols = kind === 'products' ? variantColumns(table.headers) : []
  const unused = table.headers.filter((h) => !Object.values(mapping).includes(h) && !invCols.includes(h) && !varCols.includes(h))

  const sample = (header?: string) => {
    if (!header) return ''
    const i = table.headers.indexOf(header)
    for (const r of table.rows) if (r[i]) return r[i]!
    return ''
  }
  const setKind = (k: ImportKind) => {
    const m = autoMap(table.headers, k)
    const o = defaultOptions()
    if (k === 'customers') { o.owedIsNegative = balancesLookNegative(table, m); o.cityIsFarm = citiesLookLikeFarms(table, m) }
    onChange({ kind: k, mapping: m, options: o })
  }
  const setOpt = (p: Partial<ImportOptions>) => onChange({ options: { ...options, ...p } })

  const run = async () => {
    const lines: React.ReactNode[] = [<li key="a"><b>{plan.counts.create.toLocaleString()}</b> new, <b>{plan.counts.update.toLocaleString()}</b> updated, {plan.counts.skip.toLocaleString()} skipped</li>]
    if (kind === 'products' && options.setStock) lines.push(<li key="b">Stock: <b>{plan.totals.stockUnits.toLocaleString()}</b> units worth {money(plan.totals.stockValue)} at cost</li>)
    if (kind === 'customers' && options.owedToInvoice && plan.totals.owedCustomers) lines.push(<li key="c"><b>{plan.totals.owedCustomers.toLocaleString()}</b> opening balances for {money(plan.totals.owed)}, paid {money(options.installment)} {options.frequency === 'biweekly' ? 'every two weeks' : options.frequency}</li>)
    if (!isCloud) lines.push(<li key="d" className="text-red-700 font-semibold">This site is not connected to the store database: the import stays in this browser only.</li>)
    if (!(await confirm(`Import ${plural(todo)}?`, <ul className="list-disc pl-5 space-y-1">{lines}</ul>, { confirmLabel: 'Import' }))) return
    setWorking(true)
    // let the button show "Importing…" before a large file blocks the page for a moment
    await new Promise((r) => setTimeout(r, 30))
    try {
      const result = importPlan(plan, options, admin.id, job.name)
      onChange({ result })
      toast.success(`Imported ${plural(result.created + result.updated)}`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'The import failed. Nothing was saved.')
    }
    setWorking(false)
  }
  const downloadSkipped = () => {
    const list: { row: number; action: string; reason?: string; name: string }[] = kind === 'products' ? plan.products : kind === 'customers' ? plan.customers : plan.suppliers
    downloadFile(`skipped-${job.name.replace(/\.[^.]+$/, '')}.csv`, toCSV(list.filter((d) => d.action === 'skip').map((d) => { const o = rowOrigin(table, d.row); return { ...(table.parts ? { file: o.file ?? '' } : {}), line: o.line, name: d.name, reason: d.reason ?? '' } })), 'text/csv')
  }

  if (job.result) {
    const r = job.result
    return (
      <div className="card p-5 border-emerald-200 bg-emerald-50/40">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0"><CheckCircle2 size={20} /></div>
          <div className="flex-1 min-w-0">
            <div className="font-semibold text-slate-900 truncate">{job.name} imported</div>
            <div className="text-sm text-slate-600 mt-0.5">
              {r.created.toLocaleString()} new · {r.updated.toLocaleString()} updated · {r.skipped.toLocaleString()} skipped
              {r.categories ? ` · ${r.categories} new categories` : ''}{r.brands ? ` · ${r.brands} new brands` : ''}{r.suppliers ? ` · ${r.suppliers} new vendors` : ''}{r.invoices ? ` · ${r.invoices} opening balances` : ''}
            </div>
            <SavedWhere />
            <div className="mt-3 flex gap-2 flex-wrap">
              <Link className="btn-secondary" to={kind === 'products' ? '/admin/catalog' : kind === 'customers' ? '/admin/customers' : '/admin/suppliers'}>View {noun}s <ArrowRight size={14} /></Link>
              {kind === 'customers' && r.invoices > 0 && <Link className="btn-secondary" to="/admin/invoices">View balances <ArrowRight size={14} /></Link>}
              <button className="btn-ghost" onClick={onRemove}>Dismiss</button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="card p-5">
      <div className="flex items-start gap-3 flex-wrap">
        <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-600 flex items-center justify-center shrink-0"><FileSpreadsheet size={20} /></div>
        <div className="flex-1 min-w-[180px]">
          <div className="font-semibold text-slate-900 truncate">{job.name}</div>
          <div className="text-xs text-slate-500">{table.rows.length.toLocaleString()} rows · {table.headers.length} columns{table.parts ? ' · same columns, reviewed together' : ''}</div>
          {table.parts && <div className="text-[11px] text-slate-400 mt-0.5 break-words">{table.parts.map((x) => `${x.name} (${x.rows.toLocaleString()})`).join(' · ')}</div>}
        </div>
        <Segmented value={kind} onChange={setKind} options={(Object.keys(KIND_LABELS) as ImportKind[]).map((k) => ({ value: k, label: <span className="inline-flex items-center gap-1.5">{KIND_ICON[k]}{KIND_LABELS[k]}</span> }))} />
        <button className="btn-ghost !px-2" onClick={onRemove} aria-label={`Remove ${job.name}`}><Trash2 size={15} /></button>
      </div>

      {/* Columns */}
      <button className="mt-4 w-full flex items-center gap-2 text-sm font-semibold text-slate-800" onClick={() => setShowCols((v) => !v)} aria-expanded={showCols}>
        {showCols ? <ChevronDown size={16} /> : <ChevronRight size={16} />} Columns
        <span className="font-normal text-slate-500">{matched} of {fields.length} fields matched automatically</span>
        {(missing.length > 0 || noName) && <Badge tone="red">Needs a column</Badge>}
      </button>
      {showCols && (
        <div className="mt-3">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-5 gap-y-2.5">
            {fields.map((f) => (
              <div key={f.key} className="min-w-0">
                <div className="flex items-baseline justify-between gap-2">
                  <label className="text-xs font-medium text-slate-700" htmlFor={`${job.id}-${f.key}`}>{f.label}{f.required && <span className="text-red-500"> *</span>}</label>
                  <span className="text-[11px] text-slate-400 truncate" title={sample(mapping[f.key])}>{mapping[f.key] ? sample(mapping[f.key]) || 'empty' : f.hint ?? ''}</span>
                </div>
                <Select id={`${job.id}-${f.key}`} value={mapping[f.key] ?? ''} onChange={(e) => onChange({ mapping: { ...mapping, [f.key]: e.target.value || undefined } })} className={cx('!py-1.5 text-sm', !mapping[f.key] && 'text-slate-400')}>
                  <option value="">Not in this file</option>
                  {table.headers.map((h) => <option key={h} value={h}>{h}</option>)}
                </Select>
              </div>
            ))}
          </div>
          {invCols.length > 0 && <div className="mt-3 text-xs text-slate-500">Stock is the sum of: <b>{invCols.join(', ')}</b>. Pick a column for "Quantity in stock" to use only one.</div>}
          {varCols.length > 0 && <div className="mt-1 text-xs text-slate-500">Variant options ({varCols.join(', ')}) are added to the item name.</div>}
          {unused.length > 0 && <div className="mt-3 text-xs text-slate-400">Columns not used: {unused.slice(0, 24).join(', ')}{unused.length > 24 ? `, and ${unused.length - 24} more` : ''}</div>}
        </div>
      )}

      {/* Options */}
      <div className="mt-4 rounded-xl bg-slate-50 border border-slate-100 p-3.5 space-y-2.5">
        <Toggle checked={options.updateExisting} onChange={(v) => setOpt({ updateExisting: v })} label={<span className="text-sm">Update {noun}s that are already in the system <span className="text-slate-400">(off: leave them as they are)</span></span>} />
        {kind === 'products' && <>
          <Toggle checked={options.setStock} onChange={(v) => setOpt({ setStock: v })} label={<span className="text-sm">Set the stock counts from this file</span>} />
          <Toggle checked={options.includeInactive} onChange={(v) => setOpt({ includeInactive: v })} label={<span className="text-sm">Include archived items <span className="text-slate-400">(they stay hidden from the sell screen)</span></span>} />
        </>}
        {kind === 'customers' && mapping.city && !mapping.farm && (
          <Toggle checked={options.cityIsFarm} onChange={(v) => setOpt({ cityIsFarm: v })} label={<span className="text-sm">The city column holds the farm <span className="text-slate-400">(the house or bunk is added after the farm name)</span></span>} />
        )}
        {kind === 'customers' && mapping.owed && <>
          <Toggle checked={options.owedToInvoice} onChange={(v) => setOpt({ owedToInvoice: v })} label={<span className="text-sm">Bring what each customer owes as an open invoice</span>} />
          {options.owedToInvoice && (
            <div className="pl-12 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div><div className="label">Each payment</div><Input type="number" min={1} step="1" value={options.installment} onChange={(e) => setOpt({ installment: Number(e.target.value) || 0 })} aria-label="Each payment" /></div>
              <div><div className="label">How often</div><Select value={options.frequency} onChange={(e) => setOpt({ frequency: e.target.value as ImportOptions['frequency'] })} aria-label="How often"><option value="weekly">Weekly</option><option value="biweekly">Every two weeks</option><option value="monthly">Monthly</option></Select></div>
              <div><div className="label">First payment due</div><Input type="date" value={options.firstDueAt} onChange={(e) => setOpt({ firstDueAt: e.target.value })} aria-label="First payment due" /></div>
              <div className="sm:col-span-3"><Toggle checked={options.owedIsNegative} onChange={(v) => setOpt({ owedIsNegative: v })} label={<span className="text-sm">In this file a negative balance means the customer owes</span>} /></div>
            </div>
          )}
        </>}
      </div>

      {/* Review */}
      <div className="mt-4 grid grid-cols-3 gap-3">
        <Figure label="New" value={plan.counts.create} tone="text-emerald-700" />
        <Figure label="Updated" value={plan.counts.update} tone="text-brand-700" />
        <Figure label="Skipped" value={plan.counts.skip} tone="text-slate-500" action={plan.counts.skip > 0 ? <button className="text-[11px] text-brand-600 font-medium inline-flex items-center gap-1" onClick={downloadSkipped}><Download size={11} /> List</button> : undefined} />
      </div>
      <div className="mt-3 text-sm text-slate-600 space-y-1">
        {kind === 'products' && options.setStock && <div>Stock after import: <b className="text-slate-900">{plan.totals.stockUnits.toLocaleString()} units</b>, worth <b className="text-slate-900">{money(plan.totals.stockValue)}</b> at cost{plan.totals.serials ? <> · {plan.totals.serials.toLocaleString()} serial / IMEI numbers</> : null}. Compare with Lightspeed before importing.</div>}
        {kind === 'customers' && mapping.owed && options.owedToInvoice && <div>Owed by customers: <b className="text-slate-900">{money(plan.totals.owed)}</b> across <b className="text-slate-900">{plan.totals.owedCustomers.toLocaleString()}</b> customers. Compare with Lightspeed before importing.</div>}
        {kind === 'customers' && plan.totals.storeCredit > 0 && <div>Store credit carried over: <b className="text-slate-900">{money(plan.totals.storeCredit)}</b></div>}
        {plan.newCategories.length > 0 && <div>New categories ({plan.newCategories.length}): <span className="text-slate-500">{plan.newCategories.slice(0, 12).join(', ')}{plan.newCategories.length > 12 ? '…' : ''}</span></div>}
        {plan.newBrands.length > 0 && <div>New brands ({plan.newBrands.length}): <span className="text-slate-500">{plan.newBrands.slice(0, 12).join(', ')}{plan.newBrands.length > 12 ? '…' : ''}</span></div>}
        {plan.newSuppliers.length > 0 && <div>New vendors ({plan.newSuppliers.length}): <span className="text-slate-500">{plan.newSuppliers.slice(0, 12).join(', ')}{plan.newSuppliers.length > 12 ? '…' : ''}</span></div>}
      </div>
      {(plan.warnings.length > 0 || (isCloud && plan.writes > DAILY_WRITE_LIMIT * 0.6)) && (
        <ul className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900 space-y-1">
          {plan.warnings.map((w) => <li key={w} className="flex gap-2"><AlertTriangle size={14} className="mt-0.5 shrink-0" />{w}</li>)}
          {isCloud && plan.writes > DAILY_WRITE_LIMIT * 0.6 && <li className="flex gap-2"><AlertTriangle size={14} className="mt-0.5 shrink-0" />This import saves about {plan.writes.toLocaleString()} records. Firebase's free plan allows {DAILY_WRITE_LIMIT.toLocaleString()} a day: switch the Firebase project to the Blaze (pay as you go) plan first, or import in smaller files on different days.</li>}
        </ul>
      )}

      <Preview plan={plan} />

      <div className="mt-4 flex items-center justify-end gap-3 flex-wrap">
        {(missing.length > 0 || noName) && <span className="text-sm text-red-600">Choose the column for {noName ? 'the customer name' : missing.map((f) => f.label.toLowerCase()).join(', ')}</span>}
        <button className="btn-primary" disabled={working || todo === 0 || missing.length > 0 || noName} onClick={run}>{working ? 'Importing…' : todo === 0 ? 'Nothing to import' : `Import ${plural(todo)}`}</button>
      </div>
    </div>
  )
}

function Figure({ label, value, tone, action }: { label: string; value: number; tone: string; action?: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-slate-100 bg-white px-3.5 py-2.5">
      <div className="flex items-center justify-between"><span className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">{label}</span>{action}</div>
      <div className={cx('text-2xl font-bold tabular-nums', tone)}>{value.toLocaleString()}</div>
    </div>
  )
}

function Preview({ plan }: { plan: ImportPlan }) {
  const tag = (a: string) => <Badge tone={a === 'create' ? 'green' : 'blue'}>{a === 'create' ? 'New' : 'Update'}</Badge>
  const th = 'text-left text-[11px] uppercase tracking-wide text-slate-400 font-semibold px-2 py-1.5 whitespace-nowrap'
  const td = 'px-2 py-1.5 text-sm text-slate-700 whitespace-nowrap max-w-[260px] truncate'
  const N = 8
  let head: string[] = [], body: React.ReactNode[] = [], total = 0
  if (plan.kind === 'products') {
    const rows = plan.products.filter((d) => d.action !== 'skip'); total = rows.length
    head = ['', 'Item', 'SKU', 'Barcode', 'Price', 'Cost', 'Stock', 'Category', 'Brand']
    body = rows.slice(0, N).map((d) => <tr key={d.row} className="border-t border-slate-100"><td className={td}>{tag(d.action)}</td><td className={cx(td, 'font-medium text-slate-900')}>{d.name}</td><td className={cx(td, 'font-mono text-xs')}>{d.sku ?? '—'}</td><td className={cx(td, 'font-mono text-xs')}>{d.barcode ?? '—'}</td><td className={cx(td, 'tabular-nums')}>{d.price !== undefined ? money(d.price) : '—'}</td><td className={cx(td, 'tabular-nums')}>{d.cost !== undefined ? money(d.cost) : '—'}</td><td className={cx(td, 'tabular-nums')}>{d.stock ?? '—'}</td><td className={td}>{d.category ?? '—'}</td><td className={td}>{d.brand ?? '—'}</td></tr>)
  } else if (plan.kind === 'customers') {
    const rows = plan.customers.filter((d) => d.action !== 'skip'); total = rows.length
    head = ['', 'Name', 'Phone', 'Email', 'Address / farm', 'Owes', 'Credit']
    body = rows.slice(0, N).map((d) => <tr key={d.row} className="border-t border-slate-100"><td className={td}>{tag(d.action)}</td><td className={cx(td, 'font-medium text-slate-900')}>{d.name}</td><td className={cx(td, 'tabular-nums')}>{d.phone ?? '—'}</td><td className={td}>{d.email ?? '—'}</td><td className={td}>{d.farm ? `Farm: ${d.farm}` : d.address ?? '—'}</td><td className={cx(td, 'tabular-nums')}>{d.owed ? money(d.owed) : '—'}</td><td className={cx(td, 'tabular-nums')}>{d.storeCredit ? money(d.storeCredit) : '—'}</td></tr>)
  } else {
    const rows = plan.suppliers.filter((d) => d.action !== 'skip'); total = rows.length
    head = ['', 'Vendor', 'Contact', 'Phone', 'Email', 'Address']
    body = rows.slice(0, N).map((d) => <tr key={d.row} className="border-t border-slate-100"><td className={td}>{tag(d.action)}</td><td className={cx(td, 'font-medium text-slate-900')}>{d.name}</td><td className={td}>{d.contactName ?? '—'}</td><td className={td}>{d.phone ?? '—'}</td><td className={td}>{d.email ?? '—'}</td><td className={td}>{d.address ?? '—'}</td></tr>)
  }
  if (!total) return null
  return (
    <div className="mt-4">
      <div className="text-xs text-slate-500 mb-1.5">How the first {Math.min(N, total)} of {total.toLocaleString()} will look</div>
      <div className="overflow-x-auto rounded-xl border border-slate-100">
        <table className="w-full"><thead className="bg-slate-50"><tr>{head.map((h, i) => <th key={i} className={th}>{h}</th>)}</tr></thead><tbody>{body}</tbody></table>
      </div>
    </div>
  )
}

// ─── Opening day checklist ───────────────────────────────────────────────────
function OpeningChecklist() {
  const admin = useAdminUser()!
  const db = useDB((s) => s.db)
  const updateSettings = useDB((s) => s.updateSettings)
  const cloud = useCloud()
  const localFull = useLocalCopy((x) => x.full)
  const s = db.settings
  const staff = db.users.filter((u) => u.active)
  const badPins = staff.filter((u) => !/^\d{4}$/.test(u.pin))
  const pinCounts = new Map<string, number>(); staff.forEach((u) => pinCounts.set(u.pin, (pinCounts.get(u.pin) ?? 0) + 1))
  const dupPins = staff.filter((u) => (pinCounts.get(u.pin) ?? 0) > 1)
  const registers = db.registers.filter((r) => r.active)
  const products = db.products.filter((p) => p.active)
  const units = products.reduce((a, p) => a + Math.max(0, p.stock), 0)
  const noPrice = products.filter((p) => !(p.price > 0)).length
  const open = db.invoices.filter((i) => i.status === 'open')
  const owed = open.reduce((a, i) => a + i.balance, 0)
  const tests = db.transactions.length

  type State = 'ok' | 'warn' | 'todo'
  const items: { state: State; title: string; detail: React.ReactNode; to?: string }[] = [
    isCloud
      ? { state: cloud.user && cloud.ready ? (cloud.pendingWrites > 0 ? 'warn' : 'ok') : 'todo', title: 'Store database', detail: cloud.user && cloud.ready ? (cloud.pendingWrites > 0 ? 'Still uploading to the cloud. Keep this page open until it finishes.' : 'Connected and saved to the cloud.') : 'This device is not connected to the store database.' }
      : localFull
        ? { state: 'todo', title: 'Demo storage is full', detail: 'This demo keeps its data in the browser, and the browser has no room left: what you just imported is lost when the page reloads. The live store site saves to the cloud database and has no such limit.' }
        : { state: 'warn', title: 'Demo mode', detail: 'This site keeps its data in this browser only. The live store site saves to the cloud database.' },
    { state: s.storeName && s.address && s.phone ? 'ok' : 'todo', title: 'Store details', detail: s.storeName && s.address && s.phone ? `${s.storeName} · ${s.phone}` : 'Name, address and phone are printed on receipts and invoices.', to: '/admin/settings' },
    { state: s.taxRate > 0 ? 'ok' : 'warn', title: 'Sales tax', detail: s.taxRate > 0 ? `${s.taxName} ${s.taxRate}%${s.taxInclusive ? ', included in prices' : ', added at checkout'}` : 'The tax rate is 0%. Set it if the store charges tax.', to: '/admin/settings' },
    { state: !staff.length ? 'todo' : badPins.length || dupPins.length ? 'warn' : 'ok', title: 'Employees and PINs', detail: !staff.length ? 'Add each employee with a 4-digit PIN.' : badPins.length ? `${badPins.map((u) => u.name).join(', ')}: the PIN must be exactly 4 digits.` : dupPins.length ? `${dupPins.map((u) => u.name).join(', ')} share a PIN. Each employee needs their own.` : `${staff.length} employee${staff.length === 1 ? '' : 's'} can open a shift.`, to: '/admin/staff' },
    { state: registers.length ? 'ok' : 'todo', title: 'Registers', detail: registers.length ? `${registers.map((r) => r.name).join(', ')}. Set up each computer once at /cashier.` : 'Add at least one register.', to: '/admin/registers' },
    { state: !products.length ? 'todo' : noPrice ? 'warn' : 'ok', title: 'Products and stock', detail: !products.length ? 'Import the Lightspeed item export.' : `${products.length.toLocaleString()} products · ${units.toLocaleString()} units${noPrice ? ` · ${noPrice} without a price` : ''}`, to: '/admin/catalog' },
    { state: db.customers.length ? 'ok' : 'todo', title: 'Customers and balances', detail: db.customers.length ? `${db.customers.length.toLocaleString()} customers · ${open.length} open invoice${open.length === 1 ? '' : 's'} for ${money(owed)}` : 'Import the Lightspeed customer export.', to: '/admin/customers' },
    { state: tests ? 'warn' : 'ok', title: 'Test sales', detail: tests ? `${tests.toLocaleString()} sales are recorded. If they were tests, void them before the first real day.` : 'No sales recorded yet: a clean start.', to: tests ? '/admin/transactions' : undefined },
  ]
  const left = items.filter((i) => i.state === 'todo').length
  const icon = (st: State) => st === 'ok' ? <CheckCircle2 size={18} className="text-emerald-600" /> : st === 'warn' ? <AlertTriangle size={18} className="text-amber-500" /> : <Circle size={18} className="text-slate-300" />

  return (
    <Card title="Opening day checklist" subtitle={left ? `${left} thing${left === 1 ? '' : 's'} left before the first sale` : 'Ready for the first sale'}>
      <ul className="divide-y divide-slate-100 -my-1">
        {items.map((i) => (
          <li key={i.title} className="py-2.5 flex gap-3">
            <div className="mt-0.5 shrink-0">{icon(i.state)}</div>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-slate-800">{i.to ? <Link to={i.to} className="hover:text-brand-700">{i.title}</Link> : i.title}</div>
              <div className="text-xs text-slate-500">{i.detail}</div>
            </div>
          </li>
        ))}
      </ul>
      <div className="mt-3 pt-3 border-t border-slate-100">
        <div className="flex items-start gap-3">
          <div className="shrink-0 mt-0.5"><Toggle ariaLabel="Sell items that show 0 in stock" checked={!!s.allowOversell} onChange={(v) => { updateSettings({ allowOversell: v }, admin.id); toast.success(v ? 'Registers can sell items that show 0 in stock' : 'Registers stop at 0 in stock') }} /></div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-800">Sell items that show 0 in stock</div>
            <div className="text-xs text-slate-500">Recommended for the first weeks: counts brought from Lightspeed are rarely exact, and a wrong count would block a sale.</div>
          </div>
        </div>
      </div>
    </Card>
  )
}

function HowToExport({ compact }: { compact?: boolean }) {
  return (
    <Card title="Getting the files out of Lightspeed" subtitle={compact ? undefined : 'Three exports cover everything this system needs'}>
      <ol className="space-y-3 text-sm text-slate-600 list-decimal pl-5">
        <li><b className="text-slate-800">Items and stock.</b> Retail (R-Series): Inventory → Item Search → search with no filter → <i>Export</i>. Retail (X-Series): Catalog → Products → <i>Export list</i>.</li>
        <li><b className="text-slate-800">Customers.</b> R-Series: Customers → Customers → <i>Export</i>. X-Series: Customers → <i>Export list</i>. Balances owed and store credit are read from this file when it has those columns.</li>
        <li><b className="text-slate-800">Vendors</b> (optional). R-Series: Inventory → Vendors → <i>Export</i>. Vendors named in the item file are created automatically.</li>
      </ol>
      {!compact && <div className="mt-4 text-xs text-slate-500">Importing the same file again does not create duplicates: items are matched by Lightspeed ID, SKU or barcode, customers by Lightspeed ID, phone or email. Past sales stay in Lightspeed; keep its reports for the history before today.</div>}
    </Card>
  )
}
