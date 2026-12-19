@echo off
setlocal
cd /d "%~dp0"
title RIS/PACS Launcher

echo [1/4] Checking Docker Engine...
docker info >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Docker Desktop is not running or still initializing.
    echo Open Docker Desktop, wait until it shows "Engine running", then run this file again.
    pause
    exit /b 1
)

echo [2/4] Starting Orthanc PACS...
docker compose up -d
if errorlevel 1 (
    echo [ERROR] docker compose failed. Check Docker Desktop and orthanc logs.
    pause
    exit /b 1
)

echo [3/4] Clearing old process on port 3001...
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 3001 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }"

echo [4/4] Starting RIS Production Server (Port 3001)...
cd /d "%~dp0backend"
if not exist "dist\index.js" (
    echo [ERROR] backend\dist\index.js not found. Run "npm run build" in backend first.
    pause
    exit /b 1
)

set "NODE_ENV=production"
start "RIS Production Server" cmd /k "node dist/index.js"

echo Waiting for /health (database + Orthanc)...
set /a tries=0
:wait_health
timeout /t 2 /nobreak >nul
curl.exe -fsS http://127.0.0.1:3001/health >nul 2>&1
if not errorlevel 1 goto server_ready
set /a tries+=1
if %tries% lss 15 goto wait_health

echo [WARNING] /health did not return OK within 30s.
echo Check the "RIS Production Server" window for errors.
pause
exit /b 1

:server_ready
echo Server is ready. Opening http://localhost:3001 ...
start "" "http://localhost:3001"
exit /b 0