@echo off
chcp 65001 >nul
title Tebak Kata Multiplayer
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js belum terpasang. Unduh di https://nodejs.org lalu jalankan lagi file ini.
  pause
  exit /b
)
start "" http://localhost:3000/gm
node server.js
pause
