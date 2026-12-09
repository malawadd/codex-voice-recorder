@echo off
setlocal
set "RECORDER_NODE=%~dp0.runtime\node.exe"
if not exist "%RECORDER_NODE%" set "RECORDER_NODE=node.exe"
"%RECORDER_NODE%" "%~dp0server.mjs" --open
if errorlevel 1 (
    echo.
    echo Voice Recorder could not start. See README.md for setup help.
    pause
    exit /b 1
)
