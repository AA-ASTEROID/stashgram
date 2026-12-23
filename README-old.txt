Rantgram Connect — installers folder
====================================

WINDOWS (this machine)
  windows\RantgramConnect_native\RantgramConnect.exe
       ← double-click this. Opens a real native desktop window
          (no browser tab, no browser chrome). All 5 operations
          are buttons inside the window: Upload, Download, Delete,
          Resync, Mount/Unmount. Plus bot auto-signal checkbox.

  windows\RantgramConnect\RantgramConnect.exe
       ← the browser-based build (kept for reference)

  windows\installer.iss
       ← Inno Setup script → compile to real Setup .exe
         (winget install JRSoftware.InnoSetup, then right-click → Compile)

  windows\icon.ico

MACOS (run on a Mac)
  mac\build_rantgram_app.sh   — run once on a Mac → produces Rantgram.app
                                 (native window via pywebview) + zip
  mac\mac-src\                — sources the builder uses

SETUP (both platforms, all in the UI — zero terminal)
  1. Get TG_API_ID and TG_API_HASH from my.telegram.org → API development tools
  2. Create .env next to the exe (copy of .env.example included; fill the two keys)
  3. Double-click the exe → native window opens → click Login → enter code from Telegram
  4. Use the UI:
     - Upload file → picks file, optional virtual path, tick "Auto-signal bot" to ping bot
     - Download → click file → "dl" button → prompts for save location
     - Delete → "rm" button → confirms, optional keep Telegram messages
     - Resync → rebuilds local index from Telegram manifests
     - Mount → opens native drive letter (R: on Windows, /mnt/rantgram Linux, ~/rantgram macOS)
     - Unmount → removes the drive

BOT AUTO-SIGNALS (optional)
  1. Create bot with @BotFather, copy token
  2. Set BOT_TOKEN and BOT_PEER_ID in .env
  3. Tick "Auto-signal bot" when uploading — every part stored sends bot a message
     with vpath, part index, message ID

No terminal needed for any of this. Just double-click the exe.