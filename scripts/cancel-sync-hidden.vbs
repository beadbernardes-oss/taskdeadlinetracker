' Roda a sincronização do Cancelled Order Lens sem abrir janela (usado pelo Agendador de Tarefas do Windows)
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
CreateObject("WScript.Shell").Run "cmd /c node """ & dir & "\cancel-sync.mjs""", 0, True
