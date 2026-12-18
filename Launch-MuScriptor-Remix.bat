@echo off
title MuScriptor Studio Remix
cd /d "E:\Users\lillemt\source\repos\MuScriptor" || goto error
if not exist "start-studio.bat" goto error
call "start-studio.bat"
if errorlevel 1 pause
exit /b
:error
echo MuScriptor Studio Remix launcher not found. Check the repository path.
pause
exit /b 1
