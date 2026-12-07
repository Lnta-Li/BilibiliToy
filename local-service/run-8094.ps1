# BilibiliToy 本机 8094 常驻服务启动器
# 由计划任务「BilibiliToy-8094」在开机时以 SYSTEM 身份调用。
# 职责：等待磁盘就绪、单实例保护、把 node 的 stdout/stderr 落到带时间戳的日志、进程异常退出后自动拉起、清理 14 天前的日志。
$ErrorActionPreference = 'Stop'

$root = 'E:\WorkBuddy\BilibiliToy'
$logDir = Join-Path $root 'dist\local-8094'
$node = 'C:\Program Files\nodejs\node.exe'
$serviceLog = Join-Path $logDir 'service.log'
$serverFile = Join-Path $root 'server.mjs'
# 让服务监听所有网卡，手机等局域网设备可通过本机 IP:8094 访问。
$env:HOST = '0.0.0.0'

# 开机瞬间磁盘或目录可能还没就绪，最多等 5 分钟再放弃。
$deadline = (Get-Date).AddMinutes(5)
while (-not (Test-Path -LiteralPath $serverFile) -or -not (Test-Path -LiteralPath $node)) {
  if ((Get-Date) -gt $deadline) {
    throw ('等待项目或 Node 就绪超时：' + $serverFile + ' / ' + $node)
  }
  Start-Sleep -Seconds 10
}

New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Note([string]$message) {
  Add-Content -LiteralPath $serviceLog -Value ('[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $message) -Encoding UTF8
}

# 进程级互斥：任务失败重启、手动 Start、开机补跑都可能叠出多个启动器，
# 每个启动器又各起一个 node 抢同一份 lobby.sqlite —— 2026-12-07 早上 8094 卡死就是这么来的。
# 用「独占打开锁文件」实现：跨用户可靠。命名 Mutex 在 SYSTEM 与管理员会话之间会被 DACL 挡住，
# 跨会话拿不到锁又不能简单当成「已有人运行」（否则开机时服务永远起不来），所以用文件共享模式判定最稳。
$lockPath = Join-Path $logDir 'launcher.lock'
try {
  $launcherLock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None')
} catch {
  Note '已有启动器实例在运行（锁文件被占用），本次退出'
  exit 1
}

function Test-PortBusy {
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

function Clear-OldLogs {
  Get-ChildItem -LiteralPath $logDir -Filter 'server-*.log' -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-14) } |
    Remove-Item -Force -ErrorAction SilentlyContinue
}

# 已有进程占用 8094 时不重复启动，避免两个 node 同时写 lobby.sqlite。
if (Test-PortBusy) {
  Note '8094 已被占用，启动器退出（不重复启动）'
  exit 1
}

Note '启动器开始运行'
Clear-OldLogs
$failures = 0

while ($true) {
  $started = Get-Date
  $stamp = $started.ToString('yyyyMMdd-HHmmss')
  $stdout = Join-Path $logDir ("server-$stamp.log")
  $stderr = Join-Path $logDir ("server-$stamp.err.log")
  Note ("启动 node：server.mjs（日志 server-$stamp.log）")

  $process = Start-Process -FilePath $node -ArgumentList 'server.mjs' -WorkingDirectory $root `
    -NoNewWindow -Wait -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
  $seconds = [int]((Get-Date) - $started).TotalSeconds
  Note ("node 退出：code=" + $process.ExitCode + "，运行 " + $seconds + " 秒")

  # 稳定运行 5 分钟以上视为恢复，清零退避计数。
  if ($seconds -ge 300) { $failures = 0 }
  $failures++
  if ($failures -gt 5) { $delay = 300 } elseif ($failures -gt 2) { $delay = 60 } else { $delay = 10 }
  Note ("第 " + $failures + " 次异常退出，等待 " + $delay + " 秒后重启")
  Clear-OldLogs
  Start-Sleep -Seconds $delay
}
