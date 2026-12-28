@echo off
cd /d "%~dp0"
set "HOST=0.0.0.0"
set "PORT=3210"
echo Lunaria LAN - trusted private network only. Close this window to stop.
node server.mjs --open
pause