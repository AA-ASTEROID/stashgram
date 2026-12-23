// Renders build/icon.svg to the Windows (.ico) and macOS (.icns) icon formats.  Run: npx electron scripts/make-icons.mjs
import { app, BrowserWindow } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false })
  await win.loadURL('data:text/html,<p></p>')
  const svg = 'data:image/svg+xml;base64,' + readFileSync('build/icon.svg').toString('base64')
  const png = async (size) => Buffer.from((await win.webContents.executeJavaScript(`new Promise((ok, no) => { const i = new Image(); i.onerror = no; i.onload = () => { const c = document.createElement('canvas'); c.width = c.height = ${size}; c.getContext('2d').drawImage(i, 0, 0, ${size}, ${size}); ok(c.toDataURL('image/png')) }; i.src = '${svg}' })`)).split(',')[1], 'base64')
  const all = {}
  for (const s of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) all[s] = await png(s)
  const ico = [16, 24, 32, 48, 64, 128, 256]
  let at = 6 + 16 * ico.length
  const head = Buffer.alloc(at)
  head.writeUInt16LE(1, 2); head.writeUInt16LE(ico.length, 4)
  ico.forEach((s, i) => {
    const o = 6 + 16 * i
    head[o] = head[o + 1] = s % 256; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6)
    head.writeUInt32LE(all[s].length, o + 8); head.writeUInt32LE(at, o + 12); at += all[s].length
  })
  writeFileSync('build/icon.ico', Buffer.concat([head, ...ico.map((s) => all[s])]))
  const types = { ic11: 32, ic12: 64, ic07: 128, ic13: 256, ic08: 256, ic14: 512, ic09: 512, ic10: 1024 }
  const body = Buffer.concat(Object.entries(types).flatMap(([t, s]) => [Buffer.from(t), u32(all[s].length + 8), all[s]]))
  writeFileSync('build/icon.icns', Buffer.concat([Buffer.from('icns'), u32(body.length + 8), body]))
  writeFileSync('build/icon.png', all[1024])
  app.quit()
})
