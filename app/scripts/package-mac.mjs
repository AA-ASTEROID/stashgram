// Builds the macOS apps on Windows. macOS signing tools are not available here, so on a Mac prefer `npm run dist:mac`.
import { createWriteStream, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, closeSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { userInfo } from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import yazl from 'yazl'

const adapter = new URL('./plist-default.mjs', import.meta.url).href
registerHooks({
  resolve: (name, context, next) =>
    name === 'plist' && /@electron\/(packager|universal)\//.test(context.parentURL ?? '') ? { url: adapter, shortCircuit: true } : next(name, context),
})
const { packager } = await import('@electron/packager')

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const MACHO = new Set(['cffaedfe', 'cafebabe', 'cefaedfe'])
const isProgram = (f) => {
  const b = Buffer.alloc(4)
  const fd = openSync(f, 'r')
  readSync(fd, b, 0, 4, 0)
  closeSync(fd)
  return MACHO.has(b.toString('hex')) || b.toString('latin1', 0, 2) === '#!'
}
const keep = /^\/(package\.json|out(\/.*)?)?$/
const dirs = await packager({
  dir: '.', out: 'release/mac-work', overwrite: true, platform: 'darwin', arch: ['x64', 'arm64'], asar: true, prune: false,
  name: 'Stashgram', appBundleId: 'com.stashgram.app', appCopyright: 'Copyright © 2026 AA ASTEROID INC', icon: 'build/icon.icns', appCategoryType: 'public.app-category.productivity',
  ignore: (p) => p !== '' && !keep.test(p.replaceAll('\\', '/')),
})
// On Windows the packager records the full path of its temporary folder, which includes the user name. Store the real location instead.
for (const dir of dirs) {
  const file = path.join(dir, 'Stashgram.app/Contents/Info.plist')
  const text = readFileSync(file, 'utf8').replace(/<key>[^<]*[\\/]Resources[\\/]app\.asar<\/key>/, '<key>Resources/app.asar</key>')
  if (!text.includes('<key>Resources/app.asar</key>') || text.includes(`\\${userInfo().username}\\`) || /[A-Z]:\\/.test(text)) throw new Error('Info.plist still contains a path from this computer')
  writeFileSync(file, text)
}
mkdirSync('release', { recursive: true })
await Promise.all(dirs.map(async (dir) => {
  const zip = new yazl.ZipFile()
  // Windows does not store Unix permissions, so set them here. Links must stay links or the app will not start.
  const add = (full, name) => {
    const st = lstatSync(full)
    if (st.isSymbolicLink()) zip.addBuffer(Buffer.from(readlinkSync(full).replaceAll('\\', '/').replace(/\/$/, '')), name, { mode: 0o120755, compress: false })
    else if (st.isDirectory()) for (const e of readdirSync(full)) add(path.join(full, e), `${name}/${e}`)
    else zip.addFile(full, name, { mode: isProgram(full) ? 0o100755 : 0o100644 })
  }
  add(path.join(dir, 'Stashgram.app'), 'Stashgram.app')
  zip.end()
  const arch = dir.endsWith('arm64') ? 'apple-silicon' : 'intel'
  const file = `release/Stashgram-${version}-mac-${arch}.zip`
  await pipeline(zip.outputStream, createWriteStream(file))
  console.log(file)
}))
rmSync('release/mac-work', { recursive: true, force: true })
