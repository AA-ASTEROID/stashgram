import { readFile } from 'node:fs/promises'
import { arch, type as osType } from 'node:os'
import { ReadableStream } from 'node:stream/web'
import { InputMedia, MemoryStorage, SentCode, TelegramClient, type User, tl } from '@mtcute/node'
import { NodeCryptoProvider } from '@mtcute/node/utils.js'
import { initSync, SIMD_AVAILABLE } from '@mtcute/wasm'
import simdWasm from '@mtcute/wasm/mtcute-simd.wasm?asset'
import plainWasm from '@mtcute/wasm/mtcute.wasm?asset'
import type { LoginStep } from '../shared/types'
import type { Transport } from './transport'

class BundledCrypto extends NodeCryptoProvider {
  async initialize(): Promise<void> {
    initSync(await readFile(SIMD_AVAILABLE ? simdWasm : plainWasm))
  }
}

const CHUNK = 512 * 1024
const PARALLEL_CHUNKS = 6

const FRIENDLY: Record<string, string> = {
  API_ID_INVALID: 'Telegram does not recognise that API ID and hash. Check both values.',
  PHONE_NUMBER_INVALID: 'That phone number is not valid. Include the country code, for example +44.',
  PHONE_NUMBER_BANNED: 'Telegram has banned that phone number.',
  PHONE_NUMBER_UNOCCUPIED: 'There is no Telegram account for that number.',
  PHONE_NUMBER_FLOOD: 'Too many attempts with that number. Try again later.',
  PHONE_CODE_INVALID: 'That code is not right. Check it and try again.',
  PHONE_CODE_EMPTY: 'Enter the code Telegram sent you.',
  PHONE_CODE_EXPIRED: 'That code has expired. Request a new one.',
  PASSWORD_HASH_INVALID: 'That password is not right. Try again.',
}

/** Turn Telegram's error codes into something a person can act on. */
export function explain(e: unknown): Error {
  if (tl.RpcError.is(e)) {
    const wait = /^(?:FLOOD_WAIT|FLOOD_PREMIUM_WAIT)_(\d+|%d)/.exec(e.text)
    if (wait) {
      const s = Number(wait[1]) || Number((e as unknown as { seconds?: number }).seconds) || 0
      return new Error(`Telegram asked for a pause. Try again ${s ? `in ${s > 90 ? `${Math.ceil(s / 60)} minutes` : `${s} seconds`}` : 'later'}.`)
    }
    return new Error(FRIENDLY[e.text] ?? `Telegram returned an error: ${e.text}`)
  }
  return e instanceof Error ? e : new Error(String(e))
}

const SESSION_GONE = ['AUTH_KEY_UNREGISTERED', 'SESSION_REVOKED', 'SESSION_EXPIRED', 'USER_DEACTIVATED', 'AUTH_KEY_INVALID']
export const isSessionGone = (e: unknown): boolean => tl.RpcError.is(e) && SESSION_GONE.includes(e.text)

export class Telegram implements Transport {
  readonly client: TelegramClient
  private pending: { phone: string; hash: string } | null = null
  private locations = new Map<number, { location: tl.RawInputDocumentFileLocation; dcId: number }>()

  constructor(apiId: number, apiHash: string, version: string) {
    this.client = new TelegramClient({
      apiId,
      apiHash,
      storage: new MemoryStorage(),
      crypto: new BundledCrypto(),
      updates: false,
      disableUpdates: true,
      logLevel: 1,
      initConnectionOptions: { deviceModel: 'Stashgram', systemVersion: `${osType()} ${arch()}`, appVersion: version },
    })
    this.client.onError.add((e) => console.error('telegram:', e.message))
  }

  // ---- account ---------------------------------------------------------

  async restore(session: string): Promise<User> {
    await this.client.importSession(session, true)
    await this.client.connect()
    return this.client.getMe()
  }

  async sendCode(phone: string): Promise<LoginStep> {
    try {
      const r = await this.client.sendCode({ phone })
      if (!(r instanceof SentCode)) return { next: 'done' }
      this.pending = { phone, hash: r.phoneCodeHash }
      const via = { app: 'the Telegram app on your other devices', sms: 'SMS', call: 'a phone call', email: 'email', fragment: 'Fragment' }
      return { next: 'code', via: via[r.type as keyof typeof via] ?? 'Telegram' }
    } catch (e) {
      throw explain(e)
    }
  }

  async submitCode(code: string): Promise<LoginStep> {
    if (!this.pending) throw new Error('Request a new code first.')
    try {
      await this.client.signIn({ phone: this.pending.phone, phoneCodeHash: this.pending.hash, phoneCode: code.replace(/\D/g, '') })
      return { next: 'done' }
    } catch (e) {
      if (tl.RpcError.is(e, 'SESSION_PASSWORD_NEEDED')) {
        const hint = await this.client.getPasswordHint().catch(() => null)
        return { next: 'password', hint }
      }
      throw explain(e)
    }
  }

  async submitPassword(password: string): Promise<LoginStep> {
    try {
      await this.client.checkPassword(password)
      return { next: 'done' }
    } catch (e) {
      throw explain(e)
    }
  }

  // ---- transport ---------------------------------------------------------

  async upload(name: string, size: number, data: AsyncIterable<Uint8Array>, { signal, onProgress }: { signal: AbortSignal; onProgress?: (n: number) => void }): Promise<number> {
    try {
      const file = await this.client.uploadFile({
        file: ReadableStream.from(data) as unknown as globalThis.ReadableStream<Uint8Array>,
        fileName: name,
        fileSize: size,
        fileMime: 'application/octet-stream',
        partSize: 512,
        abortSignal: signal,
        progressCallback: (sent) => onProgress?.(sent),
      })
      signal.throwIfAborted()
      const msg = await this.client.sendMedia('me', InputMedia.document(file, { fileName: name, fileMime: 'application/octet-stream' }), { silent: true })
      return msg.id
    } catch (e) {
      throw signal.aborted ? signal.reason : explain(e)
    }
  }

  private async locate(id: number, fresh = false): Promise<{ location: tl.RawInputDocumentFileLocation; dcId: number }> {
    const cached = this.locations.get(id)
    if (cached && !fresh) return cached
    const [msg] = await this.client.getMessages('me', [id])
    const media = msg?.media
    if (media?.type !== 'document') throw new Error('The stored data is no longer in your Saved Messages')
    const raw = media.raw
    const found = {
      location: { _: 'inputDocumentFileLocation', id: raw.id, accessHash: raw.accessHash, fileReference: raw.fileReference, thumbSize: '' } as tl.RawInputDocumentFileLocation,
      dcId: raw.dcId,
    }
    this.locations.set(id, found)
    return found
  }

  private async chunk(id: number, offset: number, limit: number, signal: AbortSignal): Promise<Uint8Array> {
    let at = await this.locate(id)
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await this.client.call(
          { _: 'upload.getFile', location: at.location, offset, limit },
          { dcId: at.dcId, kind: 'download', abortSignal: signal, floodSleepThreshold: 60_000 },
        )
        if (r._ !== 'upload.file') throw new Error('Telegram sent the file in a form this app cannot read')
        return r.bytes
      } catch (e) {
        if (signal.aborted) throw signal.reason
        if (attempt < 3 && tl.RpcError.is(e)) {
          if (e.text.startsWith('FILE_REFERENCE_')) {
            at = await this.locate(id, true)
            continue
          }
          if (e.is('FILE_MIGRATE_%d')) {
            at = { ...at, dcId: e.newDc }
            this.locations.set(id, at)
            continue
          }
        }
        throw explain(e)
      }
    }
  }

  /** Telegram only serves aligned blocks, so fetch the blocks around the range and trim. */
  async *download(id: number, offset: number, length: number, signal: AbortSignal): AsyncGenerator<Uint8Array> {
    const end = offset + length
    const block = length <= 4096 && Math.floor(offset / 4096) === Math.floor((end - 1) / 4096) ? 4096 : CHUNK
    let next = Math.floor(offset / block) * block
    const window: { at: number; data: Promise<Uint8Array> }[] = []
    try {
      while (true) {
        while (window.length < PARALLEL_CHUNKS && next < end) {
          const data = this.chunk(id, next, block, signal)
          data.catch(() => {}) // reported when it is awaited below
          window.push({ at: next, data })
          next += block
        }
        const head = window.shift()
        if (!head) return
        const bytes = await head.data
        const from = Math.max(0, offset - head.at)
        const to = Math.min(bytes.length, end - head.at)
        if (to > from) yield bytes.subarray(from, to)
        if (bytes.length < block) return
      }
    } finally {
      await Promise.allSettled(window.map((w) => w.data))
    }
  }

  async remove(ids: number[]): Promise<void> {
    try {
      for (let i = 0; i < ids.length; i += 100) await this.client.deleteMessagesById('me', ids.slice(i, i + 100))
    } catch (e) {
      throw explain(e)
    }
    for (const id of ids) this.locations.delete(id)
  }

  async *list(prefix: string): AsyncGenerator<{ id: number; name: string; size: number }> {
    try {
      for await (const msg of this.client.iterSearchMessages({ chatId: 'me', filter: { _: 'inputMessagesFilterDocument' } })) {
        if (msg.media?.type !== 'document') continue
        const name = msg.media.fileName ?? ''
        if (name.startsWith(prefix)) yield { id: msg.id, name, size: msg.media.fileSize ?? 0 }
      }
    } catch (e) {
      throw explain(e)
    }
  }
}
