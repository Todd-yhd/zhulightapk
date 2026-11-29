@echo off
chcp 65001 >nul
rem 停止 Android 引擎（释放内存）
cd /d "%~dp0"
"%~dp0zhulightApk.exe" --stop
timeout /t 2 >nul
