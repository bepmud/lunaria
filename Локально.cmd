@echo off
cd /d "%~dp0"
set "PORT=3210"
set "HOST=127.0.0.1"
node server.mjs --open
pause