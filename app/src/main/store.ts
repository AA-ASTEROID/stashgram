import { safeStorage } from 'electron'
import { readFile, rename, writeFile } from 'node:fs/promises'

interface Secrets {
  apiId?: number
  apiHash?: string
  session?: string
  accountId?: number
  masterKey?: string
  recoverySaved?: boolean
  guideSeen?: boolean
  botToken?: string
  botChatId?: string
  botEnabled?: boolean
}

/** Settings and secrets, encrypted by the operating system (DPAPI on Windows, Keychain on macOS). */
export class Store {
  private writing: Promise<void> = Promise.resolve()
  private constructor(private file: string, private data: Secrets) {}

  static async open(file: string): Promise<Store> {
    let raw: Buffer
    try {
      raw = await readFile(file)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return new Store(file, {}) // first run
      throw e
    }
    // Do not start fresh when this fails: that would overwrite the only local copy of the vault key.
    return new Store(file, JSON.parse((await safeStorage.decryptStringAsync(raw)).result) as Secrets)
  }

  get<K extends keyof Secrets>(k: K): Secrets[K] {
    return this.data[k]
  }

  /** Resolves once the change is safely on disk. */
  set(patch: Secrets): Promise<void> {
    this.writing = this.writing.catch(() => {}).then(async () => {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('Secure storage is not available on this computer, so your key cannot be saved safely.')
      const next = { ...this.data, ...patch }
      const tmp = this.file + '.tmp'
      await writeFile(tmp, await safeStorage.encryptStringAsync(JSON.stringify(next)), { mode: 0o600 })
      await rename(tmp, this.file)
      this.data = next
    })
    return this.writing
  }
}
