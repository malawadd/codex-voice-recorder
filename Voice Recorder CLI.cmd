@echo off
setlocal
set "RECORDER_NODE=%~dp0.runtime\node.exe"
if not exist "%RECORDER_NODE%" set "RECORDER_NODE=node.exe"
"%RECORDER_NODE%" "%~dp0cli.mjs" %*
exit /b %errorlevel%
