@echo off
cd /d "%~dp0"
title RIS/PACS Local Server

echo [1/3] Starting Orthanc PACS...
docker compose up -d orthanc

echo [2/3] Starting Backend (Port 3001)...
start "RIS Backend" cmd /k "cd /d "%~dp0backend" && npm run dev"

echo [3/3] Starting Frontend (Port 5173)...
start "RIS Frontend" cmd /k "cd /d "%~dp0frontend" && npm run dev"

timeout /t 5 /nobreak >nul
start http://localhost:5173
exit