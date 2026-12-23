import { promises as fs } from 'node:fs'
import { join } from 'node:path'

/** Where encrypted documents live. Telegram in the app, a plain folder in the tests. */
export interface Transport {
  upload(name: string, size: number, data: AsyncIterable<Uint8Array>, opts: { signal: AbortSignal; onProgress?: (sent: number) => void }): Promise<number>
  /** Bytes [offset, offset + length) of a document, in order, in chunks of any size. */
  download(id: number, offset: number, length: number, signal: AbortSignal): AsyncIterable<Uint8Array>
  remove(ids: number[]): Promise<void>
  /** Every document whose name starts with the prefix, newest first. */
  list(prefix: string): AsyncIterable<{ id: number; name: string; size: number }>
}

export class FolderTransport implements Transport {
  constructor(private dir: string, private delay = 0) {}

  private async names(): Promise<{ id: number; name: string }[]> {
    await fs.mkdir(this.dir, { recursive: true })
    return (await fs.readdir(this.dir))
      .map((f) => ({ id: Number(f.split('__')[0]), name: f.split('__')[1] ?? '' }))
      .sort((a, b) => b.id - a.id)
  }

  private lastId = 0
  async upload(name: string, size: number, data: AsyncIterable<Uint8Array>, { signal, onProgress }: { signal: AbortSignal; onProgress?: (n: number) => void }) {
    const highest = (await this.names())[0]?.id ?? 0
    const id = (this.lastId = Math.max(this.lastId, highest) + 1)
    const file = join(this.dir, `${id}__${name}`)
    const h = await fs.open(file, 'w')
    let sent = 0
    try {
      for await (const chunk of data) {
        signal.throwIfAborted()
        await h.write(chunk)
        if (this.delay) await new Promise((r) => setTimeout(r, this.delay))
        sent += chunk.length
        onProgress?.(sent)
      }
      if (sent !== size) throw new Error(`Expected ${size} bytes, got ${sent}`)
    } catch (e) {
      await h.close()
      await fs.rm(file, { force: true })
      throw e
    }
    await h.close()
    return id
  }

  async *download(id: number, offset: number, length: number, signal: AbortSignal) {
    const f = (await this.names()).find((x) => x.id === id)
    if (!f) throw new Error('The stored data is no longer in your account')
    const h = await fs.open(join(this.dir, `${f.id}__${f.name}`))
    try {
      for (let pos = offset; pos < offset + length; ) {
        signal.throwIfAborted()
        const buf = Buffer.alloc(Math.min(300_000, offset + length - pos))
        const { bytesRead } = await h.read(buf, 0, buf.length, pos)
        if (!bytesRead) return
        yield buf.subarray(0, bytesRead)
        pos += bytesRead
      }
    } finally {
      await h.close()
    }
  }

  async remove(ids: number[]) {
    for (const f of await this.names()) if (ids.includes(f.id)) await fs.rm(join(this.dir, `${f.id}__${f.name}`))
  }

  async *list(prefix: string) {
    for (const f of await this.names())
      if (f.name.startsWith(prefix)) yield { ...f, size: (await fs.stat(join(this.dir, `${f.id}__${f.name}`))).size }
  }
}
