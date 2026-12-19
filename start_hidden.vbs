' Starts Meeting Hub in the background with NO window (cannot be closed by mistake)
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = dir
sh.Run "cmd /c """ & dir & "\run_meetinghub.bat""", 0, False
