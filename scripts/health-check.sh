#!/usr/bin/env bash
# YARI live health check — deploy ke baad chalao.
# Live site ki main files 200 hain ya nahi, aur live version
# local version.json se match karta hai ya nahi, ye batata hai.
# Usage: scripts/health-check.sh [base-url]
set -uo pipefail

BASE="${1:-https://example.github.io/YARI}"  # apni live URL argument me do
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
FAIL=0

check() {
  local path="$1"
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$BASE/$path?cb=$(date +%s)")"
  if [ "$code" = "200" ]; then
    echo "OK   $path ($code)"
  else
    echo "FAIL $path ($code)"
    FAIL=1
  fi
}

echo "Live check: $BASE"
for f in "" "index.html" "manifest.webmanifest" "sw.js" "version.json" \
         "css/styles.css" "js/app.js" "js/main.js" "js/version.js" \
         "js/update.js" "js/safety.js" "js/i18n.js" "icons/icon-192.png"; do
  check "$f"
done

LOCAL_VERSION="$(python3 -c "import json;print(json.load(open('$PROJECT_DIR/version.json'))['version'])" 2>/dev/null || echo "?")"
LIVE_VERSION="$(curl -s --max-time 15 "$BASE/version.json?cb=$(date +%s)" | python3 -c "import json,sys;print(json.load(sys.stdin)['version'])" 2>/dev/null || echo "?")"
echo "Local version: $LOCAL_VERSION"
echo "Live version:  $LIVE_VERSION"
if [ "$LOCAL_VERSION" != "$LIVE_VERSION" ]; then
  echo "FAIL version match nahi hai — deploy abhi pura nahi hua ya purana version live hai."
  FAIL=1
else
  echo "OK   version match"
fi

if [ "$FAIL" = "0" ]; then
  echo "Health check PASS — live site sahi chal raha hai."
else
  echo "Health check FAIL — upar wali FAIL lines dekho. Rollback ke liye README 'Update & Rollback'."
fi
exit "$FAIL"
