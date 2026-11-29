@echo off
chcp 65001 >nul
rem 进入 Android 桌面
cd /d "%~dp0"
start "" "%~dp0zhulightApk.exe"
