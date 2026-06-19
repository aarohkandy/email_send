Option Explicit

Dim shell, fso, scriptDir, runner, command, index

Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
runner = fso.BuildPath(scriptDir, "scheduler-smoke-hit.ps1")
command = "powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File " & Quote(runner)

For index = 0 To WScript.Arguments.Count - 1
  command = command & " " & Quote(WScript.Arguments(index))
Next

WScript.Quit shell.Run(command, 0, True)

Function Quote(value)
  Quote = """" & Replace(CStr(value), """", "\""") & """"
End Function
