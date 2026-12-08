# Cria a tarefa do Windows que atualiza o Cancelled Order Lens todo dia (9h e 13h).
# O Hive tem um dia de atraso: a rodada das 9h traz o dia anterior; a das 13h pega o que chegou atrasado.
# Para remover depois: Unregister-ScheduledTask -TaskName "Tracker - Cancelled Order Lens"
$vbs = Join-Path $PSScriptRoot "cancel-sync-hidden.vbs"
$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "`"$vbs`""
$triggers = @((New-ScheduledTaskTrigger -Daily -At 9:00am), (New-ScheduledTaskTrigger -Daily -At 1:00pm))
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 1) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName "Tracker - Cancelled Order Lens" -Description "Busca no Hive os cancelamentos das lojas integradas por API e envia para o Tracker (9h e 13h)" -Action $action -Trigger $triggers -Settings $settings -Force | Out-Null
Write-Host ""
Write-Host "Pronto! O Cancelled Order Lens vai se atualizar sozinho todo dia, as 9h e as 13h." -ForegroundColor Green
Write-Host "Pode fechar esta janela."
Read-Host "Aperte Enter para fechar"
