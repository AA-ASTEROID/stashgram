import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, rmdirSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { DavServer, type DavSource } from './webdav'

const run = promisify(execFile)
const netExe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'net.exe')

/** Shows the vault as a read-only drive, using the WebDAV client built into Windows and macOS. */
export class Drive {
  private server: DavServer | null = null
  location: string | null = null

  async mount(source: DavSource): Promise<void> {
    if (this.location) return
    const server = new DavServer(source)
    await server.start()
    try {
      if (process.platform === 'win32') {
        const letter = [...'RSTUVWXYZQPONMLKJIHGFE'].find((l) => !existsSync(`${l}:\\`))
        if (!letter) throw new Error('There is no free drive letter.')
        try {
          await run(netExe, ['use', `${letter}:`, `http://127.0.0.1:${server.port}/${server.secret}`, '/persistent:no'], { timeout: 60_000, windowsHide: true })
        } catch (e) {
          throw new Error(
            'Windows could not connect the drive. Its "WebClient" service may be turned off or missing. ' +
              `You can still download files normally. (${((e as { stderr?: string }).stderr ?? '').replace(/\s+/g, ' ').trim() || 'no details'})`,
          )
        }
        this.location = `${letter}:\\`
      } else if (process.platform === 'darwin') {
        const dir = path.join(homedir(), 'Stashgram Drive')
        mkdirSync(dir, { recursive: true })
        try {
          await run('/sbin/mount_webdav', ['-S', '-v', 'Stashgram', `http://127.0.0.1:${server.port}/${server.secret}/`, dir], { timeout: 60_000 })
        } catch (e) {
          throw new Error(`macOS could not connect the drive. (${((e as { stderr?: string }).stderr ?? '').trim() || 'no details'})`)
        }
        this.location = dir
      } else throw new Error('The drive works on Windows and macOS only.')
      this.server = server
    } catch (e) {
      await server.stop()
      throw e
    }
  }

  async unmount(): Promise<void> {
    if (!this.location) return
    try {
      if (process.platform === 'win32') await run(netExe, ['use', this.location.slice(0, 2), '/delete', '/y'], { timeout: 30_000, windowsHide: true })
      else {
        await run('/sbin/umount', [this.location], { timeout: 30_000 })
        rmdirSync(this.location)
      }
    } catch {
      throw new Error('The drive is in use. Close any files or windows that are open on it, then try again.')
    }
    this.location = null
    await this.server?.stop()
    this.server = null
  }
}
