@echo off
cd /d "%~dp0"
start "Spotify Intro Quiz Dev Server" cmd /k "npm run dev"
timeout /t 3 > nul
start http://127.0.0.1:3000
