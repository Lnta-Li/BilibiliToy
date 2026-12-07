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

# 只清本项目以 server.mjs 启动的 node。正则必须要求 server.mjs 前面是空白/引号/分隔符，
# 否则 'mcp-server.mjs'、'host-daemon.mjs' 这类命令行会被误伤（2026-12-07 真踩过，杀掉了 WorkBuddy 的 MCP 进程）。
function Get-StrayNode {
  @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match '(^|[\s"''\\/])server\.mjs"?\s*$' } |
    Select-Object -ExpandProperty ProcessId)
}

# 只匹配「-File ...\run-8094.ps1」这种真正的守护进程。
# 不能用 *run-8094.ps1* 模糊匹配：调用方（cmd / 工具会话 / 另一个脚本）的命令行里也会出现这个路径，
# 直接杀会把自己所在的会话干掉（2026-12-07 踩过，命令返回 -1）。
function Get-Guard {
  @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match '-File\s+"?[^"]*run-8094\.ps1"?\s*$' } |
    Select-Object -ExpandProperty ProcessId)
}

# 守护启动器还活着会在 10 秒后把 node 拉回来，必须一起清，否则刚起的 node 立刻被顶掉。
function Stop-StrayServer {
  $count = 0
  foreach ($procId in @(Get-StrayNode) + @(Get-Guard)) {
    Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
    Write-Host ("  已结束残留进程 PID " + $procId) -ForegroundColor DarkGray
    $count++
  }
  return $count
}

# 「端口空闲」不代表干净：卡死的 node 可能没监听却仍持有 lobby.sqlite，这时直接启动会再次抢锁卡死。
function Wait-Clean([int]$seconds = 10) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    if ((@(Get-LobbyPid).Count -eq 0) -and (@(Get-StrayNode).Count -eq 0) -and (@(Get-Guard).Count -eq 0)) { return $true }
    Start-Sleep -Milliseconds 300
  }
  return $false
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

# 先等端口 listen，再等 HTTP 200。窗口放宽到 15/45 秒：数据库恢复或磁盘偶尔抖动时
# node 可能十几秒才 listen，过早判失败会触发「补刀」杀掉本已正在恢复的 node，越重启越卡。
# 2026-12-07 14:42 那次就是 6+20 秒窗口误判，node 其实在 14:44 自己起来了。
function Wait-Alive([int]$seconds = 45, [int]$portSeconds = 15) {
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
  if (-not (Wait-Clean 4)) {
    $null = Stop-StrayServer
    if (-not (Wait-Clean 6)) {
      Write-Host '  仍有残留进程，再清一次...' -ForegroundColor Yellow
      $null = Stop-StrayServer
      $null = Wait-Clean 4
    }
  }
  $null = Wait-TaskReady 12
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
$ok = Wait-Alive 45 15

if (-not $ok) {
  Write-Host '第一轮探活失败，清理所有本项目残留 node 进程后重试...' -ForegroundColor Yellow
  Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  $null = Stop-StrayServer
  $null = Stop-LobbyProcess
  $null = Wait-Clean 8
  $null = Wait-TaskReady 10
  Start-ScheduledTask -TaskName $taskName
  $ok = Wait-Alive 45 15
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
