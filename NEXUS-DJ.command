#!/bin/bash
# macOS one-click launcher (double-click in Finder). Same steps as NEXUS-DJ.bat.
cd "$(dirname "$0")" || exit 1
URL=http://localhost:5173
command -v node >/dev/null || { echo "Install Node.js LTS from https://nodejs.org"; open https://nodejs.org; read -r; exit 1; }
if ! curl -s -o /dev/null "$URL"; then
  [ -d .git ] && command -v git >/dev/null && git pull --ff-only
  HASH=$(shasum -a 256 package-lock.json | cut -d' ' -f1)
  if [ ! -d node_modules ] || [ "$HASH" != "$(cat node_modules/.nexus-lock-hash 2>/dev/null)" ]; then
    npm install || { read -r; exit 1; }
    echo "$HASH" > node_modules/.nexus-lock-hash
  fi
  nohup npm run dev -- --strictPort > /tmp/nexus-dj.log 2>&1 &
  for _ in $(seq 60); do sleep 1; curl -s -o /dev/null "$URL" && break; done
fi
for app in "Google Chrome" "Microsoft Edge"; do
  if [ -d "/Applications/$app.app" ]; then open -na "$app" --args --app="$URL"; exit 0; fi
done
open "$URL"
