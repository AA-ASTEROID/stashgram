import { Download, HardDrive, KeyRound, type LucideIcon, Upload } from 'lucide-react'
import { useState } from 'react'
import type { AppState } from '../shared/types'
import { api, Modal, useAction } from './lib'

interface Topic { icon: LucideIcon; title: string; text: string[] }

/** Shown one at a time on first use, and all together on the Help page. */
const topics = (platform: string): Topic[] => [
  { icon: Upload, title: 'Add your files', text: [
    'On the Files page, choose Upload files or Upload folder, or drag files into the window.',
    'Everything is encrypted before it leaves this computer. Keep Stashgram open until uploads finish.',
  ] },
  { icon: Download, title: 'Get them back', text: [
    'Tick the files or folders you want, then choose Download and pick where to save them.',
    'Tick one item to rename or move it. Use Search to find files in any folder.',
  ] },
  { icon: HardDrive, title: 'Open them like a normal drive', text: [
    `On the Drive page, choose Connect drive to see your files in ${platform === 'win32' ? 'File Explorer' : 'Finder'}.`,
    'The drive is read-only. Add, rename and delete files in Stashgram.',
  ] },
  { icon: KeyRound, title: 'Keep your files safe', text: [
    'Keep your recovery key somewhere safe. You need it on a new computer, and nobody can reset it. You can see it again in Settings.',
    'Do not delete the documents starting with sg1- in your Telegram Saved Messages. They are your files.',
  ] },
]

export function FirstGuide({ state }: { state: AppState }) {
  const [at, setAt] = useState(0)
  const { busy, error, run } = useAction()
  const list = topics(state.platform)
  const { icon: Icon, title, text } = list[at]
  const last = at === list.length - 1
  const finish = () => void run(api.finishGuide)
  return (
    <Modal title={title} onClose={finish}>
      <div className="guide" aria-live="polite">
        <span className="guide-icon"><Icon size={26} /></span>
        {text.map((t) => <p key={t}>{t}</p>)}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <p className="muted">{at + 1} of {list.length}. You can read this again on the Help page.</p>
      <div className="row end">
        {at > 0 ? <button onClick={() => setAt(at - 1)}>Back</button> : <button disabled={busy} onClick={finish}>Skip</button>}
        <button className="primary" disabled={busy} onClick={() => (last ? finish() : setAt(at + 1))}>{last ? 'Start using Stashgram' : 'Next'}</button>
      </div>
    </Modal>
  )
}

export function HelpView({ state }: { state: AppState }) {
  return (
    <div className="page">
      <h1>Help</h1>
      {topics(state.platform).map(({ icon: Icon, title, text }) => (
        <section key={title}>
          <h2 className="row"><Icon size={17} /> {title}</h2>
          {text.map((t) => <p key={t}>{t}</p>)}
        </section>
      ))}
      <section>
        <h2>Use another computer</h2>
        <p>Install Stashgram there, sign in to the same Telegram account and enter your recovery key.</p>
        <p>Choose Refresh in the sidebar to pick up changes made on another computer.</p>
      </section>
      <section>
        <h2>What Telegram can see</h2>
        <p>File contents, names and folders are encrypted. Telegram can still see the size, time and number of your uploads.</p>
      </section>
    </div>
  )
}
