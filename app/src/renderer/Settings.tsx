import { useState } from 'react'
import type { AppState } from '../shared/types'
import { api, useAction, useToast } from './lib'
import { KeyCard } from './Onboarding'

export function DriveView({ state }: { state: AppState }) {
  const { error, run } = useAction()
  const { mounted, location, busy } = state.drive
  const win = state.platform === 'win32'
  return (
    <div className="page">
      <h1>Drive</h1>
      <p>{win ? 'Show your files as a drive letter in File Explorer.' : 'Show your files as a drive in Finder.'} Open or copy anything straight from there. Files are fetched and decrypted as you open them.</p>
      <div className="panel">
        <div><strong>{mounted ? `Connected at ${location}` : 'Not connected'}</strong><p className="muted">Read-only. To add, rename or delete files, use this app.</p></div>
        <div className="row">
          {mounted && <button className="primary" onClick={() => void api.openDrive()}>Open</button>}
          {mounted ? <button disabled={busy} onClick={() => void run(api.unmountDrive)}>Disconnect</button>
            : <button className="primary" disabled={busy} onClick={() => void run(api.mountDrive)}>{busy ? 'Connecting' : 'Connect drive'}</button>}
        </div>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {win && <p className="muted">Windows does not open files over 50 MB from this kind of drive unless its settings are changed. Download larger files from the Files page.</p>}
    </div>
  )
}

export function SettingsView({ state }: { state: AppState }) {
  const [show, setShow] = useState(false)
  const [token, setToken] = useState('')
  const [chat, setChat] = useState(state.bot.chatId)
  const [on, setOn] = useState(state.bot.enabled)
  const bot = useAction()
  const out = useAction()
  const toast = useToast()
  return (
    <div className="page">
      <h1>Settings</h1>
      <section>
        <h2>Recovery key</h2>
        <p>Opens your files on another computer. Anyone who has it, and access to your Telegram account, can read them.</p>
        {show ? <KeyCard /> : <button onClick={() => setShow(true)}>Show recovery key</button>}
      </section>
      <section>
        <h2>Upload messages from a bot</h2>
        <p>Get a Telegram message from your own bot when an upload finishes. The message includes the file name, which is not encrypted.</p>
        <form onSubmit={(e) => { e.preventDefault(); void bot.run(() => api.saveBot(token, chat, on)).then((ok) => { if (ok) { setToken(''); toast('Bot settings saved') } }) }}>
          <label className="check"><input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /> Send a message after each upload</label>
          {on && <>
            <label>Bot token from @BotFather<input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={state.bot.configured ? 'Saved. Leave empty to keep it.' : ''} autoComplete="off" /></label>
            <label>Chat ID<input value={chat} onChange={(e) => setChat(e.target.value)} /></label>
          </>}
          {bot.error && <p className="error" role="alert">{bot.error}</p>}
          <button disabled={bot.busy}>Save</button>
        </form>
      </section>
      <section>
        <h2>Account</h2>
        <p>{state.account ? `Signed in as ${state.account.name}.` : 'Not connected.'} Your files stay in Telegram when you sign out, and your key stays on this computer.</p>
        {out.error && <p className="error" role="alert">{out.error}</p>}
        <button className="danger" disabled={out.busy} onClick={() => void out.run(api.logout)}>Sign out</button>
      </section>
      <section>
        <h2>About</h2>
        <p>Stashgram {state.version}. Encrypted file storage in your own Telegram Saved Messages.</p>
        <p>Made by AA ASTEROID INC.</p>
      </section>
    </div>
  )
}
