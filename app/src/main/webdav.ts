/** A read-only WebDAV server on this computer only, so the vault can appear as a drive without installing a driver. */
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { FileEntry } from '../shared/types'
import { baseName, join, parentOf } from '../shared/paths'

export interface DavSource {
  listFiles(): FileEntry[]
  listFolders(): string[]
  find(path: string): FileEntry | undefined
  read(id: string, start: number, end: number, signal: AbortSignal): AsyncIterable<Uint8Array>
}

const xml = (s: string): string => s.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`)

export function parseRange(header: string | undefined, size: number): { start: number; end: number } | 'bad' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '')
  if (!m || (!m[1] && !m[2])) return null
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
  const end = m[1] && m[2] ? Math.min(size, Number(m[2]) + 1) : size
  return start >= end ? 'bad' : { start, end }
}

export class DavServer {
  private server: Server | null = null
  /** Other programs on this computer cannot guess the address. */
  readonly secret = randomBytes(16).toString('hex')
  port = 0

  constructor(private source: DavSource) {}

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch(() => {
        if (res.headersSent) res.destroy()
        else res.writeHead(500).end()
      })
    })
    await new Promise<void>((ok, fail) => this.server!.once('error', fail).listen(0, '127.0.0.1', ok))
    this.port = (this.server.address() as AddressInfo).port
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections()
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()))
    this.server = null
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Refuse other host names, so a web page cannot reach this server through DNS tricks.
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(req.headers.host ?? '')) return void res.writeHead(403).end()
    if (req.method === 'OPTIONS')
      return void res.writeHead(200, { DAV: '1', Allow: 'OPTIONS, GET, HEAD, PROPFIND', 'MS-Author-Via': 'DAV', 'Content-Length': 0 }).end()

    let url: string
    try {
      url = decodeURIComponent((req.url ?? '/').split('?')[0]).replace(/\/+$/, '')
    } catch {
      return void res.writeHead(400).end()
    }
    const root = '/' + this.secret
    if (url !== root && !url.startsWith(root + '/')) return void res.writeHead(404).end()
    const path = url.slice(root.length) || '/'
    const file = this.source.find(path)
    const folders = this.source.listFolders()
    if (!file && path !== '/' && !folders.includes(path)) return void res.writeHead(404).end()

    if (req.method === 'PROPFIND') {
      req.resume()
      const items: string[] = [file ? this.describe(path, file) : this.describe(path)]
      if (!file && req.headers.depth !== '0') {
        for (const f of folders) if (parentOf(f) === path) items.push(this.describe(f))
        for (const f of this.source.listFiles()) if (parentOf(f.path) === path) items.push(this.describe(f.path, f))
      }
      const body = `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${items.join('')}</D:multistatus>`
      return void res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8', 'Content-Length': Buffer.byteLength(body) }).end(body)
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(403).end()
    if (!file) return void res.writeHead(405).end()

    const range = parseRange(req.headers.range, file.size)
    if (range === 'bad') return void res.writeHead(416, { 'Content-Range': `bytes */${file.size}` }).end()
    const { start, end } = range ?? { start: 0, end: file.size }
    res.writeHead(range ? 206 : 200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': end - start,
      'Accept-Ranges': 'bytes',
      'Last-Modified': new Date(file.mtime).toUTCString(),
      ETag: `"${file.id}"`,
      ...(range && { 'Content-Range': `bytes ${start}-${end - 1}/${file.size}` }),
    })
    if (req.method === 'HEAD') return void res.end()
    const ctl = new AbortController()
    res.on('close', () => ctl.abort(new Error('Closed')))
    // pipeline handles slow readers and closes the source when the reader goes away
    await pipeline(Readable.from(this.source.read(file.id, start, end, ctl.signal)), res).catch(() => res.destroy())
  }

  private describe(path: string, f?: FileEntry): string {
    const href = join('/' + this.secret, path === '/' ? '' : path.slice(1)).split('/').map(encodeURIComponent).join('/') + (f || path === '/' ? '' : '/')
    const when = new Date(f?.mtime ?? Date.now())
    return `<D:response><D:href>${xml(href)}</D:href><D:propstat><D:prop><D:displayname>${xml(path === '/' ? 'Stashgram' : baseName(path))}</D:displayname>` +
      `<D:creationdate>${when.toISOString()}</D:creationdate><D:getlastmodified>${when.toUTCString()}</D:getlastmodified>` +
      (f
        ? `<D:resourcetype/><D:getcontentlength>${f.size}</D:getcontentlength><D:getcontenttype>application/octet-stream</D:getcontenttype><D:getetag>"${f.id}"</D:getetag>`
        : '<D:resourcetype><D:collection/></D:resourcetype>') +
      '</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>'
  }
}
