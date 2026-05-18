Option Explicit

Dim shell
Dim fso
Dim scriptDir
Dim repo
Dim runner
Dim command
Dim exitCode

Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
repo = fso.GetParentFolderName(scriptDir)
runner = fso.BuildPath(scriptDir, "run-due-jobs.ps1")

shell.CurrentDirectory = repo

command = "powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File " & Quote(runner)
exitCode = shell.Run(command, 0, True)

WScript.Quit exitCode

Function Quote(value)
  Quote = Chr(34) & value & Chr(34)
End Function
