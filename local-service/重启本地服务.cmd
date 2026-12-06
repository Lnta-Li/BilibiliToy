@echo off
setlocal
chcp 65001 >nul 2>nul
title Restart BilibiliToy local service (8094)
echo Restarting local service on http://127.0.0.1:8094 ...
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0restart-8094.ps1"
if errorlevel 1 (
  echo.
  echo [ERROR] restart script exited with an error. Check the output above.
)
echo.
pause
