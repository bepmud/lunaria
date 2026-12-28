@echo off
cd /d "%~dp0"
set "url=https://lunaria-olgr.onrender.com/"
if not "%~1"=="" set "url=%~1"
start "" msedge.exe --app="%url%"