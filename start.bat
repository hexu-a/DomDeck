@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Starting DomDeck 1920x1080 HTML PPT Editor...
start "" http://127.0.0.1:8765/
python server.py
pause
