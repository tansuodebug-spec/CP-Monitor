@echo off
title LLM Usage Monitor
cd /d "%~dp0"
echo ============================================
echo  LLM Usage Monitor (visible console)
echo  Closing this window = stopping the monitor.
echo  Do NOT minimize-then-close by accident.
echo  Dashboard: http://127.0.0.1:5590
echo ============================================
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Install Node 22.13+ from https://nodejs.org
  echo.
  pause
  exit /b 1
)
node server\index.js %*
echo.
echo [Service stopped] Press any key to close...
pause >nul
