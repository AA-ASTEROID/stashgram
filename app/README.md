# Stashgram

Encrypted file storage in your own Telegram Saved Messages, for Windows and macOS.

Made by AA ASTEROID INC.

## Set up

Stashgram walks you through these steps the first time you open it. A short guide follows, and the Help page has it again later.

1. Install and open Stashgram.
2. Get a free API ID and hash from https://my.telegram.org (API development tools) and enter them.
3. Sign in with your phone number and the code Telegram sends you.
4. Create your key and **save the recovery key**. You need it to open your files on another computer. Nobody can reset it.

## Good to know

- Files, names and folders are encrypted (AES-256-GCM) before upload. Telegram can still see the size, time and number of uploads.
- Large files are split into 512 MB parts, so there is no 2 GB limit per file.
- On another computer, sign in to the same account and enter the recovery key. Press Refresh to pick up changes made elsewhere.
- Drive shows your files as a read-only drive. Windows limits files opened this way to 50 MB by default. Downloads have no such limit.
- Your login and key are kept in the Windows or macOS secure store, in `%APPDATA%\Stashgram` or `~/Library/Application Support/Stashgram`.
- Do not delete the `sg1-` documents in Saved Messages. They are your files.

## First launch warnings

The installers are not signed with a paid developer certificate.

- **Windows:** if SmartScreen appears, choose More info, then Run anyway.
- **macOS:** unzip, move Stashgram to Applications, then run this in Terminal once:

  ```
  xattr -cr /Applications/Stashgram.app && codesign --force --deep --sign - /Applications/Stashgram.app
  ```

  To remove this step for other people, build on a Mac with an Apple Developer ID certificate and notarization.

## Develop

Needs Node.js 24 or newer.

| Command | What it does |
| --- | --- |
| `npm ci` | Install dependencies |
| `npm run dev` | Run the app with live reload |
| `npm test` | Engine, encryption and drive tests |
| `npm run test:app` | Drives the real window against a temporary folder instead of Telegram |
| `npm run dist:win` | Windows installer (Intel and ARM) |
| `npm run dist:mac` | macOS disk images. Run on a Mac |
| `npm run dist:mac-from-windows` | macOS zips, built on Windows |

`.github/workflows/release.yml` builds both on GitHub.

`src/main` holds the engine (`engine.ts`), encryption (`crypto.ts`), Telegram (`telegram.ts`) and drive (`webdav.ts`, `drive.ts`). `src/renderer` is the interface.
