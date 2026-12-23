import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { API_METHODS, type Api, type Bridge } from '../shared/types'

const api = Object.fromEntries(
  API_METHODS.map((name) => [
    name,
    async (...args: unknown[]) => {
      const r = (await ipcRenderer.invoke(`api:${name}`, ...args)) as { ok?: unknown; error?: string }
      if (r.error !== undefined) throw new Error(r.error)
      return r.ok
    },
  ]),
) as unknown as Api

const listen = (channel: string) => (fn: (value: never) => void) => {
  const handler = (_e: unknown, value: unknown): void => fn(value as never)
  ipcRenderer.on(channel, handler)
  return () => void ipcRenderer.off(channel, handler)
}

const bridge: Bridge = {
  api,
  pathForFile: (f) => webUtils.getPathForFile(f),
  onState: listen('state') as Bridge['onState'],
  onTransfers: listen('transfers') as Bridge['onTransfers'],
}
contextBridge.exposeInMainWorld('stashgram', bridge)
