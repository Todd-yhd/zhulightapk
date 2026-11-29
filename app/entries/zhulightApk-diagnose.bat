@echo off
chcp 65001 >nul
rem 导出诊断报告到 data\logs 目录
cd /d "%~dp0"
"%~dp0zhulightApk.exe" --diagnose
echo.
echo 报告已写入 %~dp0data\logs\
pause
