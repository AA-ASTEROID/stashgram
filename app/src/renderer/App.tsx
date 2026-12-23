import { CircleHelp, Folder, HardDrive, RefreshCw, Settings as Cog } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { AppState, Transfer } from '../shared/types'
import { Files } from './Files'
import { FirstGuide, HelpView } from './Guide'
import { KINDS, kindOf } from './kinds'
import { api, formatSize, ToastHost, useToast } from './lib'
import { Onboarding, RecoveryKey } from './Onboarding'
import { DriveView, SettingsView } from './Settings'
import { Transfers } from './Transfers'

export type View = 'files' | 'drive' | 'settings' | 'help'

/** Two files tucked into a pocket. Keep in step with build/icon.svg. */
export function Mark({ size = 26, boxed = false }: { size?: number; boxed?: boolean }) {
  return (
    <svg width={size} height={size} viewBox={boxed ? '3 3 58 58' : '8 8 48 48'} aria-hidden="true">
      {boxed && <rect x="3" y="3" width="58" height="58" rx="14" fill="#2b1a55" />}
      <rect x="15.5" y="13" width="20" height="26" rx="4" fill="#ff7b9c" transform="rotate(-9 25 26)" />
      <rect x="28" y="11.5" width="20" height="28" rx="4" fill="#fff" transform="rotate(8 38 26)" />
      <path d="M12 29.5a2.5 2.5 0 0 1 2.5-2.5h35a2.5 2.5 0 0 1 2.5 2.5V40c0 5.500-2.700 8.600-7.500 10.300L32 54.5l-12.5-4.200C14.700 48.600 12 45.500 12 40z" fill="#ffc936" />
      <path d="M17 33.500h30" stroke="#2b1a55" strokeWidth="2.2" strokeLinecap="round" strokeDasharray="3.4 3.25" />
    </svg>
  )
}

function Shell({ state, transfers }: { state: AppState; transfers: Transfer[] }) {
  const [view, setView] = useState<View>('files')
  const toast = useToast()
  const used = state.files.reduce((n, f) => n + f.size, 0)
  const byKind = KINDS.map((k) => ({ ...k, size: state.files.reduce((n, f) => n + (kindOf(f.path) === k ? f.size : 0), 0) })).filter((k) => k.size)
  const nav = [
    { id: 'files' as const, label: 'Files', icon: Folder },
    { id: 'drive' as const, label: 'Drive', icon: HardDrive },
    { id: 'settings' as const, label: 'Settings', icon: Cog },
    { id: 'help' as const, label: 'Help', icon: CircleHelp },
  ]
  const sync = () => api.sync().then(
    (r) => toast(r.unreadable ? `${r.files} files found. ${r.unreadable} could not be opened with your key.` : `Up to date. ${r.files} ${r.files === 1 ? 'file' : 'files'}.`, r.unreadable > 0),
    (e: Error) => toast(e.message, true),
  )
  return (
    <div className="shell">
      <aside>
        <div className="brand"><Mark /><span>Stashgram</span></div>
        <nav aria-label="Main">
          {nav.map(({ id, label, icon: Icon }) => (
            <button key={id} aria-current={view === id ? 'page' : undefined} onClick={() => setView(id)}>
              <Icon size={17} /> {label}
              {id === 'drive' && state.drive.mounted && <span className="dot" title="Connected" />}
            </button>
          ))}
        </nav>
        <div className="usage">
          <strong>{formatSize(used)}</strong>
          {used > 0 && <div className="meter" role="img" aria-label={byKind.map((k) => `${k.label} ${formatSize(k.size)}`).join(', ')}>{byKind.map((k) => <i key={k.id} data-kind={k.id} style={{ flexGrow: k.size / used }} title={`${k.label}: ${formatSize(k.size)}`} />)}</div>}
          <span>{state.files.length} {state.files.length === 1 ? 'file' : 'files'} stored</span>
          <button className="link" onClick={sync} disabled={state.syncing}><RefreshCw size={13} className={state.syncing ? 'spin' : ''} /> {state.syncing ? 'Refreshing' : 'Refresh'}</button>
        </div>
        {state.account && <div className="account" title={state.account.phone ? `+${state.account.phone}` : undefined}>{state.account.name}</div>}
      </aside>
      <main>
        {state.offline && (
          <div className="banner bad"><span>{state.offline}</span><button onClick={() => void api.retryConnection().catch((e: Error) => toast(e.message, true))}>Reconnect</button></div>
        )}
        {view === 'files' && <Files state={state} />}
        {view === 'drive' && <DriveView state={state} />}
        {view === 'settings' && <SettingsView state={state} />}
        {view === 'help' && <HelpView state={state} />}
        <Transfers list={transfers} />
      </main>
      {!state.guideSeen && <FirstGuide state={state} />}
    </div>
  )
}

export function App() {
  const [state, setState] = useState<AppState | null>(null)
  const [transfers, setTransfers] = useState<Transfer[]>([])
  useEffect(() => {
    const off = [window.stashgram.onState(setState), window.stashgram.onTransfers(setTransfers)]
    void api.getState().then(setState)
    void api.getTransfers().then(setTransfers)
    // Dropping a file outside the file list must not open it in the window.
    const stop = (e: DragEvent) => e.preventDefault()
    window.addEventListener('dragover', stop)
    window.addEventListener('drop', stop)
    return () => { off.forEach((f) => f()); window.removeEventListener('dragover', stop); window.removeEventListener('drop', stop) }
  }, [])
  useEffect(() => { if (state) document.documentElement.dataset.platform = state.platform }, [state?.platform])

  return (
    <ToastHost>
      <div className="titlebar" />
      {!state ? null
        : state.phase === 'loading' ? (
          <div className="center"><Mark size={76} boxed />{state.offline
            ? <><p>{state.offline}</p><button className="primary" onClick={() => void api.retryConnection().catch(() => {})}>Try again</button></>
            : <p className="muted">Connecting to Telegram</p>}</div>
        )
        : state.phase !== 'ready' ? <Onboarding state={state} />
        : !state.recoverySaved ? <RecoveryKey />
        : <Shell state={state} transfers={transfers} />}
    </ToastHost>
  )
}
