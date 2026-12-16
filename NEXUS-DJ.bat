@echo off
setlocal EnableExtensions
title NEXUS DJ
cd /d "%~dp0"
set "URL=http://localhost:5173"

rem ---- Node.js is required ----
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install the LTS version from https://nodejs.org and run this again.
  start "" https://nodejs.org
  pause
  exit /b 1
)

rem ---- Already running? Just open the window ----
curl.exe -s -o nul "%URL%" >nul 2>nul
if not errorlevel 1 goto open

rem ---- Update from GitHub when this is a git checkout ----
if exist ".git" (
  where git >nul 2>nul
  if not errorlevel 1 (
    echo Checking for updates...
    git pull --ff-only
  )
)

rem ---- Install dependencies only when needed ----
set "NEED_INSTALL="
if not exist "node_modules" set "NEED_INSTALL=1"
for /f "delims=" %%H in ('certutil -hashfile package-lock.json SHA256 ^| findstr /v ":"') do if not defined LOCKHASH set "LOCKHASH=%%H"
set "OLDHASH="
if exist "node_modules\.nexus-lock-hash" set /p OLDHASH=<"node_modules\.nexus-lock-hash"
if not "%LOCKHASH%"=="%OLDHASH%" set "NEED_INSTALL=1"
if defined NEED_INSTALL (
  echo Installing dependencies, this takes a minute the first time...
  call npm install
  if errorlevel 1 (
    echo npm install failed. See the messages above.
    pause
    exit /b 1
  )
  > "node_modules\.nexus-lock-hash" echo %LOCKHASH%
)

rem ---- Stem model (retry if the download during install failed) ----
if not exist "public\models\htdemucs.onnx" (
  echo Downloading the stem separation model, about 170 MB...
  call npm run stems:model
)

rem ---- Start the app server in its own minimised window ----
echo Starting NEXUS DJ...
start "NEXUS DJ server (close this window to quit)" /min cmd /c "npm run dev -- --strictPort"

set /a TRIES=0
:wait
timeout /t 1 /nobreak >nul
curl.exe -s -o nul "%URL%" >nul 2>nul
if not errorlevel 1 goto open
set /a TRIES+=1
if %TRIES% lss 60 goto wait
echo The server did not start. Open the "NEXUS DJ server" window to see why.
pause
exit /b 1

:open
rem ---- Open in Chrome or Edge as an app window (MIDI, HID and folder access need Chromium) ----
set "BROWSER="
for %%B in (
  "%ProgramFiles%\Google\Chrome\Application\chrome.exe"
  "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
  "%LocalAppData%\Google\Chrome\Application\chrome.exe"
  "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
  "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
) do if not defined BROWSER if exist %%B set "BROWSER=%%~B"
if defined BROWSER (
  start "" "%BROWSER%" --app=%URL% --autoplay-policy=no-user-gesture-required
) else (
  start "" %URL%
)
exit /b 0
