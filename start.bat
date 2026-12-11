@echo off
title AutoSpaceNews
cd /d "%~dp0"

echo ================================================
echo   AutoSpaceNews (ASN) - Starting...
echo ================================================
echo.

if not exist ".venv\Scripts\python.exe" (
    echo [ERROR] Virtual environment not found in %~dp0
    echo Create it first:  python -m venv .venv
    echo Then:             .venv\Scripts\python.exe -m pip install -r requirements.txt
    pause
    exit /b 1
)

echo [1/1] Starting service...
echo.
.venv\Scripts\python.exe asn_main.py

pause
