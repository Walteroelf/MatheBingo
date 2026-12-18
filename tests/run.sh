#!/bin/bash
# Tests im Browser ohne Fenster laufen lassen: bash tests/run.sh
cd "$(dirname "$0")/.."
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
OUT=$("$CHROME" --headless=new --disable-gpu --virtual-time-budget=4000 --user-data-dir="${TMPDIR:-/tmp}/mb-tests-profil" --dump-dom "file://$PWD/tests/test.html" 2>/dev/null)
echo "$OUT" | sed -n '/<pre id="out">/,/<\/pre>/p' | sed 's/<[^>]*>//g' | grep -v '^ok ' 
RESULT=$(echo "$OUT" | grep -o '<div id="result">[^<]*' | sed 's/<div id="result">//')
echo "$RESULT"
case "$RESULT" in GRÜN*) exit 0 ;; *) exit 1 ;; esac
