@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is missing. Install the LTS version from https://nodejs.org, then open this file again.
  pause
  exit /b 1
)
node bin\discord-cli.js %*
if "%~1"=="" pause
