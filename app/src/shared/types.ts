export type Phase = 'loading' | 'setup' | 'login' | 'vault' | 'ready'

export interface FileEntry {
  id: string
  path: string // virtual path, always starts with "/"
  size: number
  mtime: number
  added: number
}

export type TransferStatus = 'queued' | 'active' | 'done' | 'error' | 'cancelled'

export interface Transfer {
  id: string
  kind: 'upload' | 'download'
  name: string
  size: number
  done: number
  speed: number // bytes per second
  status: TransferStatus
  error?: string
  savedTo?: string
}

export interface AppState {
  phase: Phase
  version: string
  platform: string
  account: { name: string; phone: string | null } | null
  files: FileEntry[]
  folders: string[]
  syncing: boolean
  offline: string | null
  /** Encrypted files found in the account that need the recovery key. */
  existingVault: boolean
  recoverySaved: boolean
  guideSeen: boolean
  drive: { mounted: boolean; location: string | null; busy: boolean }
  bot: { configured: boolean; enabled: boolean; chatId: string }
}

export type LoginStep = { next: 'code'; via: string } | { next: 'password'; hint: string | null } | { next: 'done' }

export interface Api {
  getState(): Promise<AppState>
  getTransfers(): Promise<Transfer[]>
  saveApiKeys(id: string, hash: string): Promise<void>
  resetApiKeys(): Promise<void>
  sendCode(phone: string): Promise<LoginStep>
  submitCode(code: string): Promise<LoginStep>
  submitPassword(password: string): Promise<LoginStep>
  retryConnection(): Promise<void>
  createVault(): Promise<void>
  restoreVault(key: string): Promise<void>
  getRecoveryKey(): Promise<string>
  copyRecoveryKey(): Promise<void>
  saveRecoveryKey(): Promise<boolean>
  confirmRecoverySaved(): Promise<void>
  finishGuide(): Promise<void>
  pickUpload(folder: string, kind: 'files' | 'folder'): Promise<void>
  uploadPaths(paths: string[], folder: string): Promise<void>
  download(fileIds: string[], folders: string[]): Promise<void>
  remove(fileIds: string[], folders: string[]): Promise<void>
  move(from: string, to: string, isFolder: boolean): Promise<void>
  createFolder(path: string): Promise<void>
  sync(): Promise<{ files: number; unreadable: number }>
  cancelTransfer(id: string): Promise<void>
  retryTransfer(id: string): Promise<void>
  clearTransfers(): Promise<void>
  revealTransfer(id: string): Promise<void>
  mountDrive(): Promise<void>
  unmountDrive(): Promise<void>
  openDrive(): Promise<void>
  saveBot(token: string, chatId: string, enabled: boolean): Promise<void>
  logout(): Promise<void>
  openTelegramApiPage(): Promise<void>
}

export interface Bridge {
  api: Api
  pathForFile(file: File): string
  onState(fn: (s: AppState) => void): () => void
  onTransfers(fn: (t: Transfer[]) => void): () => void
}

export const API_METHODS: (keyof Api)[] = [
  'getState', 'getTransfers', 'saveApiKeys', 'resetApiKeys', 'sendCode', 'submitCode', 'submitPassword',
  'retryConnection', 'createVault', 'restoreVault', 'getRecoveryKey', 'copyRecoveryKey', 'saveRecoveryKey',
  'confirmRecoverySaved', 'finishGuide', 'pickUpload', 'uploadPaths', 'download', 'remove', 'move', 'createFolder', 'sync',
  'cancelTransfer', 'retryTransfer', 'clearTransfers', 'revealTransfer', 'mountDrive', 'unmountDrive', 'openDrive',
  'saveBot', 'logout', 'openTelegramApiPage',
]
