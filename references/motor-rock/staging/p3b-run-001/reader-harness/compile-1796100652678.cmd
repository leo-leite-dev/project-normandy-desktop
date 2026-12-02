@echo off
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul
if errorlevel 1 exit /b %errorlevel%
"C:\Program Files\Microsoft Visual Studio\18\Community\VC\Tools\MSVC\14.51.36231\bin\Hostx64\x64\cl.exe" "/nologo" "/std:c++17" "/EHsc" "/utf-8" "/W4" "/I" "C:\Users\Sille\Desktop\Projetos\normandy-desktop-3d\references\motor-rock\p3b-harness" "C:\Users\Sille\Desktop\Projetos\normandy-desktop-3d\references\motor-rock\p3b-harness\read-r3d.cpp" "D:\Projetos\Games\Motor-Rock\src\Rock3dEngine\source\res\R3DFile.cpp" "/Fo:C:\Users\Sille\Desktop\Projetos\normandy-desktop-3d\references\motor-rock\staging\p3b-run-001\reader-harness\obj\\" "/Fe:C:\Users\Sille\Desktop\Projetos\normandy-desktop-3d\references\motor-rock\staging\p3b-run-001\reader-harness\r3d-reader-harness.exe"
exit /b %errorlevel%
