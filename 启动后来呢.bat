@echo off
setlocal
chcp 65001 >nul
title Houlaine Quick Start
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js 22+ is required. Please install Node.js first.
  pause
  exit /b 1
)

node "%~dp0scripts\quick-start.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
  echo.
  echo Press any key to close this window...
  pause >nul
)
exit /b %EXIT_CODE%
