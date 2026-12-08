@echo off
setlocal DisableDelayedExpansion
for /f "tokens=2 delims=:" %%C in ('chcp') do set "OLD_CP=%%C"
chcp 65001 >nul
title AI Projection - Welcome
echo.
echo      ┌───┐
echo   ╭──┘   └──╮    AI自動投影
echo   │  •‿•  ● │    はじめてのセットアップ / Welcome to your workstation
echo   ╰─────────╯
echo   ------------------------------------------------------------
echo   このPCに検査用ソフトとデスクトップアイコンを準備します。
echo   Setup installs the inspection software and creates your desktop shortcut.
echo.
call "%~dp0prepare_lan.bat"
if errorlevel 1 goto :failed
call "%~dp0create_desktop_shortcut.bat" "%~1"
if errorlevel 1 goto :failed
echo.
echo   ソフトの準備完了！「AI自動投影」から起動してください。
echo   Software setup complete! Open the AI自動投影 camera shortcut to begin.
if not exist "%~dp0models\sam_vit_b_01ec64.pth" echo   輪郭抽出の前に models フォルダーにSAMのモデルを配置してください。
echo   実機撮影の前にカメラドライバーと接続をご確認ください。
set "RESULT=0"
goto :finish

:failed
echo.
echo   セットアップは完了していません。上のメッセージをご確認ください。
echo   Setup is incomplete. Check the message above before trying again.
set "RESULT=1"
:finish
pause
chcp %OLD_CP% >nul
exit /b %RESULT%
