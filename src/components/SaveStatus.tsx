// Where the data of this screen is being saved: the store's cloud database, or (demo site) this browser only.
import React from 'react'
import { Cloud, CloudOff, CloudUpload, HardDrive } from 'lucide-react'
import { isCloud } from '@/lib/firebase'
import { useCloud } from '@/store/cloud'
import { cx } from '@/lib/utils'

export type SaveState = 'demo' | 'saved' | 'saving' | 'offline' | 'error'

export function useSaveState(): { state: SaveState; label: string; detail: string } {
  const { user, ready, online, pendingWrites, error } = useCloud()
  if (!isCloud) return { state: 'demo', label: 'Demo: this browser only', detail: 'This site is not connected to the store database. What you enter here stays in this browser and is not shared with other computers.' }
  if (error) return { state: 'error', label: 'Not saving', detail: error }
  if (!online) return { state: 'offline', label: 'Offline', detail: 'No internet. Keep working: everything is uploaded to the store database when the connection is back. Do not clear the browser data meanwhile.' }
  if (!user || !ready) return { state: 'saving', label: 'Connecting…', detail: 'Connecting to the store database.' }
  if (pendingWrites > 0) return { state: 'saving', label: 'Saving…', detail: 'Uploading the latest changes to the store database.' }
  return { state: 'saved', label: 'Saved to cloud', detail: 'Everything on this screen is saved in the store database and shared with every register.' }
}

const TONE: Record<SaveState, string> = {
  demo: 'bg-amber-50 text-amber-800 border-amber-200',
  saved: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  saving: 'bg-brand-50 text-brand-700 border-brand-200',
  offline: 'bg-amber-50 text-amber-800 border-amber-200',
  error: 'bg-red-50 text-red-700 border-red-200',
}

export function SaveStatus({ className, compact }: { className?: string; compact?: boolean }) {
  const { state, label, detail } = useSaveState()
  const Icon = state === 'demo' ? HardDrive : state === 'saved' ? Cloud : state === 'saving' ? CloudUpload : CloudOff
  return (
    <span title={detail} role="status" aria-label={`${label}. ${detail}`} className={cx('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold whitespace-nowrap shrink-0', TONE[state], className)}>
      <Icon size={13} className={state === 'saving' ? 'animate-pulse' : undefined} />
      <span className={compact ? 'hidden xl:inline' : undefined}>{label}</span>
    </span>
  )
}
