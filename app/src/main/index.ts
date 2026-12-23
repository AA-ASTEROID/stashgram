import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, powerSaveBlocker, session, shell } from 'electron'
import { randomBytes } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { API_METHODS, type Api, type AppState, type LoginStep, type Phase } from '../shared/types'
import { baseName } from '../shared/paths'
import { fromRecoveryKey, toRecoveryKey } from './crypto'
import { Drive } from './drive'
import { Engine, findManifest, keyOpens } from './engine'
import { Store } from './store'
import { explain, isSessionGone, Telegram } from './telegram'
import { FolderTransport, type Transport } from './transport'

// A development copy can keep its data elsewhere, and can use a folder in place of Telegram.
const devData = !app.isPackaged && process.env.STASHGRAM_DATA
if (devData) app.setPath('userData', devData)
const fakeCloud = !app.isPackaged ? process.env.STASHGRAM_FAKE_CLOUD : undefined

let win: BrowserWindow | null = null
let store: Store
let telegram: Telegram | null = null
let transport: Transport | null = null
let engine: Engine | null = null
const drive = new Drive()

let phase: Phase = 'loading'
let account: AppState['account'] = null
let offline: string | null = null
let existingVault = false
let driveBusy = false
let blocker: number | null = null

const indexFile = (): string => path.join(app.getPath('userData'), 'index.bin')

function snapshot(): AppState {
  return {
    phase,
    version: app.getVersion(),
    platform: process.platform,
    account,
    files: engine?.listFiles() ?? [],
    folders: engine?.listFolders() ?? [],
    syncing: engine?.syncing ?? false,
    offline,
    existingVault,
    recoverySaved: store.get('recoverySaved') ?? false,
    guideSeen: store.get('guideSeen') ?? false,
    drive: { mounted: !!drive.location, location: drive.location, busy: driveBusy },
    bot: { configured: !!store.get('botToken'), enabled: store.get('botEnabled') ?? false, chatId: store.get('botChatId') ?? '' },
  }
}

function throttle(fn: () => void, ms: number): () => void {
  let timer: NodeJS.Timeout | null = null
  return () => {
    timer ??= setTimeout(() => {
      timer = null
      fn()
    }, ms)
  }
}

const pushState = throttle(() => {
  win?.webContents.send('state', snapshot())
  paintBar()
}, 40)
const pushTransfers = throttle(() => {
  const list = engine?.listTransfers() ?? []
  win?.webContents.send('transfers', list)
  const active = list.filter((t) => t.status === 'active' || t.status === 'queued')
  const total = active.reduce((n, t) => n + t.size, 0)
  win?.setProgressBar(active.length ? (total ? active.reduce((n, t) => n + t.done, 0) / total : 0) : -1)
  if (active.length && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension')
  if (!active.length && blocker !== null) {
    powerSaveBlocker.stop(blocker)
    blocker = null
  }
}, 120)

function setPhase(p: Phase): void {
  phase = p
  pushState()
}

// ---- session flow ------------------------------------------------------------

async function connect(): Promise<void> {
  offline = null
  if (engine) await stopEngine()
  if (fakeCloud) {
    transport = new FolderTransport(fakeCloud, Number(process.env.STASHGRAM_FAKE_DELAY ?? 0))
    account = { name: 'Test account', phone: null }
    return openVault()
  }
  const apiId = store.get('apiId')
  const apiHash = store.get('apiHash')
  if (!apiId || !apiHash) return setPhase('setup')
  await telegram?.client.destroy().catch(() => {})
  telegram = new Telegram(apiId, apiHash, app.getVersion())
  transport = telegram
  const saved = store.get('session')
  if (!saved) return setPhase('login')
  // Show the saved file list straight away, then confirm the session in the background.
  const vault = store.get('masterKey')
  if (vault) await startEngine(Buffer.from(vault, 'base64'), false)
  try {
    const me = await telegram.restore(saved)
    account = { name: me.displayName, phone: me.phoneNumber }
    if (vault) void backgroundSync()
    else await openVault()
  } catch (e) {
    if (isSessionGone(e)) {
      await stopEngine()
      await store.set({ session: undefined })
      telegram = new Telegram(apiId, apiHash, app.getVersion())
      transport = telegram
      return setPhase('login')
    }
    offline = explain(e).message
  }
  pushState()
}

async function finishLogin(): Promise<void> {
  const me = await telegram!.client.getMe()
  if (store.get('accountId') && store.get('accountId') !== me.id) rmSync(indexFile(), { force: true })
  await store.set({ session: await telegram!.client.exportSession(), accountId: me.id })
  account = { name: me.displayName, phone: me.phoneNumber }
  await openVault()
}

/** Use the key on this computer when it fits the account. Otherwise ask to create or restore one. */
async function openVault(): Promise<void> {
  const manifest = await findManifest(transport!)
  const saved = store.get('masterKey')
  if (saved) {
    const key = Buffer.from(saved, 'base64')
    if (!manifest || (await keyOpens(transport!, key, manifest))) return startEngine(key)
  }
  existingVault = !!manifest
  setPhase('vault')
}

async function startEngine(key: Buffer, sync = true): Promise<void> {
  engine = new Engine(transport!, key, indexFile())
  engine.on('change', pushState)
  engine.on('transfers', pushTransfers)
  engine.on('uploaded', (p, size) => void notifyBot(p, size))
  await engine.load()
  setPhase('ready')
  pushTransfers()
  if (sync) void backgroundSync()
}

async function backgroundSync(): Promise<void> {
  try {
    await engine?.sync()
    offline = null
  } catch (e) {
    offline = explain(e).message
  }
  pushState()
}

async function stopEngine(): Promise<void> {
  await drive.unmount()
  await engine?.stop()
  engine?.removeAllListeners()
  engine = null
  pushTransfers()
}

async function notifyBot(file: string, size: number): Promise<void> {
  const token = store.get('botToken')
  if (!token || !store.get('botEnabled')) return
  try {
    await sendBot(token, store.get('botChatId') ?? '', `Upload finished: ${baseName(file)} (${size.toLocaleString('en')} bytes)`)
  } catch (e) {
    console.error('bot:', (e as Error).message)
  }
}

async function sendBot(token: string, chatId: string, text: string): Promise<void> {
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => {
    throw new Error('Could not reach Telegram. Check your connection.')
  })
  if (!r.ok) {
    const body = (await r.json().catch(() => ({}))) as { description?: string }
    throw new Error(`Telegram did not accept the bot settings: ${body.description ?? r.status}`)
  }
}

const vault = (): Engine => {
  if (!engine) throw new Error('Your vault is not open yet.')
  return engine
}
const recoveryKey = (): string => {
  const k = store.get('masterKey')
  if (!k) throw new Error('There is no recovery key yet.')
  return toRecoveryKey(Buffer.from(k, 'base64'))
}
const login = async (step: Promise<LoginStep>): Promise<LoginStep> => {
  const r = await step
  if (r.next === 'done') await finishLogin()
  return r
}
const tg = (): Telegram => {
  if (!telegram) throw new Error('Enter your API details first.')
  return telegram
}

// ---- what the window may ask for ------------------------------------------------

const api: Api = {
  getState: async () => snapshot(),
  getTransfers: async () => engine?.listTransfers() ?? [],

  async saveApiKeys(id, hash) {
    if (!/^\d{3,12}$/.test(id.trim())) throw new Error('The API ID is a number, for example 1234567.')
    if (!/^[0-9a-f]{32}$/i.test(hash.trim())) throw new Error('The API hash is 32 letters and numbers.')
    await store.set({ apiId: Number(id), apiHash: hash.trim().toLowerCase() })
    await connect()
  },
  async resetApiKeys() {
    await store.set({ apiId: undefined, apiHash: undefined, session: undefined })
    await telegram?.client.destroy().catch(() => {})
    telegram = null
    setPhase('setup')
  },
  sendCode: (phone) => login(tg().sendCode(phone.replace(/[^\d+]/g, ''))),
  submitCode: (code) => login(tg().submitCode(code)),
  submitPassword: (pw) => login(tg().submitPassword(pw)),
  retryConnection: () => connect(),

  async createVault() {
    if (await findManifest(transport!)) {
      existingVault = true
      pushState()
      throw new Error('This account already has Stashgram files. Enter their recovery key.')
    }
    const key = randomBytes(32)
    await store.set({ masterKey: key.toString('base64'), recoverySaved: false })
    await startEngine(key)
  },
  async restoreVault(text) {
    const key = fromRecoveryKey(text)
    const manifest = await findManifest(transport!)
    if (manifest && !(await keyOpens(transport!, key, manifest))) throw new Error('That key is valid, but it does not open the files in this account.')
    await store.set({ masterKey: key.toString('base64'), recoverySaved: true })
    await startEngine(key)
  },
  getRecoveryKey: async () => recoveryKey(),
  copyRecoveryKey: async () => clipboard.writeText(recoveryKey()),
  async saveRecoveryKey() {
    const r = await dialog.showSaveDialog(win!, { defaultPath: 'Stashgram recovery key.txt', filters: [{ name: 'Text', extensions: ['txt'] }] })
    if (r.canceled || !r.filePath) return false
    await writeFile(r.filePath, `Stashgram recovery key\r\n\r\n${recoveryKey()}\r\n\r\nAnyone with this key and access to your Telegram account can read your files.\r\nWithout it, your files cannot be recovered on another computer. Keep it somewhere safe.\r\n`, { mode: 0o600 })
    return true
  },
  async confirmRecoverySaved() {
    await store.set({ recoverySaved: true })
    pushState()
  },
  async finishGuide() {
    await store.set({ guideSeen: true })
    pushState()
  },

  async pickUpload(folder, kind) {
    const r = await dialog.showOpenDialog(win!, { properties: kind === 'folder' ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'] })
    if (!r.canceled) await vault().uploadPaths(r.filePaths, folder)
  },
  uploadPaths: (paths, folder) => vault().uploadPaths(paths.filter((p) => typeof p === 'string' && path.isAbsolute(p)), folder),
  async download(ids, folders) {
    const r = await dialog.showOpenDialog(win!, { title: 'Choose where to save', buttonLabel: 'Save here', defaultPath: app.getPath('downloads'), properties: ['openDirectory', 'createDirectory'] })
    if (!r.canceled) await vault().downloadInto(ids, folders, r.filePaths[0])
  },
  remove: (ids, folders) => vault().remove(ids, folders),
  move: (from, to, isFolder) => vault().move(from, to, isFolder),
  createFolder: (p) => vault().createFolder(p),
  async sync() {
    const r = await vault().sync()
    offline = null
    pushState()
    return r
  },

  cancelTransfer: async (id) => vault().cancel(id),
  retryTransfer: async (id) => vault().retry(id),
  clearTransfers: async () => vault().clearFinished(),
  async revealTransfer(id) {
    const t = vault().listTransfers().find((x) => x.id === id)
    if (!t?.savedTo || !existsSync(t.savedTo)) throw new Error('That file has been moved or deleted.')
    shell.showItemInFolder(t.savedTo)
  },

  async mountDrive() {
    driveBusy = true
    pushState()
    try {
      await drive.mount(vault())
    } finally {
      driveBusy = false
      pushState()
    }
  },
  async unmountDrive() {
    driveBusy = true
    pushState()
    try {
      await drive.unmount()
    } finally {
      driveBusy = false
      pushState()
    }
  },
  async openDrive() {
    if (drive.location) await shell.openPath(drive.location)
  },

  async saveBot(token, chatId, enabled) {
    const next = token.trim() || store.get('botToken') || ''
    if (enabled) {
      if (!/^\d+:[\w-]{30,}$/.test(next)) throw new Error('Enter the bot token from @BotFather.')
      if (!chatId.trim()) throw new Error('Enter the chat ID the bot should write to.')
      await sendBot(next, chatId.trim(), 'Stashgram will tell you here when an upload finishes.')
    }
    await store.set({ botToken: next || undefined, botChatId: chatId.trim(), botEnabled: enabled })
    pushState()
  },

  async logout() {
    if (!store.get('recoverySaved')) throw new Error('Save your recovery key first. Without it you could lose access to your files.')
    await stopEngine()
    await telegram?.client.logOut().catch(() => {})
    await store.set({ session: undefined })
    rmSync(indexFile(), { force: true })
    account = null
    await connect()
  },
  openTelegramApiPage: () => shell.openExternal('https://my.telegram.org/apps'),
}

for (const name of API_METHODS)
  ipcMain.handle(`api:${name}`, async (e, ...args: unknown[]) => {
    if (e.senderFrame !== win?.webContents.mainFrame) throw new Error('Not allowed')
    try {
      return { ok: await (api[name] as (...a: unknown[]) => Promise<unknown>)(...args) }
    } catch (err) {
      return { error: explain(err).message }
    }
  })

// ---- window ------------------------------------------------------------------------

// The strip behind the window buttons matches the page under it: the ink setup screens, or the file list.
const barColors = () => {
  const dark = nativeTheme.shouldUseDarkColors
  if (phase !== 'ready' || !store.get('recoverySaved')) return { color: dark ? '#1a1130' : '#2b1a55', symbolColor: '#f3eefe' }
  return dark ? { color: '#1e1632', symbolColor: '#f0ebfb' } : { color: '#ffffff', symbolColor: '#21163f' }
}
const paintBar = (): void => {
  if (process.platform !== 'darwin') win?.setTitleBarOverlay({ ...barColors(), height: 44 })
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1120,
    height: 740,
    minWidth: 720,
    minHeight: 520,
    show: false,
    backgroundColor: barColors().color,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    ...(process.platform !== 'darwin' && { titleBarOverlay: { ...barColors(), height: 44 } }),
    webPreferences: { preload: path.join(import.meta.dirname, '../preload/index.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  })
  win.once('ready-to-show', () => {
    if (devData && process.env.STASHGRAM_OFFSCREEN) win?.setPosition(-4000, 0) // keeps automated tests out of the way
    win?.showInactive()
    if (!process.env.STASHGRAM_OFFSCREEN) win?.focus()
  })
  win.on('closed', () => (win = null))
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  const dev = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
  if (dev) void win.loadURL(dev)
  else void win.loadFile(path.join(import.meta.dirname, '../renderer/index.html'))
}

let quitting = false
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore()
    win?.focus()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', (e) => {
    if (quitting) return
    e.preventDefault()
    if (engine?.busy && win) {
      const choice = dialog.showMessageBoxSync(win, { type: 'warning', message: 'Transfers are still running', detail: 'If you quit now, unfinished transfers are cancelled.', buttons: ['Keep running', 'Quit anyway'], defaultId: 0, cancelId: 0 })
      if (choice === 0) return
    }
    quitting = true
    // Clean up, but never hang on a dead connection.
    const cleanup = (async () => {
      await drive.unmount().catch(() => {})
      await engine?.stop()
      await telegram?.client.destroy()
    })()
    void Promise.race([cleanup.catch(() => {}), new Promise((r) => setTimeout(r, 8000))]).then(() => app.quit())
  })

  void app.whenReady().then(async () => {
    app.setAppUserModelId('com.stashgram.app')
    session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false))
    if (process.platform === 'darwin') Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]))
    else Menu.setApplicationMenu(null)
    try {
      store = await Store.open(path.join(app.getPath('userData'), 'vault.bin'))
    } catch {
      dialog.showErrorBox('Stashgram cannot open its settings', `The saved settings belong to a different user of this computer, or are damaged. Nothing has been changed.\n\nTo start again with your recovery key, move this file elsewhere:\n${path.join(app.getPath('userData'), 'vault.bin')}`)
      quitting = true
      return app.quit()
    }
    nativeTheme.on('updated', paintBar)
    createWindow()
    await connect().catch((e) => {
      offline = explain(e).message
      pushState()
    })
  })
}
