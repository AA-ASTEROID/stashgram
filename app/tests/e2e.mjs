// Drives the built app window. Uses a temporary folder in place of Telegram.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { _electron } from 'playwright'

let current
const dir = mkdtempSync(path.join(tmpdir(), 'sg-e2e-'))
const shots = process.env.SHOTS ?? path.join(dir, 'shots')
mkdirSync(shots, { recursive: true })
const cloud = path.join(dir, 'cloud')
const launch = async (data, extra = {}) => {
  const app = await _electron.launch({ args: ['.'], env: { ...process.env, STASHGRAM_DATA: path.join(dir, data), STASHGRAM_FAKE_CLOUD: cloud, STASHGRAM_OFFSCREEN: '1', ...extra } })
  const page = await app.firstWindow()
  current = { app, page }
  page.setDefaultTimeout(12_000)
  page.on('pageerror', (e) => { console.error('PAGE ERROR', e); process.exitCode = 1 })
  page.on('console', (m) => m.type() === 'error' && console.error('CONSOLE', m.text()))
  return { app, page, shot: (n) => page.screenshot({ path: path.join(shots, n + '.png') }) }
}
const stubDialog = (app, result) => app.evaluate(({ dialog }, r) => { dialog.showOpenDialog = async () => r }, result)
const t0 = Date.now()
const step = (s) => console.log(`ok ${((Date.now() - t0) / 1000).toFixed(1)}s ${s}`)

try {
  // First run without an account: welcome and Telegram instructions. Nothing here contacts Telegram.
  let { app, page, shot } = await launch('fresh', { STASHGRAM_FAKE_CLOUD: '' })
  await page.getByRole('heading', { name: 'Welcome to Stashgram' }).waitFor()
  await shot('0-welcome')
  await page.getByRole('button', { name: 'Get started' }).click()
  await page.getByRole('button', { name: 'my.telegram.org' }).waitFor()
  await shot('0-connect')
  await page.getByLabel('API ID').fill('abc')
  await page.getByLabel('API hash').fill('abc')
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByText('The API ID is a number').waitFor()
  await page.getByRole('button', { name: 'Back' }).click()
  await page.getByRole('button', { name: 'Get started' }).waitFor()
  await app.close()
  step('welcome and setup instructions')

  // First computer: create a key
  ;({ app, page, shot } = await launch('pc1', { STASHGRAM_FAKE_DELAY: '25' }))
  await page.getByRole('button', { name: 'Create my key' }).click()
  await page.getByTestId('recovery-key').locator('span').nth(13).waitFor()
  const key = (await page.getByTestId('recovery-key').locator('span').allTextContents()).filter(Boolean).join('-')
  assert.equal(key.length, 69)
  await shot('1-recovery')
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Open my drive' }).click()
  await page.getByRole('dialog', { name: 'Add your files' }).waitFor()
  await shot('1-guide')
  for (const t of ['Get them back', 'Open them like a normal drive', 'Keep your files safe']) {
    await page.getByRole('button', { name: 'Next' }).click()
    await page.getByRole('dialog', { name: t }).waitFor()
  }
  await page.getByRole('button', { name: 'Start using Stashgram' }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  await page.getByText('Drop files here to stash them').waitFor()
  await shot('2-empty')
  step('vault created')

  // Upload files and a folder
  const src = path.join(dir, 'src')
  mkdirSync(path.join(src, 'Holiday', 'Day 1'), { recursive: true })
  const big = randomBytes(40 * 1024 * 1024)
  writeFileSync(path.join(src, 'Holiday', 'beach.jpg'), randomBytes(300_000))
  writeFileSync(path.join(src, 'Holiday', 'Day 1', 'notes.txt'), 'sunny')
  for (const [n, d] of [['demo song.flp', big], ['invoice 10.pdf', randomBytes(90_000)], ['invoice 9.pdf', randomBytes(70_000)], ['empty.txt', '']]) writeFileSync(path.join(src, n), d)
  await stubDialog(app, { canceled: false, filePaths: [path.join(src, 'Holiday')] })
  await page.getByRole('button', { name: 'Upload folder' }).click()
  await stubDialog(app, { canceled: false, filePaths: readdirSync(src).filter((f) => f !== 'Holiday').map((f) => path.join(src, f)) })
  await page.getByRole('button', { name: 'Upload files' }).click()
  await page.locator('progress').first().waitFor()
  await page.waitForTimeout(700)
  await shot('3-uploading')
  await page.getByText('Transfers finished').waitFor({ timeout: 30_000 })
  await shot('4-files')
  const names = await page.locator('td.name').allTextContents()
  assert.deepEqual(names.map((n) => n.trim()), ['Holiday', 'demo song.flp', 'empty.txt', 'invoice 9.pdf', 'invoice 10.pdf'])
  step('uploads, natural sort')

  // Rename, search, new folder, delete
  await page.getByLabel('Select empty.txt').check()
  await page.getByRole('button', { name: 'Rename or move' }).click()
  await page.getByLabel('Path').fill('/Holiday/plan.txt')
  await page.getByRole('button', { name: 'Save' }).click()
  await page.getByText('empty.txt', { exact: true }).first().waitFor({ state: 'visible' })
  await page.getByRole('button', { name: 'Holiday' }).click()
  await page.getByRole('cell', { name: 'plan.txt' }).last().waitFor()
  await page.getByRole('button', { name: 'Files', exact: true }).last().click()
  await page.getByLabel('Search').fill('NOTES')
  await page.getByRole('cell', { name: 'notes.txt/Holiday/Day' }).waitFor()
  await page.getByLabel('Search').fill('')
  await page.getByRole('button', { name: 'New folder' }).click()
  await page.getByLabel('Folder name').fill('Holiday')
  await page.getByRole('button', { name: 'Create' }).click()
  await page.getByText('already used here').waitFor()
  await page.getByLabel('Folder name').fill('Taxes')
  await page.getByRole('button', { name: 'Create' }).click()
  await page.getByRole('button', { name: 'Taxes' }).waitFor()
  await page.getByLabel('Select invoice 9.pdf').check()
  await page.getByRole('button', { name: 'Delete' }).click()
  await shot('5-delete')
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  await page.getByLabel('Select invoice 9.pdf').waitFor({ state: 'detached' })
  step('rename, search, folder, delete')

  // Download
  await page.getByRole('button', { name: 'Clear finished' }).click()
  await page.getByText('Transfers finished').waitFor({ state: 'detached' })
  const out = path.join(dir, 'out')
  mkdirSync(out)
  await stubDialog(app, { canceled: false, filePaths: [out] })
  await page.getByLabel('Select demo song.flp').check()
  await page.getByLabel('Select Holiday').check()
  await page.getByRole('button', { name: 'Download', exact: true }).click()
  await page.getByText('Transfers finished').waitFor({ timeout: 30_000 })
  assert(readFileSync(path.join(out, 'demo song.flp')).equals(big))
  assert.equal(readFileSync(path.join(out, 'Holiday', 'Day 1', 'notes.txt'), 'utf8'), 'sunny')
  step('downloads match the originals')

  await page.getByRole('button', { name: 'Settings' }).click()
  await shot('6-settings')
  await page.getByRole('button', { name: 'Help' }).click()
  await page.getByRole('heading', { name: 'Use another computer' }).waitFor()
  await shot('6-help')
  await page.getByRole('button', { name: 'Drive', exact: true }).click()
  await page.getByRole('button', { name: 'Connect drive' }).click()
  const where = page.getByText(/^Connected at/)
  const bad = page.getByRole('alert')
  await where.or(bad).first().waitFor({ timeout: 60_000 })
  await shot('7-drive')
  if (await bad.count()) console.log('DRIVE UNAVAILABLE:', await bad.textContent())
  else {
    const root = (await where.textContent()).replace('Connected at ', '')
    assert.deepEqual(readdirSync(root).sort(), ['Holiday', 'Taxes', 'demo song.flp', 'invoice 10.pdf'])
    step('drive lists files')
    assert(readFileSync(path.join(root, 'demo song.flp')).equals(big))
    step('drive reads files')
    await page.getByRole('button', { name: 'Disconnect' }).click()
    await page.getByText('Not connected').waitFor()
    assert(!existsSync(root))
    step(`real drive at ${root}`)
  }
  assert(!readFileSync(path.join(dir, 'pc1', 'vault.bin')).toString('latin1').includes('masterKey'))
  await app.close()
  step('closed')

  // Restart keeps everything
  ;({ app, page, shot } = await launch('pc1'))
  await page.getByRole('button', { name: 'Holiday' }).waitFor()
  assert.equal(await page.getByRole('dialog').count(), 0, 'the guide shows only once')
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot('8-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await page.getByRole('button', { name: 'Grid' }).click()
  await shot('9-grid')
  await app.close()
  step('restart')

  // Second computer: needs the key
  ;({ app, page, shot } = await launch('pc2'))
  await page.getByText('already holds Stashgram files').waitFor()
  await page.getByLabel('Recovery key').fill(key.slice(0, -1) + (key.at(-1) === 'A' ? 'B' : 'A'))
  await page.getByRole('button', { name: 'Open my files' }).click()
  await page.getByText('has a typo').waitFor()
  await page.getByLabel('Recovery key').fill(key.toLowerCase())
  await page.getByRole('button', { name: 'Open my files' }).click()
  await page.getByRole('button', { name: 'Skip' }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Holiday' }).waitFor()
  await app.close()
  step('second computer restored from the recovery key')
} catch (e) {
  console.error(e)
  await current?.page.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => {})
  current?.app.process().kill()
  process.exitCode = 1
} finally {
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }) } catch (e) { console.error('cleanup:', e.message) }
  process.exit()
}
