import { type FormEvent, type ReactNode, useEffect, useState } from 'react'
import type { AppState, LoginStep } from '../shared/types'
import { Mark } from './App'
import { api, useAction, useToast } from './lib'

const STEPS = ['Connect', 'Sign in', 'Protect']

function Frame({ step, title, children }: { step: number; title: string; children: ReactNode }) {
  return (
    <div className="onboard">
      <section>
        <Mark size={60} boxed />
        <ol className="steps" aria-label="Setup progress">
          {STEPS.map((s, i) => <li key={s} aria-current={i === step ? 'step' : undefined} className={i < step ? 'past' : ''}>{s}</li>)}
        </ol>
        <h1>{title}</h1>
        {children}
      </section>
    </div>
  )
}

const Err = ({ text }: { text: string | null }) => (text ? <p className="error" role="alert">{text}</p> : null)

function Welcome({ onStart }: { onStart: () => void }) {
  return (
    <div className="onboard">
      <section>
        <Mark size={60} boxed />
        <h1>Welcome to Stashgram</h1>
        <p>Store files in your own Telegram account. They are encrypted on this computer, then kept in your Saved Messages.</p>
        <h2>Setting up takes three steps</h2>
        <ol className="howto">
          <li><b>Connect.</b> Get a free API ID from Telegram. We show you how.</li>
          <li><b>Sign in.</b> Use your phone number and the code Telegram sends you.</li>
          <li><b>Protect.</b> Create your encryption key and save a copy of it.</li>
        </ol>
        <p>You need a Telegram account and your phone nearby.</p>
        <button className="primary" autoFocus onClick={onStart}>Get started</button>
        <p className="muted">Made by AA ASTEROID INC</p>
      </section>
    </div>
  )
}

function Keys({ onBack }: { onBack: () => void }) {
  const { busy, error, run } = useAction()
  const [id, setId] = useState('')
  const [hash, setHash] = useState('')
  return (
    <Frame step={0} title="Connect to Telegram">
      <p>Telegram asks each person for their own API ID. It is free and you do this once.</p>
      <ol className="howto">
        <li>Open <button type="button" className="link" onClick={() => void api.openTelegramApiPage()}>my.telegram.org</button> and enter your phone number. The code arrives as a message in your Telegram app.</li>
        <li>Choose <b>API development tools</b> if you see a menu.</li>
        <li>Fill in <b>App title</b> and <b>Short name</b> with any name, such as mystash. Choose <b>Desktop</b>, then create the app.</li>
        <li>Copy <b>api_id</b> and <b>api_hash</b> from that page into the boxes below.</li>
      </ol>
      <form onSubmit={(e) => { e.preventDefault(); void run(() => api.saveApiKeys(id, hash)) }}>
        <label>API ID<input value={id} onChange={(e) => setId(e.target.value)} inputMode="numeric" autoFocus required /></label>
        <label>API hash<input value={hash} onChange={(e) => setHash(e.target.value)} autoComplete="off" required /></label>
        <Err text={error} />
        <div className="row"><button className="primary" disabled={busy}>Continue</button><button type="button" disabled={busy} onClick={onBack}>Back</button></div>
        <p className="muted">These are saved in this computer's secure store. Do not share your API hash.</p>
      </form>
    </Frame>
  )
}

function Login() {
  const { busy, error, run, setError } = useAction()
  const [step, setStep] = useState<LoginStep | null>(null)
  const [phone, setPhone] = useState('')
  const [value, setValue] = useState('')
  const go = (fn: () => Promise<LoginStep>) => (e: FormEvent) => {
    e.preventDefault()
    void run(async () => { setStep(await fn()); setValue('') })
  }
  const back = () => { setStep(null); setValue(''); setError(null) }

  if (step?.next === 'code')
    return (
      <Frame step={1} title="Enter your code">
        <p>Telegram sent a code for {phone} by {step.via}.</p>
        <form onSubmit={go(() => api.submitCode(value))}>
          <label>Code<input key="code" className="code" value={value} onChange={(e) => setValue(e.target.value)} inputMode="numeric" autoComplete="one-time-code" autoFocus required /></label>
          <Err text={error} />
          <div className="row"><button className="primary" disabled={busy}>Sign in</button><button type="button" onClick={back}>Use another number</button></div>
        </form>
      </Frame>
    )
  if (step?.next === 'password')
    return (
      <Frame step={1} title="Enter your Telegram password">
        <p>Your account has two-step verification turned on.{step.hint && <> Your hint: <b>{step.hint}</b></>}</p>
        <form onSubmit={go(() => api.submitPassword(value))}>
          <label>Password<input key="password" type="password" value={value} onChange={(e) => setValue(e.target.value)} autoFocus required /></label>
          <Err text={error} />
          <button className="primary" disabled={busy}>Sign in</button>
        </form>
      </Frame>
    )
  return (
    <Frame step={1} title="Sign in to Telegram">
      <p>Use the phone number of the account that will hold your files.</p>
      <form onSubmit={go(() => api.sendCode(phone))}>
        <label>Phone number, with country code<input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+44 7700 900123" autoFocus required /></label>
        <Err text={error} />
        <div className="row"><button className="primary" disabled={busy}>{busy ? 'Contacting Telegram' : 'Send code'}</button><button type="button" onClick={() => void run(api.resetApiKeys)}>Change API details</button></div>
      </form>
    </Frame>
  )
}

function Vault({ existing }: { existing: boolean }) {
  const { busy, error, run, setError } = useAction()
  const [restore, setRestore] = useState(existing)
  const [key, setKey] = useState('')
  useEffect(() => { if (existing) setRestore(true) }, [existing])
  if (restore)
    return (
      <Frame step={2} title="Enter your recovery key">
        <p>{existing ? 'This account already holds Stashgram files. Enter the recovery key you saved to open them here.' : 'Enter the recovery key from your other computer.'}</p>
        <form onSubmit={(e) => { e.preventDefault(); void run(() => api.restoreVault(key)) }}>
          <label>Recovery key<textarea className="mono" rows={3} value={key} onChange={(e) => setKey(e.target.value)} spellCheck={false} autoFocus required /></label>
          <Err text={error} />
          <div className="row"><button className="primary" disabled={busy}>Open my files</button>{!existing && <button type="button" onClick={() => { setRestore(false); setError(null) }}>Back</button>}</div>
        </form>
      </Frame>
    )
  return (
    <Frame step={2} title="Create your encryption key">
      <p>This key locks every file before it leaves your computer. Telegram never sees it, and neither do we.</p>
      <Err text={error} />
      <div className="row"><button className="primary" disabled={busy} onClick={() => void run(api.createVault)}>Create my key</button><button onClick={() => setRestore(true)}>I already have a key</button></div>
    </Frame>
  )
}

export function KeyCard() {
  const [key, setKey] = useState('')
  const toast = useToast()
  useEffect(() => { void api.getRecoveryKey().then(setKey) }, [])
  return (
    <>
      <div className="keycard mono" data-testid="recovery-key">{key.split('-').map((g, i) => <span key={i}>{g}</span>)}</div>
      <div className="row">
        <button onClick={() => void api.saveRecoveryKey().then((ok) => ok && toast('Recovery key saved'), (e: Error) => toast(e.message, true))}>Save as file</button>
        <button onClick={() => void api.copyRecoveryKey().then(() => toast('Recovery key copied'))}>Copy</button>
      </div>
    </>
  )
}

export function RecoveryKey() {
  const [sure, setSure] = useState(false)
  return (
    <Frame step={2} title="Save your recovery key">
      <p>You need this key to open your files on another computer, or if this one breaks. <b>Nobody can reset it for you.</b> Print it, or keep it in a password manager.</p>
      <KeyCard />
      <label className="check"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> I have saved my key somewhere safe</label>
      <button className="primary" disabled={!sure} onClick={() => void api.confirmRecoverySaved()}>Open my drive</button>
    </Frame>
  )
}

export function Onboarding({ state }: { state: AppState }) {
  const [started, setStarted] = useState(state.phase !== 'setup')
  if (state.phase === 'setup') return started ? <Keys onBack={() => setStarted(false)} /> : <Welcome onStart={() => setStarted(true)} />
  if (state.phase === 'login') return <Login />
  return <Vault existing={state.existingVault} />
}
