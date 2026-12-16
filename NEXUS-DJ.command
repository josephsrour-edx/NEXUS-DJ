#!/bin/bash
# macOS one-click launcher (double-click in Finder). Same steps as NEXUS-DJ.bat:
# update to the latest version, install what changed (incl. the stem model), start, open.
cd "$(dirname "$0")" || exit 1
URL=http://localhost:5173
REPO=josephsrour-edx/nexus-dj
PIDFILE="${TMPDIR:-/tmp}/nexus-dj.pid"
LOG="${TMPDIR:-/tmp}/nexus-dj.log"
pause() { echo; read -r -p "Press Return to close." _; }

command -v node >/dev/null || { echo "Node.js is not installed. Install the LTS version from https://nodejs.org and run this again."; open https://nodejs.org; pause; exit 1; }

# ---- Update to the latest version ----
echo "Checking for updates..."
BEFORE=$(cat .nexus-version 2>/dev/null)
if [ -d .git ] && git --version >/dev/null 2>&1; then
  git pull --ff-only || echo "Could not update with git (local changes?). Starting the current version."
  git rev-parse HEAD > .nexus-version 2>/dev/null
else
  # Folder came from a zip (or git is not installed): fetch the latest source from GitHub.
  LATEST=$(curl -fsSL -H 'Accept: application/vnd.github.sha' "https://api.github.com/repos/$REPO/commits/main" 2>/dev/null)
  if [ -n "$LATEST" ] && [ "$LATEST" != "$BEFORE" ]; then
    if curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$LATEST" -o "${TMPDIR:-/tmp}/nexus-dj.tgz" \
       && tar -xzf "${TMPDIR:-/tmp}/nexus-dj.tgz" --strip-components=1 -C .; then
      echo "$LATEST" > .nexus-version
      chmod +x NEXUS-DJ.command 2>/dev/null
      echo "Updated to the latest version."
    else
      echo "Could not download the update. Starting the current version."
    fi
  fi
fi
UPDATED=0; [ "$(cat .nexus-version 2>/dev/null)" != "$BEFORE" ] && UPDATED=1

# ---- An old copy is still running after an update? Stop it so the new code loads ----
if [ "$UPDATED" = 1 ] && [ -f "$PIDFILE" ]; then
  OLD=$(cat "$PIDFILE"); pkill -P "$OLD" 2>/dev/null; kill "$OLD" 2>/dev/null; rm -f "$PIDFILE"
  # vite may outlive npm: free the port too
  lsof -ti tcp:5173 -sTCP:LISTEN 2>/dev/null | xargs kill 2>/dev/null; sleep 1
fi

if ! curl -s -o /dev/null "$URL"; then
  # ---- Install dependencies only when package-lock.json changed ----
  HASH=$(shasum -a 256 package-lock.json | cut -d' ' -f1)
  if [ ! -d node_modules ] || [ "$HASH" != "$(cat node_modules/.nexus-lock-hash 2>/dev/null)" ]; then
    echo "Installing dependencies, this takes a minute the first time (the stem AI model is ~170 MB)..."
    npm install || { echo "npm install failed. See the messages above."; pause; exit 1; }
    echo "$HASH" > node_modules/.nexus-lock-hash
  fi
  # ---- Stem model (retry if the download during install failed) ----
  if [ ! -s public/models/htdemucs.onnx ]; then
    echo "Downloading the stem separation model (~170 MB)..."
    npm run stems:model || echo "Stem model download failed: the app runs, stems stay off until the next launch."
  fi
  echo "Starting NEXUS DJ..."
  nohup npm run dev -- --strictPort > "$LOG" 2>&1 &
  echo $! > "$PIDFILE"
  for _ in $(seq 60); do sleep 1; curl -s -o /dev/null "$URL" && break; done
  curl -s -o /dev/null "$URL" || { echo "The server did not start. Log: $LOG"; tail -20 "$LOG"; pause; exit 1; }
fi

# ---- Open in Chrome or Edge as an app window (MIDI, HID and folder access need Chromium) ----
for app in "Google Chrome" "Microsoft Edge"; do
  if [ -d "/Applications/$app.app" ]; then open -na "$app" --args --app="$URL" --autoplay-policy=no-user-gesture-required; exit 0; fi
done
open "$URL"
