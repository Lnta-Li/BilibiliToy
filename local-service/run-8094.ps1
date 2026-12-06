# BilibiliToy 本机 8094 常驻服务启动器
# 由计划任务「BilibiliToy-8094」在开机时以 SYSTEM 身份调用。
# 职责：等待磁盘就绪、单实例保护、把 node 的 stdout/stderr 落到带时间戳的日志、进程异常退出后自动拉起、清理 14 天前的日志。
$ErrorActionPreference = 'Stop'

$root = 'E:\WorkBuddy\BilibiliToy'
$logDir = Join-Path $root 'dist\local-8094'
$node = 'C:\Program Files\nodejs\node.exe'
$serviceLog = Join-Path $logDir 'service.log'
$serverFile = Join-Path $root 'server.mjs'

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
