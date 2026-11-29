@echo off
chcp 65001 >nul
title zhulightApk 卸载
echo.
echo  zhulightApk 卸载
echo  ────────────────────────────────
echo  便携版：程序和数据在同一个文件夹里（data\）。
echo  卸载 = 删除整个文件夹：程序、Android 数据、运行时、设置一并清除。
echo.
echo  1. 删除整个便携包（不可撤销）
echo  2. 取消
echo.
set /p CH=请输入 1/2: 
if "%CH%"=="1" goto GO
goto END

:GO
echo.
echo 警告：将删除整个便携包（程序 + Android 数据 + 运行时 + 设置），不可撤销。
set /p OK=确认请输入 yes: 
if /i not "%OK%"=="yes" goto END
echo.
echo 正在卸载...
"%~dp0zhulightApk.exe" --uninstall
goto END

:END
timeout /t 8 /nobreak >nul
