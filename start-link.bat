@echo off
title MRI Public Link Launcher

echo [1/3] Starting Orthanc PACS (Docker)...
docker compose up -d

echo [2/3] Starting Unified Server on Port 3001...
start "MRI Server" cmd /k "cd /d %~dp0backend && npm run dev"

echo Waiting 4 seconds for server to start...
timeout /t 4 /nobreak >nul

echo [3/3] Creating Public HTTPS Link...
echo Copy the https://....trycloudflare.com link below and send it to the staff:
echo.
cloudflared tunnel --url http://localhost:3001