#!/bin/bash
# ---------------------------------------------------------------
# Rantgram Connect — macOS app builder
# Run once on any Mac; produces Rantgram.app (double-clickable)
# and a distributable RantgramConnect-macOS.zip
#
# Requirements: Python 3.10+, pip. No other tooling needed.
# ---------------------------------------------------------------
set -e
cd "$(dirname "$0")"

echo "==> 1/5 Installing build deps"
python3 -m pip install --quiet pyinstaller flask python-dotenv telethon cryptography

echo "==> 2/5 Copying sources"
# Sources are shipped next to this script in mac-src/
SRC="$(pwd)/mac-src"
test -f "$SRC/app.py" || { echo "mac-src/ missing — keep it next to this script"; exit 1; }

echo "==> 3/5 Building Rantgram.app"
python3 -m PyInstaller \
  --noconfirm --clean \
  --windowed --name "Rantgram" \
  --add-data "$SRC/templates:templates" \
  --add-data "$SRC/rantgram:rantgram" \
  --hidden-import telethon \
  --hidden-import cryptography.hazmat.primitives.ciphers.aead \
  --hidden-import dotenv \
  "$SRC/launcher.py"

echo "==> 4/5 Adding .env template"
cp "$SRC/.env.example" dist/Rantgram.app/Contents/Resources/.env.example || true

echo "==> 5/5 Zipping for distribution"
cd dist
zip -qry RantgramConnect-macOS.zip Rantgram.app
cd ..

echo ""
echo "Done."
echo "  App:   $(pwd)/dist/Rantgram.app      (double-click to run)"
echo "  Share: $(pwd)/dist/RantgramConnect-macOS.zip"
