import { ArrowDownToLine, ArrowUpFromLine, ChevronDown, ChevronUp, FolderOpen, RotateCw, X } from 'lucide-react'
import { useState } from 'react'
import type { Transfer } from '../shared/types'
import { api, formatSize, useToast } from './lib'

function detail(t: Transfer): string {
  if (t.status === 'error') return t.error ?? 'Failed'
  if (t.status === 'cancelled') return 'Cancelled'
  if (t.status === 'queued') return 'Waiting'
  if (t.status === 'done') return formatSize(t.size)
  const left = t.speed > 0 ? Math.ceil((t.size - t.done) / t.speed) : 0
  const time = !left ? '' : left < 60 ? `, ${left} s left` : left < 3600 ? `, ${Math.ceil(left / 60)} min left` : `, ${Math.ceil(left / 3600)} h left`
  return `${formatSize(t.done)} of ${formatSize(t.size)}${t.speed ? ` at ${formatSize(t.speed)}/s` : ''}${time}`
}

export function Transfers({ list }: { list: Transfer[] }) {
  const [open, setOpen] = useState(true)
  const toast = useToast()
  if (!list.length) return null
  const active = list.filter((t) => t.status === 'active' || t.status === 'queued').length
  const failed = list.filter((t) => t.status === 'error').length
  const title = active ? `${active} ${active === 1 ? 'transfer' : 'transfers'} in progress` : failed ? `${failed} failed` : 'Transfers finished'
  const act = (p: Promise<void>) => void p.catch((e: Error) => toast(e.message, true))
  return (
    <section className="transfers" aria-label="Transfers">
      <header>
        <button className="toggle" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? <ChevronDown size={16} /> : <ChevronUp size={16} />} {title}</button>
        {active < list.length && <button className="link" onClick={() => act(api.clearTransfers())}>Clear finished</button>}
      </header>
      {open && (
        <ul>
          {[...list].reverse().map((t) => (
            <li key={t.id} className={t.status}>
              {t.kind === 'upload' ? <ArrowUpFromLine size={15} aria-label="Upload" /> : <ArrowDownToLine size={15} aria-label="Download" />}
              <div>
                <span className="tname">{t.name}</span>
                <span className="tinfo">{detail(t)}</span>
                {t.status === 'active' && <progress max={t.size || 1} value={t.done} aria-label={t.name} />}
              </div>
              {(t.status === 'active' || t.status === 'queued') && <button className="icon" aria-label={`Cancel ${t.name}`} onClick={() => act(api.cancelTransfer(t.id))}><X size={15} /></button>}
              {(t.status === 'error' || t.status === 'cancelled') && <button className="icon" aria-label={`Retry ${t.name}`} onClick={() => act(api.retryTransfer(t.id))}><RotateCw size={15} /></button>}
              {t.savedTo && t.status === 'done' && <button className="icon" aria-label={`Show ${t.name} in its folder`} title="Show in folder" onClick={() => act(api.revealTransfer(t.id))}><FolderOpen size={15} /></button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
