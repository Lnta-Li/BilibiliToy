# BilibiliToy 本机 8094 常驻服务：快速重启（双击「重启本地服务.cmd」即可运行）
#
# 处理两类故障：
#   1) 进程还在但事件循环卡死（HTTP 探活超时）—— 计划任务的自愈只管「进程退出后拉起」，管不到这种假活；
#   2) 残留 node 进程没占端口却仍持有 lobby.sqlite —— 表现为每个请求卡 5 秒、日志刷 database is locked。
#
# 流程：停任务并结束 8094 监听者 -> 等任务真正 Ready（否则 Start 会被 IgnoreNew 静默忽略）-> 启动 -> 探活；
#       探活不通则清掉所有本项目的 node server.mjs 进程，再走一轮。

$ErrorActionPreference = 'Stop'
# 不显示 Invoke-WebRequest 的「正在读取 Web 响应」进度条。
$ProgressPreference = 'SilentlyContinue'

$taskName = 'BilibiliToy-8094'
$root = 'E:\WorkBuddy\BilibiliToy'
$url = 'http://127.0.0.1:8094/'
$logDir = Join-Path $root 'dist\local-8094'

# 计划任务是 SYSTEM 身份，普通权限停不掉，先自提权。
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host '需要管理员权限，正在请求提权（请在弹窗里点「是」）...' -ForegroundColor Yellow
  $ps = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
  Start-Process -FilePath $ps -Verb RunAs -ArgumentList @(
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-NoExit', '-File', ('"{0}"' -f $PSCommandPath)
  )
  exit 1
}

function Get-LobbyPid {
  @(Get-NetTCPConnection -LocalPort 8094 -State Listen -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty OwningProcess -Unique) | Where-Object { $_ -gt 0 }
}

function Stop-LobbyProcess {
  $killed = @()
  foreach ($procId in Get-LobbyPid) {
    Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
    $killed += $procId
  }
  return $killed
}

# 只清「以 server.mjs 结尾」的 node 命令行，带绝对路径的进程不碰，避免误杀别的项目。
function Stop-StrayServer {
  $targets = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'server\.mjs"?\s*$' })
  # 守护启动器若还活着，会在 10 秒后把 node 拉回来抢端口，一并停掉。
  $guards = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*run-8094.ps1*' })
  foreach ($p in ($targets + $guards)) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    Write-Host ("  已结束残留进程 PID " + $p.ProcessId + "：" + $p.CommandLine) -ForegroundColor DarkGray
  }
  return ($targets.Count + $guards.Count)
}

function Test-PortOpen {
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $client.Connect('127.0.0.1', 8094)
    return $client.Connected
  } catch {
    return $false
  } finally {
    $client.Dispose()
  }
}

function Test-Http {
  try {
    $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5
    return ($r.StatusCode -eq 200)
  } catch {
    return $false
  }
}

function Wait-PortFree([int]$seconds = 8) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    if (@(Get-LobbyPid).Count -eq 0) { return $true }
    Start-Sleep -Milliseconds 200
  }
  return (@(Get-LobbyPid).Count -eq 0)
}

# 任务实例结束需要时间；State 还是 Running 时 Start-ScheduledTask 会被 IgnoreNew 直接忽略。
function Wait-TaskReady([int]$seconds = 12) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    $t = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    if ($t -and $t.State -ne 'Running') { return $true }
    Start-Sleep -Milliseconds 250
  }
  return $false
}

# 先快速等端口 listen（node 正常 2 秒内就绪），端口始终不开就没必要耗满窗口。
function Wait-Alive([int]$seconds = 20, [int]$portSeconds = 6) {
  $portDeadline = (Get-Date).AddSeconds($portSeconds)
  while ((Get-Date) -lt $portDeadline) {
    if (Test-PortOpen) { break }
    Start-Sleep -Milliseconds 300
  }
  if (-not (Test-PortOpen)) { return $false }
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-Http) { return $true }
    Start-Sleep -Milliseconds 800
  }
  return $false
}

function Restart-Once {
  Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  $killed = Stop-LobbyProcess
  if ($killed.Count) { Write-Host ("  已结束 PID " + ($killed -join ', ')) -ForegroundColor DarkGray }
  $null = Wait-PortFree 8
  if (-not (Wait-TaskReady 12)) {
    Write-Host '  任务实例仍未结束，强制清理...' -ForegroundColor Yellow
    $null = Stop-StrayServer
    $null = Wait-PortFree 8
    $null = Wait-TaskReady 8
  }
  Start-ScheduledTask -TaskName $taskName
}

$total = [Diagnostics.Stopwatch]::StartNew()
Write-Host '== 重启本机 8094 服务 ==' -ForegroundColor Cyan
$before = @(Get-LobbyPid)
if ($before.Count) {
  Write-Host ("重启前：PID " + ($before -join ', '))
} else {
  Write-Host '重启前：无监听进程（可能服务已停，或有残留进程持锁）'
}

Write-Host '停止并重启...' -ForegroundColor Cyan
Restart-Once
$ok = Wait-Alive 20 6

if (-not $ok) {
  Write-Host '第一轮探活失败，清理所有本项目残留 node 进程后重试...' -ForegroundColor Yellow
  Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  $null = Stop-StrayServer
  $null = Stop-LobbyProcess
  $null = Wait-PortFree 8
  $null = Wait-TaskReady 10
  Start-ScheduledTask -TaskName $taskName
  $ok = Wait-Alive 25 8
}

$total.Stop()
$elapsed = [math]::Round($total.Elapsed.TotalSeconds, 1)
$pids = @(Get-LobbyPid)
Write-Host ''
if ($ok) {
  Write-Host ("重启成功，耗时 " + $elapsed + " 秒") -ForegroundColor Green
  Write-Host ("8094 监听 PID：" + ($pids -join ', '))
  try {
    $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5
    Write-Host ("首页 HTTP " + $r.StatusCode + "，长度 " + $r.RawContentLength + " 字节")
  } catch { }
} else {
  Write-Host ("重启失败，耗时 " + $elapsed + " 秒") -ForegroundColor Red
  Write-Host ("8094 监听 PID：" + $(if ($pids.Count) { $pids -join ', ' } else { '无' }))
}

# 附上最新日志，出错时不用再翻目录。
$latest = Get-ChildItem -LiteralPath $logDir -Filter 'server-*.log' -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -notlike '*.err.log' } |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ($latest) {
  Write-Host ''
  Write-Host ("最新日志：" + $latest.Name + "（最后 6 行）") -ForegroundColor DarkGray
  Get-Content -LiteralPath $latest.FullName -Tail 6 -ErrorAction SilentlyContinue |
    ForEach-Object { Write-Host ("  " + $_) -ForegroundColor DarkGray }
}
$errLog = Get-ChildItem -LiteralPath $logDir -Filter 'server-*.err.log' -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ($errLog -and $errLog.Length -gt 0) {
  Write-Host ("错误日志：" + $errLog.Name + "（最后 5 行）") -ForegroundColor DarkYellow
  Get-Content -LiteralPath $errLog.FullName -Tail 5 -ErrorAction SilentlyContinue |
    ForEach-Object { Write-Host ("  " + $_) -ForegroundColor DarkYellow }
}

Write-Host ''
if ($ok) {
  Write-Host '完成。' -ForegroundColor Green
  exit 0
} else {
  Write-Host '重启失败，请把上面的日志发给助手排查。' -ForegroundColor Red
  exit 1
}
