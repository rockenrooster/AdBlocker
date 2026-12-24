@echo off
rem Re-download all filter lists and update the installed extension
rem (release\AdBlocker; dist\ if there is no release yet).
rem AdBlocker reloads itself to use them (at the next browser start, or when
rem the computer is idle); or click its reload button in chrome://extensions.
rem For daily automatic updates: powershell -ExecutionPolicy Bypass -File tools\auto-update.ps1 -Install
cd /d "%~dp0"
node tools\update.mjs
if errorlevel 1 (
    echo.
    echo Update failed: the extension was left unchanged.
    pause
    exit /b 1
)
echo.
echo Done.
pause
