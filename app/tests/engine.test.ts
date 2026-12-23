import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fromRecoveryKey, openSegment, partKey, sealSegment, SEG, toRecoveryKey } from '../src/main/crypto'
import { Engine, findManifest, keyOpens } from '../src/main/engine'
import { FolderTransport } from '../src/main/transport'
import { DavServer } from '../src/main/webdav'
import { normalizePath, safeLocalName, uniquePath } from '../src/shared/paths'

let dir: string
let cloud: FolderTransport
let engine: Engine
const key: Buffer = randomBytes(32)
const make = (k: Buffer = key, name = 'index.bin') => new Engine(cloud, k, path.join(dir, name), 2) // 2 MiB parts
const cloudFiles = async () => (await fs.readdir(path.join(dir, 'cloud')).catch(() => [])) as string[]
const local = async (name: string, data: Uint8Array) => {
  const p = path.join(dir, name)
  await fs.mkdir(path.dirname(p), { recursive: true })
  await fs.writeFile(p, data)
  return p
}
const read = async (id: string, a: number, b: number) => {
  const out: Buffer[] = []
  for await (const c of engine.read(id, a, b, new AbortController().signal)) out.push(c)
  return Buffer.concat(out)
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(tmpdir(), 'sgtest-'))
  cloud = new FolderTransport(path.join(dir, 'cloud'))
  engine = make()
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

describe('round trip', () => {
  it.each([0, 1, SEG - 1, SEG, SEG + 1, 2 * SEG, 2 * SEG + 1, 5 * SEG + 12345])('%i bytes', async (size) => {
    const data = randomBytes(size)
    await engine.uploadPaths([await local('a.bin', data)], '/')
    await engine.idle()
    expect(engine.listTransfers()[0]).toMatchObject({ status: 'done' })
    await engine.downloadInto([engine.find('/a.bin')!.id], [], path.join(dir, 'out'))
    await engine.idle()
    expect((await fs.readFile(path.join(dir, 'out', 'a.bin'))).equals(data)).toBe(true)
    expect(await fs.readdir(path.join(dir, 'out'))).toEqual(['a.bin'])
  })

  it('reads arbitrary ranges', async () => {
    const data = randomBytes(5 * SEG + 77)
    await engine.uploadPaths([await local('a.bin', data)], '/')
    await engine.idle()
    const id = engine.find('/a.bin')!.id
    for (const [a, b] of [[0, 1], [SEG - 1, SEG + 1], [2 * SEG - 5, 2 * SEG + 5], [100, 5 * SEG], [5 * SEG + 70, 5 * SEG + 77]])
      expect((await read(id, a, b)).equals(data.subarray(a, b))).toBe(true)
  })
})

describe('privacy and tampering', () => {
  it('shows no names or contents in the cloud', async () => {
    await engine.uploadPaths([await local('secret-plan.txt', Buffer.from('the eagle has landed'))], '/')
    await engine.idle()
    for (const f of await cloudFiles()) {
      expect(f).not.toContain('secret')
      const raw = (await fs.readFile(path.join(dir, 'cloud', f))).toString('latin1')
      expect(raw).not.toContain('secret')
      expect(raw).not.toContain('eagle')
    }
    expect((await fs.readFile(path.join(dir, 'index.bin'))).toString('latin1')).not.toContain('secret')
  })

  it('rejects a changed, truncated or reordered file', async () => {
    const k = partKey(key, randomBytes(16))
    const size = 2 * SEG
    const s0 = sealSegment(k, 'id', size, 0, randomBytes(SEG))
    expect(() => openSegment(k, 'id', size, 1, s0)).toThrow(/damaged/)
    expect(() => openSegment(k, 'other', size, 0, s0)).toThrow(/damaged/)
    expect(() => openSegment(k, "id", size, 0, Buffer.from(s0.subarray(1)))).toThrow(/incomplete/)
    s0[10] ^= 1
    expect(() => openSegment(k, 'id', size, 0, s0)).toThrow(/damaged/)
  })

  it('leaves no local file when the stored data is damaged', async () => {
    await engine.uploadPaths([await local('a.bin', randomBytes(3 * SEG))], '/')
    await engine.idle()
    const victim: string = (await cloudFiles()).find((f) => f.endsWith('.1'))!
    const raw: Buffer = await fs.readFile(path.join(dir, "cloud", victim))
    raw[500] ^= 1
    await fs.writeFile(path.join(dir, 'cloud', victim), raw)
    await engine.downloadInto([engine.find('/a.bin')!.id], [], path.join(dir, 'out'))
    await engine.idle()
    expect(engine.listTransfers()[1]).toMatchObject({ status: 'error' })
    expect(await fs.readdir(path.join(dir, 'out'))).toEqual([])
  })
})

describe('library', () => {
  it('rebuilds everything on another computer from the key alone', async () => {
    await local('trip/day 1/a.txt', Buffer.from('A'))
    await local('trip/b.txt', Buffer.from('B'))
    await engine.uploadPaths([path.join(dir, 'trip')], '/photos')
    await engine.idle()
    const other = make(fromRecoveryKey(toRecoveryKey(key)), 'other.bin')
    expect(await other.sync()).toEqual({ files: 2, unreadable: 0 })
    expect(other.listFiles().map((f) => f.path).sort()).toEqual(['/photos/trip/b.txt', '/photos/trip/day 1/a.txt'])
    expect(other.listFolders()).toEqual(['/photos', '/photos/trip', '/photos/trip/day 1'])
  })

  it('detects the wrong key', async () => {
    await engine.uploadPaths([await local('a.txt', Buffer.from('A'))], '/')
    await engine.idle()
    const m = (await findManifest(cloud))!
    expect(await keyOpens(cloud, key, m)).toBe(true)
    expect(await keyOpens(cloud, randomBytes(32), m)).toBe(false)
    expect(await make(randomBytes(32), 'x.bin').sync()).toEqual({ files: 0, unreadable: 1 })
  })

  it('reloads the saved index', async () => {
    await engine.uploadPaths([await local('a.txt', Buffer.from('A'))], '/')
    await engine.idle()
    await engine.createFolder('/empty')
    const again = make()
    await again.load()
    expect(again.find('/a.txt')).toBeTruthy()
    expect(again.listFolders()).toEqual(['/empty'])
  })

  it('renames a folder, and the change survives a sync', async () => {
    await local('d/a.txt', Buffer.from('A'))
    await engine.uploadPaths([path.join(dir, 'd')], '/')
    await engine.idle()
    await engine.move('/d', '/e', true)
    await engine.sync()
    expect(engine.listFiles().map((f) => f.path)).toEqual(['/e/a.txt'])
    expect(engine.listFolders()).toEqual(['/e'])
    expect(await cloudFiles()).toHaveLength(2)
    await expect(engine.move('/e', '/e/f', true)).rejects.toThrow(/into itself/)
  })

  it('never overwrites: a second upload gets a new name', async () => {
    const p = await local('a.txt', Buffer.from('A'))
    await engine.uploadPaths([p], '/')
    await engine.uploadPaths([p], '/')
    await engine.idle()
    expect(engine.listFiles().map((f) => f.path).sort()).toEqual(['/a (2).txt', '/a.txt'])
  })

  it('deletes everything it stored', async () => {
    await local('d/a.bin', randomBytes(5 * SEG))
    await engine.uploadPaths([path.join(dir, 'd')], '/')
    await engine.idle()
    await engine.remove([], ['/d'])
    expect(await cloudFiles()).toEqual([])
    expect(engine.listFolders()).toEqual([])
  })

  it('cleans up after a cancelled upload, and can retry it', async () => {
    cloud = new FolderTransport(path.join(dir, 'cloud'), 15)
    engine = make()
    await engine.uploadPaths([await local('a.bin', randomBytes(12 * SEG))], '/')
    while (!(await cloudFiles()).some((f) => f.endsWith('.1'))) await new Promise((r) => setTimeout(r, 5))
    const id = engine.listTransfers()[0].id
    engine.cancel(id)
    await engine.idle()
    expect(engine.listTransfers()[0].status).toBe('cancelled')
    expect(await cloudFiles()).toEqual([])
    engine.retry(id)
    await engine.idle()
    expect(engine.listTransfers()[0].status).toBe('done')
  })

  it('recovers when the connection drops during a transfer', async () => {
    const up = cloud.upload.bind(cloud)
    const down = cloud.download.bind(cloud)
    let upFails = 1
    let downFails = 1
    cloud.upload = async (n, s, d, o) => {
      if (n.endsWith('.0') && upFails-- > 0) throw new Error('offline')
      return up(n, s, d, o)
    }
    cloud.download = async function* (id, o, l, s) {
      let sent = 0
      for await (const c of down(id, o, l, s)) {
        if (l > SEG && (sent += c.length) > 1.5 * SEG && downFails-- > 0) throw new Error('offline')
        yield c
      }
    }
    const data = randomBytes(3 * SEG)
    await engine.uploadPaths([await local('a.bin', data)], '/')
    await engine.idle()
    await engine.downloadInto([engine.find('/a.bin')!.id], [], path.join(dir, 'out'))
    await engine.idle()
    expect(downFails).toBeLessThan(1)
    expect((await fs.readFile(path.join(dir, 'out', 'a.bin'))).equals(data)).toBe(true)
  }, 15_000)
})

describe('recovery key', () => {
  it('survives sloppy typing and catches typos', () => {
    const text = toRecoveryKey(key)
    expect(text).toMatch(/^([0-9A-Z]{4}-){13}[0-9A-Z]{4}$/)
    expect(fromRecoveryKey(` ${text.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o').replaceAll('1', 'l')} `).equals(key)).toBe(true)
    const typo = (text[0] === '2' ? '3' : '2') + text.slice(1)
    expect(() => fromRecoveryKey(typo)).toThrow(/typo/)
    expect(() => fromRecoveryKey('abc')).toThrow(/56/)
  })
})

describe('paths', () => {
  it('normalises and protects', () => {
    expect(normalizePath('a\\b//c/')).toBe('/a/b/c')
    expect(() => normalizePath('/a/../b')).toThrow()
    expect(safeLocalName('CON.txt')).toBe('_CON.txt')
    expect(safeLocalName('a:b?.txt. ')).toBe('a_b_.txt')
    expect(uniquePath('/x/.env', (p) => p === '/x/.env')).toBe('/x/.env (2)')
  })
})

describe('drive server', () => {
  it('lists folders, serves ranges and refuses strangers', async () => {
    const data = randomBytes(3 * SEG)
    await engine.uploadPaths([await local('my film & co.bin', data)], '/été')
    await engine.idle()
    const dav = new DavServer(engine)
    await dav.start()
    const base = `http://127.0.0.1:${dav.port}`
    const root = `${base}/${dav.secret}`
    try {
      const list = await fetch(`${root}/${encodeURIComponent('été')}`, { method: 'PROPFIND', headers: { Depth: '1' } })
      expect(list.status).toBe(207)
      expect(await list.text()).toContain('my film &#38; co.bin')
      const url = `${root}/${encodeURIComponent('été')}/${encodeURIComponent('my film & co.bin')}`
      const part = await fetch(url, { headers: { Range: `bytes=${SEG - 2}-${SEG + 1}` } })
      expect(part.status).toBe(206)
      expect(Buffer.from(await part.arrayBuffer()).equals(data.subarray(SEG - 2, SEG + 2))).toBe(true)
      expect(Buffer.from(await (await fetch(url)).arrayBuffer()).equals(data)).toBe(true)
      expect((await fetch(`${base}/guess/`, { method: 'PROPFIND' })).status).toBe(404)
      expect((await fetch(url, { method: 'PUT', body: 'x' })).status).toBe(403)
    } finally {
      await dav.stop()
    }
  })
})
