/**
 * Vault encryption (format 1).
 *
 * A file is cut into 1 MiB segments, and segments are grouped into parts. Each part is one Telegram document:
 *
 *     salt (16) | segment ciphertext + tag (16) | segment ciphertext + tag (16) | ...
 *
 * Every part has its own key, derived from the master key and a fresh random salt, so a retried upload never
 * reuses a key and nonce. The nonce is the segment number. The file id, total size and segment number are
 * authenticated with every segment, so segments cannot be reordered, dropped, truncated or moved between files.
 */
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto'

export const SEG = 1024 * 1024
export const TAG = 16
export const SALT = 16
export const SEGS_PER_PART = 512

export class CryptoError extends Error {}

export interface Manifest {
  v: 1
  id: string
  path: string
  size: number
  mtime: number
  added: number
  /** Segments per part, recorded so it can change in a later version. */
  sp: number
  parts: number[]
}

const derive = (key: Buffer, salt: Uint8Array, info: string): Buffer =>
  Buffer.from(hkdfSync('sha256', key, salt, `stashgram/v1/${info}`, 32))

export const partKey = (master: Buffer, salt: Uint8Array): Buffer => derive(master, salt, 'part')

export const segmentCount = (size: number): number => Math.max(1, Math.ceil(size / SEG))
export const partCount = (size: number, sp: number): number => Math.ceil(segmentCount(size) / sp)
/** Plaintext length of one segment. */
export const segmentLength = (size: number, seg: number): number => Math.min(SEG, size - seg * SEG)
/** Encrypted byte length of one part. */
export function partLength(size: number, part: number, sp: number): number {
  const first = part * sp
  const last = Math.min(first + sp, segmentCount(size))
  return SALT + Math.min(size, last * SEG) - first * SEG + (last - first) * TAG
}

function nonce(seg: number): Buffer {
  const n = Buffer.alloc(12)
  n.writeBigUInt64BE(BigInt(seg), 4)
  return n
}

const aad = (id: string, size: number, seg: number): Buffer => Buffer.from(`sg1|${id}|${size}|${seg}`)

export function sealSegment(key: Buffer, id: string, size: number, seg: number, plain: Uint8Array): Buffer {
  const c = createCipheriv('aes-256-gcm', key, nonce(seg))
  c.setAAD(aad(id, size, seg))
  return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()])
}

export function openSegment(key: Buffer, id: string, size: number, seg: number, data: Buffer): Buffer {
  if (data.length !== segmentLength(size, seg) + TAG) throw new CryptoError('The stored file is incomplete')
  const d = createDecipheriv('aes-256-gcm', key, nonce(seg))
  d.setAAD(aad(id, size, seg))
  d.setAuthTag(data.subarray(data.length - TAG))
  try {
    return Buffer.concat([d.update(data.subarray(0, data.length - TAG)), d.final()])
  } catch {
    throw new CryptoError('The stored file is damaged or was encrypted with a different key')
  }
}

const BOX = Buffer.from('SGB1')

/** Encrypt a small payload, such as a manifest or the local index. */
export function sealBox(master: Buffer, purpose: string, plain: Uint8Array): Buffer {
  const salt = randomBytes(SALT)
  const c = createCipheriv('aes-256-gcm', derive(master, salt, purpose), Buffer.alloc(12))
  c.setAAD(BOX)
  return Buffer.concat([BOX, salt, c.update(plain), c.final(), c.getAuthTag()])
}

export function openBox(master: Buffer, purpose: string, data: Buffer): Buffer {
  if (data.length < 4 + SALT + TAG || !data.subarray(0, 4).equals(BOX)) throw new CryptoError('Not a Stashgram record')
  const d = createDecipheriv('aes-256-gcm', derive(master, data.subarray(4, 4 + SALT), purpose), Buffer.alloc(12))
  d.setAAD(BOX)
  d.setAuthTag(data.subarray(data.length - TAG))
  try {
    return Buffer.concat([d.update(data.subarray(4 + SALT, data.length - TAG)), d.final()])
  } catch {
    throw new CryptoError('Wrong recovery key, or the record is damaged')
  }
}

export const sealManifest = (master: Buffer, m: Manifest): Buffer =>
  sealBox(master, 'manifest', Buffer.from(JSON.stringify(m)))

export function openManifest(master: Buffer, data: Buffer): Manifest {
  const m = JSON.parse(openBox(master, 'manifest', data).toString()) as Manifest
  if (m.v !== 1) throw new CryptoError('This file was saved by a newer version of Stashgram')
  return m
}

/* Recovery key: the master key plus a 3 byte checksum, as Crockford base32 (no I, L, O or U). */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const checksum = (key: Buffer): Buffer => createHash('sha256').update('stashgram-recovery').update(key).digest().subarray(0, 3)

export function toRecoveryKey(master: Buffer): string {
  let bits = 0n
  const all = Buffer.concat([master, checksum(master)])
  for (const b of all) bits = (bits << 8n) | BigInt(b)
  let s = ''
  for (let i = 0; i < 56; i++, bits >>= 5n) s = ALPHABET[Number(bits & 31n)] + s
  return s.match(/.{4}/g)!.join('-')
}

export function fromRecoveryKey(text: string): Buffer {
  const s = text.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  if (s.length !== 56) throw new CryptoError(`A recovery key has 56 characters. This one has ${s.length}.`)
  let bits = 0n
  for (const ch of s) {
    const v = ALPHABET.indexOf(ch)
    if (v < 0) throw new CryptoError(`"${ch}" is never used in a recovery key. Check for a typo.`)
    bits = (bits << 5n) | BigInt(v)
  }
  const all = Buffer.from(bits.toString(16).padStart(70, '0'), 'hex')
  const key = all.subarray(0, 32)
  if (!checksum(key).equals(all.subarray(32))) throw new CryptoError('That recovery key has a typo in it.')
  return Buffer.from(key)
}
