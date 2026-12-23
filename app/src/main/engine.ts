import { randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { FileEntry, Transfer } from '../shared/types'
import { ancestors, baseName, isInside, join, normalizePath, parentOf, safeLocalName, uniquePath } from '../shared/paths'
import {
  CryptoError, type Manifest, openBox, openManifest, openSegment, partCount, partKey, partLength, SALT, sealBox,
  sealManifest, sealSegment, SEG, segmentCount, segmentLength, SEGS_PER_PART, TAG,
} from './crypto'
import type { Transport } from './transport'

export const PREFIX = 'sg1-'
const MANIFEST_EXT = '.sgm'
const PARALLEL = 2
const ATTEMPTS = 4

type Record_ = Manifest & { msg: number }
interface Job { t: Transfer; ctl: AbortController; run: (job: Job) => Promise<void>; target?: string; settled?: Promise<void> }

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

async function readAll(it: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const out: Uint8Array[] = []
  for await (const c of it) out.push(c)
  return Buffer.concat(out)
}

/** Look for vault records without needing the key. */
export async function findManifest(transport: Transport): Promise<{ id: number; size: number } | null> {
  for await (const d of transport.list(PREFIX)) if (d.name.endsWith(MANIFEST_EXT)) return d
  return null
}

export async function keyOpens(transport: Transport, master: Buffer, doc: { id: number; size: number }): Promise<boolean> {
  const data = await readAll(transport.download(doc.id, 0, doc.size, new AbortController().signal))
  try {
    openManifest(master, data)
    return true
  } catch (e) {
    if (e instanceof CryptoError) return false
    throw e
  }
}

/** Files, folders and transfers. Emits "change" for the file list and "transfers" for progress. */
export class Engine extends EventEmitter<{ change: []; transfers: []; uploaded: [string, number] }> {
  private files = new Map<string, Record_>()
  private emptyFolders = new Set<string>()
  private jobs = new Map<string, Job>()
  private saving: Promise<void> = Promise.resolve()
  syncing = false

  constructor(private transport: Transport, private master: Buffer, private indexFile: string, private segsPerPart = SEGS_PER_PART) {
    super()
  }

  // ---- local index -------------------------------------------------------

  async load(): Promise<void> {
    let raw: Buffer
    try {
      raw = await fs.readFile(this.indexFile)
    } catch {
      return
    }
    try {
      const data = JSON.parse(openBox(this.master, 'index', raw).toString()) as { files: Record_[]; folders: string[] }
      this.files = new Map(data.files.map((f) => [f.id, f]))
      this.emptyFolders = new Set(data.folders)
    } catch {
      // The index is only a cache. A sync rebuilds it.
    }
  }

  private changed(): Promise<void> {
    this.emit('change')
    this.saving = this.saving.catch(() => {}).then(async () => {
      const body = JSON.stringify({ files: [...this.files.values()], folders: [...this.emptyFolders] })
      const tmp = this.indexFile + '.tmp'
      await fs.writeFile(tmp, sealBox(this.master, 'index', Buffer.from(body)))
      await fs.rename(tmp, this.indexFile)
    })
    return this.saving
  }

  listFiles(): FileEntry[] {
    return [...this.files.values()].map(({ id, path, size, mtime, added }) => ({ id, path, size, mtime, added }))
  }

  listFolders(): string[] {
    const all = new Set(this.emptyFolders)
    for (const f of this.files.values()) for (const a of ancestors(f.path)) all.add(a)
    for (const f of [...all]) for (const a of ancestors(f)) all.add(a)
    return [...all].sort()
  }

  listTransfers(): Transfer[] {
    return [...this.jobs.values()].map((j) => ({ ...j.t }))
  }

  private taken = (p: string): boolean => {
    const key = p.toLowerCase()
    for (const f of this.files.values()) if (f.path.toLowerCase() === key) return true
    if (this.listFolders().some((f) => f.toLowerCase() === key)) return true
    for (const j of this.jobs.values())
      if (j.target?.toLowerCase() === key && (j.t.status === 'queued' || j.t.status === 'active')) return true
    return false
  }

  get busy(): boolean {
    return [...this.jobs.values()].some((j) => j.t.status === 'queued' || j.t.status === 'active')
  }

  private assertIdle(what: string): void {
    if (this.syncing) throw new Error(`Wait for the refresh to finish before you ${what}.`)
  }

  // ---- folders, move, delete ---------------------------------------------

  async createFolder(p: string): Promise<void> {
    this.assertIdle('create a folder')
    const folder = normalizePath(p)
    if (folder === '/') throw new Error('Enter a folder name')
    if (this.taken(folder)) throw new Error('That name is already used here')
    this.emptyFolders.add(folder)
    await this.changed()
  }

  /** Rename or move. The path is inside the encrypted manifest, so each file gets a new manifest. */
  async move(from: string, to: string, isFolder: boolean): Promise<void> {
    this.assertIdle('rename')
    const target = normalizePath(to)
    if (target === from) return
    if (target === '/') throw new Error('Enter a name')
    if (isFolder && isInside(target, from)) throw new Error('A folder cannot be moved into itself')
    if (this.taken(target) && target.toLowerCase() !== from.toLowerCase()) throw new Error('That name is already used here')
    const oldParent = parentOf(from)
    const moving = [...this.files.values()].filter((f) => (isFolder ? isInside(f.path, from) : f.path === from))
    try {
      for (const f of moving) {
        const { msg, ...manifest } = f
        const next: Manifest = { ...manifest, path: target + f.path.slice(from.length) }
        const newMsg = await this.putManifest(next, new AbortController().signal)
        this.files.set(f.id, { ...next, msg: newMsg })
        // If this fails the newer manifest still wins on the next sync.
        await this.transport.remove([msg]).catch(() => {})
      }
      if (isFolder) {
        for (const e of [...this.emptyFolders])
          if (e === from || isInside(e, from)) {
            this.emptyFolders.delete(e)
            this.emptyFolders.add(target + e.slice(from.length))
          }
      }
      if (oldParent !== '/') this.emptyFolders.add(oldParent)
    } finally {
      await this.changed()
    }
  }

  async remove(ids: string[], folders: string[]): Promise<void> {
    this.assertIdle('delete')
    const doomed = [...this.files.values()].filter((f) => ids.includes(f.id) || folders.some((d) => isInside(f.path, d)))
    try {
      for (const f of doomed) {
        // Manifest first: a half-finished delete must never leave a file that is listed but unreadable.
        await this.transport.remove([f.msg])
        this.files.delete(f.id)
        const parent = parentOf(f.path)
        if (parent !== '/' && !folders.some((d) => parent === d || isInside(parent, d))) this.emptyFolders.add(parent)
        await this.transport.remove(f.parts)
      }
      for (const e of [...this.emptyFolders]) if (folders.some((d) => e === d || isInside(e, d))) this.emptyFolders.delete(e)
    } finally {
      await this.changed()
    }
  }

  // ---- sync ----------------------------------------------------------------

  /** Rebuild the file list from the manifests in the account. */
  async sync(): Promise<{ files: number; unreadable: number }> {
    if (this.syncing) throw new Error('Already refreshing')
    if (this.busy) throw new Error('Wait for the current transfers to finish, then refresh.')
    this.syncing = true
    this.emit('change')
    try {
      const known = new Map([...this.files.values()].map((f) => [f.msg, f]))
      const found = new Map<string, Record_>()
      let unreadable = 0
      for await (const d of this.transport.list(PREFIX)) {
        if (!d.name.endsWith(MANIFEST_EXT)) continue
        let rec = known.get(d.id)
        if (!rec) {
          const data = await readAll(this.transport.download(d.id, 0, d.size, new AbortController().signal))
          try {
            rec = { ...openManifest(this.master, data), msg: d.id }
            rec.path = normalizePath(rec.path)
          } catch {
            unreadable++
            continue
          }
        }
        const other = found.get(rec.id)
        if (!other || other.msg < rec.msg) found.set(rec.id, rec)
      }
      this.files = found
      return { files: found.size, unreadable }
    } finally {
      this.syncing = false
      await this.changed()
    }
  }

  // ---- transfers -------------------------------------------------------------

  private enqueue(kind: Transfer['kind'], name: string, size: number, run: Job['run'], target?: string): void {
    const t: Transfer = { id: randomUUID(), kind, name, size, done: 0, speed: 0, status: 'queued' }
    this.jobs.set(t.id, { t, ctl: new AbortController(), run, target })
    this.pump()
  }

  private pump(): void {
    const active = [...this.jobs.values()].filter((j) => j.t.status === 'active').length
    const next = [...this.jobs.values()].filter((j) => j.t.status === 'queued').slice(0, PARALLEL - active)
    for (const job of next) {
      job.t.status = 'active'
      job.settled = this.execute(job)
    }
    this.emit('transfers')
  }

  private async execute(job: Job): Promise<void> {
    const { t } = job
    let last = 0
    const timer = setInterval(() => {
      const now = Math.max(0, t.done - last)
      t.speed = t.speed ? t.speed * 0.7 + now * 0.3 : now
      last = t.done
      this.emit('transfers')
    }, 1000)
    try {
      await job.run(job)
      t.done = t.size
      t.status = 'done'
    } catch (e) {
      t.status = job.ctl.signal.aborted ? 'cancelled' : 'error'
      if (t.status === 'error') t.error = message(e)
    } finally {
      clearInterval(timer)
      t.speed = 0
      this.pump()
    }
  }

  cancel(id: string): void {
    const job = this.jobs.get(id)
    if (!job) return
    if (job.t.status === 'queued') job.t.status = 'cancelled'
    job.ctl.abort(new Error('Cancelled'))
    this.emit('transfers')
  }

  retry(id: string): void {
    const job = this.jobs.get(id)
    if (!job || (job.t.status !== 'error' && job.t.status !== 'cancelled')) return
    job.ctl = new AbortController()
    Object.assign(job.t, { status: 'queued', done: 0, error: undefined })
    this.pump()
  }

  clearFinished(): void {
    for (const [id, j] of this.jobs) if (j.t.status !== 'queued' && j.t.status !== 'active') this.jobs.delete(id)
    this.emit('transfers')
  }

  /** Cancel everything and wait until partial uploads are cleaned up. */
  async stop(): Promise<void> {
    for (const id of this.jobs.keys()) this.cancel(id)
    await Promise.allSettled([...this.jobs.values()].map((j) => j.settled))
    await this.saving.catch(() => {})
  }

  async idle(): Promise<void> {
    while (this.busy) await Promise.all([...this.jobs.values()].map((j) => j.settled))
  }

  // ---- upload ------------------------------------------------------------------

  async uploadPaths(paths: string[], folder: string): Promise<void> {
    this.assertIdle('upload')
    const base = normalizePath(folder)
    for (const p of paths) {
      const st = await fs.stat(p)
      if (st.isDirectory()) await this.uploadFolder(p, uniquePath(join(base, path.basename(p)), this.taken))
      else if (st.isFile()) this.uploadFile(p, uniquePath(join(base, path.basename(p)), this.taken), st.size)
    }
  }

  private async uploadFolder(local: string, virtual: string): Promise<void> {
    this.emptyFolders.add(virtual)
    for (const e of await fs.readdir(local, { withFileTypes: true })) {
      if (e.name === '.DS_Store' || e.name === 'Thumbs.db' || e.name === 'desktop.ini') continue
      const l = path.join(local, e.name)
      if (e.isDirectory()) await this.uploadFolder(l, join(virtual, e.name))
      else if (e.isFile()) this.uploadFile(l, join(virtual, e.name), (await fs.stat(l)).size)
    }
    await this.changed()
  }

  private uploadFile(local: string, target: string, size: number): void {
    this.enqueue('upload', baseName(target), size, (job) => this.runUpload(job, local), target)
  }

  private async putManifest(m: Manifest, signal: AbortSignal): Promise<number> {
    const data = sealManifest(this.master, m)
    return this.transport.upload(`${PREFIX}${m.id}${MANIFEST_EXT}`, data.length, (async function* () { yield data })(), { signal })
  }

  private async runUpload(job: Job, local: string): Promise<void> {
    const { signal } = job.ctl
    const h = await fs.open(local, 'r')
    const uploaded: number[] = []
    try {
      const st = await h.stat()
      const size = (job.t.size = st.size)
      const id = randomBytes(16).toString('hex')
      const sp = this.segsPerPart
      const unchanged = async (): Promise<void> => {
        const now = await h.stat()
        if (now.size !== size || now.mtimeMs !== st.mtimeMs) throw new Error('The file changed while it was uploading. Try again.')
      }
      let before = 0
      for (let part = 0; part < partCount(size, sp); part++) {
        const length = partLength(size, part, sp)
        for (let attempt = 1; ; attempt++) {
          try {
            const body = this.encryptPart(h, id, size, part, sp)
            uploaded.push(await this.transport.upload(`${PREFIX}${id}.${part}`, length, body, {
              signal,
              onProgress: (sent) => { job.t.done = Math.min(size, before + sent) },
            }))
            break
          } catch (e) {
            if (signal.aborted || attempt >= ATTEMPTS) throw e
            await unchanged()
            await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt))
          }
        }
        await unchanged()
        before += length
      }
      signal.throwIfAborted()
      const m: Manifest = { v: 1, id, path: job.target!, size, mtime: Math.round(st.mtimeMs), added: Date.now(), sp, parts: uploaded }
      const msg = await this.putManifest(m, signal)
      this.files.set(id, { ...m, msg })
      await this.changed()
      this.emit('uploaded', job.target!, size)
    } catch (e) {
      // Do not leave unusable data behind in the account.
      if (uploaded.length) await this.transport.remove(uploaded).catch(() => {})
      throw e
    } finally {
      await h.close()
    }
  }

  private async *encryptPart(h: fs.FileHandle, id: string, size: number, part: number, sp: number): AsyncGenerator<Uint8Array> {
    const salt = randomBytes(SALT)
    const key = partKey(this.master, salt)
    yield salt
    const end = Math.min((part + 1) * sp, segmentCount(size))
    for (let seg = part * sp; seg < end; seg++) {
      const plain = Buffer.alloc(segmentLength(size, seg))
      for (let got = 0; got < plain.length; ) {
        const { bytesRead } = await h.read(plain, got, plain.length - got, seg * SEG + got)
        if (!bytesRead) throw new Error('The file got shorter while it was uploading. Try again.')
        got += bytesRead
      }
      yield sealSegment(key, id, size, seg, plain)
    }
  }

  // ---- download ----------------------------------------------------------------

  find(virtual: string): FileEntry | undefined {
    for (const f of this.files.values()) if (f.path === virtual) return f
    return undefined
  }

  /** Decrypted bytes [start, end) of a file. Only the segments that are needed are fetched. */
  async *read(id: string, start: number, end: number, signal: AbortSignal): AsyncGenerator<Buffer> {
    const f = this.files.get(id)
    if (!f) throw new Error('That file no longer exists')
    if (f.size === 0 || start >= end) return
    const last = Math.floor((end - 1) / SEG)
    for (let seg = Math.floor(start / SEG); seg <= last; ) {
      const part = Math.floor(seg / f.sp)
      const firstOfPart = part * f.sp
      const stop = Math.min(last, firstOfPart + f.sp - 1)
      const msg = f.parts[part]
      const salt = await readAll(this.transport.download(msg, 0, SALT, signal))
      if (salt.length !== SALT) throw new CryptoError('The stored file is incomplete')
      const key = partKey(this.master, salt)
      const from = SALT + (seg - firstOfPart) * (SEG + TAG)
      const length = (stop - seg) * (SEG + TAG) + segmentLength(f.size, stop) + TAG
      let pending: Uint8Array[] = []
      let have = 0
      for await (const chunk of this.transport.download(msg, from, length, signal)) {
        pending.push(chunk)
        have += chunk.length
        while (seg <= stop && have >= segmentLength(f.size, seg) + TAG) {
          const need = segmentLength(f.size, seg) + TAG
          const all = Buffer.concat(pending)
          const plain = openSegment(key, f.id, f.size, seg, all.subarray(0, need))
          const at = seg * SEG
          yield plain.subarray(Math.max(0, start - at), Math.min(plain.length, end - at))
          pending = [all.subarray(need)]
          have -= need
          seg++
        }
      }
      if (seg <= stop) throw new CryptoError('The stored file is incomplete')
    }
  }

  downloadTo(id: string, dest: string): void {
    const f = this.files.get(id)
    if (!f) throw new Error('That file no longer exists')
    this.enqueue('download', baseName(f.path), f.size, async (job) => {
      const { signal } = job.ctl
      await fs.mkdir(path.dirname(dest), { recursive: true })
      const tmp = `${dest}.${job.t.id.slice(0, 8)}.sgpart`
      const h = await fs.open(tmp, 'w')
      try {
        for (let failures = 0; job.t.done < f.size; ) {
          const resumeAt = job.t.done
          try {
            for await (const chunk of this.read(id, resumeAt, f.size, signal)) {
              await h.write(chunk, 0, chunk.length, job.t.done)
              job.t.done += chunk.length
            }
          } catch (e) {
            if (job.t.done > resumeAt) failures = 0
            if (signal.aborted || e instanceof CryptoError || ++failures >= ATTEMPTS) throw e
            await new Promise((r) => setTimeout(r, 1000 * 2 ** failures))
          }
        }
        await h.close()
        await fs.utimes(tmp, new Date(), new Date(f.mtime))
        await fs.rename(tmp, dest)
        job.t.savedTo = dest
      } catch (e) {
        await h.close().catch(() => {})
        await fs.rm(tmp, { force: true })
        throw e
      }
    })
  }

  /** Download several items into a local folder, keeping their folder structure and never overwriting. */
  async downloadInto(ids: string[], folders: string[], dir: string): Promise<void> {
    const used = new Set<string>()
    const claim = async (wanted: string): Promise<string> => {
      const { dir: d, name, ext } = path.parse(wanted)
      for (let n = 1; ; n++) {
        const c = n === 1 ? wanted : path.join(d, `${name} (${n})${ext}`)
        if (used.has(c.toLowerCase())) continue
        if (await fs.access(c).then(() => true, () => false)) continue
        used.add(c.toLowerCase())
        return c
      }
    }
    for (const folder of folders) {
      const root = await claim(path.join(dir, safeLocalName(baseName(folder))))
      await fs.mkdir(root, { recursive: true })
      for (const f of this.files.values())
        if (isInside(f.path, folder)) {
          const rel = f.path.slice(folder.length + 1).split('/').map(safeLocalName)
          this.downloadTo(f.id, await claim(path.join(root, ...rel)))
        }
    }
    for (const id of ids) {
      const f = this.files.get(id)
      if (f) this.downloadTo(id, await claim(path.join(dir, safeLocalName(baseName(f.path)))))
    }
  }
}
