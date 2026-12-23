import { ArrowDown, ArrowUp, ChevronRight, Download, Folder, FolderPlus, FolderUp, LayoutGrid, List, Pencil, Search, Trash2, Upload, X } from 'lucide-react'
import { type DragEvent, type FormEvent, useEffect, useMemo, useState } from 'react'
import { baseName, isInside, join, parentOf } from '../shared/paths'
import type { AppState, FileEntry } from '../shared/types'
import { Mark } from './App'
import { kindOf } from './kinds'
import { api, formatDate, formatSize, Modal, useAction, useToast } from './lib'

type Row = { path: string; name: string; size: number; when: number; file?: FileEntry }
type SortKey = 'name' | 'size' | 'when'

function Badge({ row, size = 17 }: { row: Row; size?: number }) {
  const kind = row.file && kindOf(row.name)
  const Icon = kind ? kind.icon : Folder
  return <span className="badge" data-kind={kind ? kind.id : 'folder'}><Icon size={size} /></span>
}
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

export function Files({ state }: { state: AppState }) {
  const [folder, setFolder] = useState('/')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<{ key: SortKey; down: boolean }>({ key: 'name', down: false })
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  const [dialog, setDialog] = useState<null | 'folder' | 'delete' | Row>(null)
  const [dragging, setDragging] = useState(false)
  const [grid, setGrid] = useState(() => localStorage.getItem('view') === 'grid')
  const setView = (g: boolean) => { setGrid(g); localStorage.setItem('view', g ? 'grid' : 'list') }
  const toast = useToast()
  const fail = (e: Error) => toast(e.message, true)

  // The open folder can disappear after a delete, rename or refresh.
  useEffect(() => {
    if (folder !== '/' && !state.folders.includes(folder)) setFolder('/')
  }, [state.folders, folder])
  useEffect(() => { setSelected(new Set()); setAnchor(null) }, [folder, query])

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    const shown = (p: string) => (q ? isInside(p, folder) && baseName(p).toLowerCase().includes(q) : parentOf(p) === folder)
    const list: Row[] = [
      ...state.folders.filter(shown).map((p) => {
        const inside = state.files.filter((f) => isInside(f.path, p))
        return { path: p, name: baseName(p), size: inside.reduce((n, f) => n + f.size, 0), when: inside.reduce((n, f) => Math.max(n, f.added), 0) }
      }),
      ...state.files.filter((f) => shown(f.path)).map((f) => ({ path: f.path, name: baseName(f.path), size: f.size, when: f.added, file: f })),
    ]
    const dir = sort.down ? -1 : 1
    return list.sort((a, b) =>
      Number(!!a.file) - Number(!!b.file) ||
      dir * (sort.key === 'name' ? 0 : a[sort.key] - b[sort.key]) ||
      (sort.key === 'name' ? dir : 1) * a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
  }, [state.files, state.folders, folder, query, sort])

  const chosen = rows.filter((r) => selected.has(r.path))
  const ids = chosen.flatMap((r) => (r.file ? [r.file.id] : []))
  const folders = chosen.filter((r) => !r.file).map((r) => r.path)

  const pick = (r: Row, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }, toggle = false) => {
    if (e.shiftKey && anchor) {
      const [a, b] = [rows.findIndex((x) => x.path === anchor), rows.findIndex((x) => x.path === r.path)].sort((x, y) => x - y)
      return setSelected(new Set(rows.slice(Math.max(0, a), b + 1).map((x) => x.path)))
    }
    setAnchor(r.path)
    if (toggle || e.ctrlKey || e.metaKey) {
      const next = new Set(selected)
      if (!next.delete(r.path)) next.add(r.path)
      return setSelected(next)
    }
    setSelected(new Set([r.path]))
  }
  const open = (r: Row) => {
    if (!r.file) { setQuery(''); setFolder(r.path) } else void api.download([r.file.id], []).catch(fail)
  }

  const drop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    const paths = [...e.dataTransfer.files].map((f) => window.stashgram.pathForFile(f)).filter(Boolean)
    if (paths.length) void api.uploadPaths(paths, folder).catch(fail)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (dialog || (e.target as HTMLElement).matches('input, textarea')) return
      if ((e.ctrlKey || e.metaKey) && e.key === 'a') { e.preventDefault(); setSelected(new Set(rows.map((r) => r.path))) }
      if (e.key === 'Escape') setSelected(new Set())
      if (e.key === 'Delete' && selected.size) setDialog('delete')
      if (e.key === 'F2' && chosen.length === 1) setDialog(chosen[0])
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const crumbs = folder === '/' ? [] : folder.slice(1).split('/')
  const SortHead = ({ k, children }: { k: SortKey; children: string }) => (
    <th className={k} aria-sort={sort.key === k ? (sort.down ? 'descending' : 'ascending') : undefined}>
      <button onClick={() => setSort({ key: k, down: sort.key === k ? !sort.down : k !== 'name' })}>{children}{sort.key === k && (sort.down ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}</button>
    </th>
  )

  return (
    <div className={dragging ? 'files dragging' : 'files'}
      onDragOver={(e) => { e.preventDefault(); if (e.dataTransfer.types.includes('Files')) setDragging(true) }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false) }} onDrop={drop}>
      <header>
        <div className="crumbs">
          <button onClick={() => setFolder('/')} aria-current={folder === '/' ? 'location' : undefined}>Files</button>
          {crumbs.map((c, i) => (
            <span key={i}><ChevronRight size={14} /><button onClick={() => setFolder('/' + crumbs.slice(0, i + 1).join('/'))} aria-current={i === crumbs.length - 1 ? 'location' : undefined}>{c}</button></span>
          ))}
        </div>
        <label className="search"><Search size={15} /><input type="search" aria-label="Search" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
      </header>

      <div className="toolbar">
        {chosen.length ? (
          <>
            <button className="primary" onClick={() => void api.download(ids, folders).catch(fail)}><Download size={15} /> Download</button>
            {chosen.length === 1 && <button onClick={() => setDialog(chosen[0])}><Pencil size={15} /> Rename or move</button>}
            <button className="danger" onClick={() => setDialog('delete')}><Trash2 size={15} /> Delete</button>
            <span className="muted">{chosen.length} selected</span>
            <button className="icon" aria-label="Clear selection" onClick={() => setSelected(new Set())}><X size={15} /></button>
          </>
        ) : (
          <>
            <button className="primary" onClick={() => void api.pickUpload(folder, 'files').catch(fail)}><Upload size={15} /> Upload files</button>
            <button onClick={() => void api.pickUpload(folder, 'folder').catch(fail)}><FolderUp size={15} /> Upload folder</button>
            <button onClick={() => setDialog('folder')}><FolderPlus size={15} /> New folder</button>
          </>
        )}
        <div className="switch" role="group" aria-label="View">
          <button aria-label="List" aria-pressed={!grid} onClick={() => setView(false)}><List size={16} /></button>
          <button aria-label="Grid" aria-pressed={grid} onClick={() => setView(true)}><LayoutGrid size={16} /></button>
        </div>
      </div>

      <div className="list">
        {rows.length && grid ? (
          <ul className="grid">
            {rows.map((r) => (
              <li key={r.path} className={selected.has(r.path) ? 'tile on' : 'tile'} onClick={(e) => pick(r, e)} onDoubleClick={() => open(r)}>
                <input type="checkbox" aria-label={`Select ${r.name}`} checked={selected.has(r.path)} onClick={(e) => e.stopPropagation()} onChange={(e) => pick(r, e.nativeEvent as MouseEvent, true)} />
                <Badge row={r} size={30} />
                {r.file ? <span className="tilename" title={r.name}>{r.name}</span> : <button className="tilename" onClick={(e) => { e.stopPropagation(); open(r) }}>{r.name}</button>}
                <small>{formatSize(r.size)}</small>
              </li>
            ))}
          </ul>
        ) : rows.length ? (
          <table>
            <thead><tr>
              <th className="sel"><input type="checkbox" aria-label="Select all" checked={chosen.length === rows.length} onChange={(e) => setSelected(new Set(e.target.checked ? rows.map((r) => r.path) : []))} /></th>
              <SortHead k="name">Name</SortHead><SortHead k="size">Size</SortHead><SortHead k="when">Added</SortHead>
            </tr></thead>
            <tbody>
              {rows.map((r) => {
                return (
                  <tr key={r.path} aria-selected={selected.has(r.path)} onClick={(e) => pick(r, e)} onDoubleClick={() => open(r)}>
                    <td className="sel"><input type="checkbox" aria-label={`Select ${r.name}`} checked={selected.has(r.path)} onClick={(e) => e.stopPropagation()} onChange={(e) => pick(r, e.nativeEvent as MouseEvent, true)} /></td>
                    <td className="name"><Badge row={r} />
                      {r.file ? <span>{r.name}</span> : <button onClick={(e) => { e.stopPropagation(); open(r) }}>{r.name}</button>}
                      {query && parentOf(r.path) !== folder && <small>{parentOf(r.path)}</small>}</td>
                    <td className="size">{formatSize(r.size)}</td>
                    <td className="when">{r.when ? formatDate(r.when) : ''}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        ) : query ? <div className="empty"><h2>No matches for “{query}”</h2></div>
          : state.syncing ? <div className="empty"><h2>Looking for your files</h2></div>
          : <div className="empty"><Mark size={76} boxed /><h2>{folder === '/' ? 'Drop files here to stash them' : 'This folder is empty'}</h2><p>They are encrypted on this computer before they are uploaded.</p></div>}
      </div>
      {dragging && <div className="dropzone">Drop to upload to {folder === '/' ? 'Files' : baseName(folder)}</div>}

      {dialog === 'folder' && <NameDialog title="New folder" label="Folder name" action="Create" initial="" onClose={() => setDialog(null)} submit={(v) => api.createFolder(join(folder, v))} />}
      {dialog === 'delete' && <DeleteDialog count={state.files.filter((f) => ids.includes(f.id) || folders.some((d) => isInside(f.path, d))).length} folders={folders.length} onClose={() => setDialog(null)} submit={() => api.remove(ids, folders)} />}
      {dialog && typeof dialog === 'object' && <NameDialog title="Rename or move" label="Path" hint="Change the last part to rename. Change the folders to move." action="Save" initial={dialog.path} onClose={() => setDialog(null)} submit={(v) => api.move(dialog.path, v, !dialog.file)} />}
    </div>
  )
}

function NameDialog(p: { title: string; label: string; hint?: string; action: string; initial: string; submit: (v: string) => Promise<void>; onClose: () => void }) {
  const [value, setValue] = useState(p.initial)
  const { busy, error, run } = useAction()
  const submit = (e: FormEvent) => { e.preventDefault(); void run(() => p.submit(value)).then((ok) => ok && p.onClose()) }
  return (
    <Modal title={p.title} onClose={p.onClose}>
      <form onSubmit={submit}>
        <label>{p.label}<input value={value} onChange={(e) => setValue(e.target.value)} autoFocus required onFocus={(e) => {
          const dot = value.lastIndexOf('.')
          e.target.setSelectionRange(value.lastIndexOf('/') + 1, dot > value.lastIndexOf('/') + 1 ? dot : value.length)
        }} /></label>
        {p.hint && <p className="muted">{p.hint}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row end"><button type="button" onClick={p.onClose}>Cancel</button><button className="primary" disabled={busy || !value.trim()}>{p.action}</button></div>
      </form>
    </Modal>
  )
}

function DeleteDialog({ count, folders, submit, onClose }: { count: number; folders: number; submit: () => Promise<void>; onClose: () => void }) {
  const { busy, error, run } = useAction()
  const what = [folders && plural(folders, 'folder'), (count || !folders) && plural(count, 'file')].filter(Boolean).join(' and ')
  return (
    <Modal title={`Delete ${what}?`} onClose={onClose}>
      <p>{count ? 'This also removes the encrypted copies from your Telegram account. It cannot be undone.' : 'There are no files inside.'}</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row end"><button autoFocus onClick={onClose}>Cancel</button><button className="danger solid" disabled={busy} onClick={() => void run(submit).then((ok) => ok && onClose())}>{busy ? 'Deleting' : 'Delete'}</button></div>
    </Modal>
  )
}
