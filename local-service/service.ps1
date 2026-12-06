# BilibiliToy 本机 8094 常驻服务管理脚本（计划任务方式，无需第三方依赖）
# 用法（管理员 PowerShell）：
#   powershell -NoProfile -ExecutionPolicy Bypass -File local-service\service.ps1 -Action install
#   powershell -NoProfile -ExecutionPolicy Bypass -File local-service\service.ps1 -Action start|stop|restart|status|uninstall
param(
  [ValidateSet('install', 'start', 'stop', 'restart', 'status', 'uninstall')]
  [string]$Action = 'status'
)

$ErrorActionPreference = 'Stop'
$taskName = 'BilibiliToy-8094'
$root = 'E:\WorkBuddy\BilibiliToy'
$runner = Join-Path $root 'local-service\run-8094.ps1'
$powershell = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'

# 用 8094 的监听者定位服务进程，避免误伤其他也叫 server.mjs 的程序。
function Get-LobbyPid {
  @(Get-NetTCPConnection -LocalPort 8094 -State Listen -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty OwningProcess -Unique) | Where-Object { $_ -gt 0 }
}
function Stop-LobbyProcess {
  foreach ($procId in Get-LobbyPid) {
    Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
    Write-Output ("已结束 8094 监听进程 PID " + $procId)
  }
}

switch ($Action) {
  'install' {
    if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
      Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    }
    $action = New-ScheduledTaskAction -Execute $powershell `
      -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}"' -f $runner) `
      -WorkingDirectory $root
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
      -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
      -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings `
      -Principal $principal -Description 'BilibiliToy 本机大厅服务 127.0.0.1:8094（开机自启，node server.mjs）' | Out-Null
    Write-Output "已注册计划任务 $taskName（开机启动，SYSTEM 身份）"
  }
  'start' {
    Start-ScheduledTask -TaskName $taskName
    Write-Output "已启动 $taskName"
  }
  'stop' {
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Stop-LobbyProcess
    Write-Output "已停止 $taskName"
  }
  'restart' {
    & $PSCommandPath -Action stop
    Start-Sleep -Seconds 2
    & $PSCommandPath -Action start
  }
  'status' {
    $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    if (-not $task) { Write-Output "未安装：$taskName"; break }
    $info = Get-ScheduledTaskInfo -TaskName $taskName
    Write-Output ("任务状态：" + $task.State + "  上次结果：" + $info.LastTaskResult + "  上次运行：" + $info.LastRunTime)
    $proc = @(Get-LobbyPid)
    if ($proc.Count) { $proc | ForEach-Object { Write-Output ("8094 监听 PID " + $_) } } else { Write-Output '未发现 8094 监听进程' }
    try {
      $response = Invoke-WebRequest -Uri 'http://127.0.0.1:8094/' -UseBasicParsing -TimeoutSec 5
      Write-Output ("HTTP 探活：" + $response.StatusCode)
    } catch {
      Write-Output ("HTTP 探活失败：" + $_.Exception.Message)
    }
  }
  'uninstall' {
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Stop-LobbyProcess
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    Write-Output "已卸载 $taskName"
  }
}
