// Downloads (and checksum-verifies) the Electron runtimes used for packaging. Safe to run again.
import { downloadArtifact } from '@electron/get'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { version } = require('electron/package.json')
const checksums = require('electron/checksums.json')
for (const t of process.argv.slice(2)) {
  const [platform, arch] = t.split('-')
  for (let n = 1; ; n++) {
    try {
      console.log(await downloadArtifact({ version, platform, arch, artifactName: 'electron', checksums }))
      break
    } catch (e) {
      console.error(`${t}: attempt ${n} failed: ${e.message}`)
      if (n >= 6) throw e
    }
  }
}
