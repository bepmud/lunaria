@echo off
cd /d "%~dp0"
set "PORT=3210"
set "HOST=127.0.0.1"
if not "%~1"=="" goto connect
node server.mjs --open
pause
exit /b
:connect
set "url=%~1"
start "" msedge.exe --app="%url%"