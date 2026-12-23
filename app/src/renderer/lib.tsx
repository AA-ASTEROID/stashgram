import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { Bridge } from '../shared/types'

declare global {
  interface Window { stashgram: Bridge }
}
export const { api } = window.stashgram

export function formatSize(n: number): string {
  if (n < 1000) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let i = -1
  do { n /= 1000; i++ } while (n >= 999.5 && i < units.length - 1)
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`
}

export function formatDate(ms: number): string {
  const d = new Date(ms)
  if (d.toDateString() === new Date().toDateString()) return `Today, ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })
}

type Toast = { id: number; text: string; bad: boolean }
const ToastContext = createContext<(text: string, bad?: boolean) => void>(() => {})
export const useToast = () => useContext(ToastContext)

export function ToastHost({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Toast[]>([])
  const next = useRef(0)
  const show = useCallback((text: string, bad = false) => {
    const id = next.current++
    setList((l) => [...l.slice(-2), { id, text, bad }])
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), bad ? 9000 : 4000)
  }, [])
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {list.map((t) => (
          <button key={t.id} className={t.bad ? 'toast bad' : 'toast'} title="Dismiss" onClick={() => setList((l) => l.filter((x) => x.id !== t.id))}>{t.text}</button>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

/** Runs an action, tracks whether it is busy, and shows any error next to the control that caused it. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      return true
    } catch (e) {
      setError((e as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, run, setError }
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return (
    <dialog ref={ref} className="modal" aria-label={title} onCancel={(e) => { e.preventDefault(); onClose() }} onMouseDown={(e) => { if (e.target === ref.current) onClose() }}>
      <div className="modal-body">
        <h2>{title}</h2>
        {children}
      </div>
    </dialog>
  )
}
