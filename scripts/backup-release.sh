#!/usr/bin/env bash
# YARI release backup — har release se pehle chalao.
# Current project ka zip version ke naam se banata hai:
#   ~/workspace/your_files/yari/releases/yari-v<version>-<date>.zip
# Rollback ke time yahi zip khol kar files GitHub par dobara
# upload kar do (README "Update & Rollback" dekho).
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(python3 -c "import json;print(json.load(open('$PROJECT_DIR/version.json'))['version'])")"
DATE="$(date +%Y%m%d-%H%M)"
OUT_DIR="$HOME/workspace/your_files/yari/releases"
OUT="$OUT_DIR/yari-v${VERSION}-${DATE}.zip"

mkdir -p "$OUT_DIR"
cd "$PROJECT_DIR"
# Sirf app files; node_modules/.git jaisi cheezein nahi.
zip -r -q "$OUT" \
  index.html manifest.webmanifest sw.js version.json \
  firestore.rules storage.rules firebase.json README.md \
  css js icons scripts tools \
  -x "*/__pycache__/*" "*.pyc"
echo "Backup ban gaya: $OUT"
ls -lh "$OUT"
