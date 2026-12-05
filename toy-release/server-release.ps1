param(
    [ValidateSet('Verify','Server','ServerAndToy')][string]$Mode,
    [ValidatePattern('^[a-f0-9]{40}$')][string]$Revision,
    [ValidatePattern('^[a-f0-9]{32}$')][string]$TransferId
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$siteRoot = 'C:/BilibiliToy/app'
$git = 'C:/git/cmd/git.exe'
$bundle = "C:/Windows/Temp/btoy-$TransferId.bundle"
$siteTask = 'BilibiliToy'

function Get-HttpCode([string[]]$Arguments) {
    $code = & curl.exe --silent --output NUL --write-out '%{http_code}' --max-time 4 @Arguments
    if ($LASTEXITCODE -eq 0) { return $code }
    return '000'
}

function Assert-Http([string]$Label, [string]$Expected, [string[]]$Arguments) {
    for ($attempt = 1; $attempt -le 12; $attempt++) {
        $actual = Get-HttpCode $Arguments
        if ($actual -eq $Expected) {
            Write-Output "$Label HTTP $actual"
            return
        }
        Start-Sleep -Seconds 1
    }
    throw "$Label expected HTTP $Expected, got $actual"
}

function Restart-GameTask([string]$Name) {
    $task = Get-ScheduledTask -TaskName $Name
    if ($task.State -eq 'Running') { Stop-ScheduledTask -InputObject $task }
    for ($attempt = 1; $attempt -le 12; $attempt++) {
        if ((Get-ScheduledTask -TaskName $Name).State -ne 'Running') {
            Start-ScheduledTask -TaskName $Name
            return
        }
        Start-Sleep -Seconds 1
    }
    throw "Scheduled task did not stop: $Name"
}

function Verify-Website {
    Assert-Http 'Website loopback' '200' @('http://127.0.0.1:8094/')
    Assert-Http 'Website TLS' '200' @('--resolve','df.lnta.online:443:127.0.0.1','https://df.lnta.online/')
}

function Verify-ToyApi {
    $route = @('--resolve','df.lnta.online:443:127.0.0.1','-H','Origin: https://www.bilibilitoy.com','https://df.lnta.online/api/toy/lobby')
    Assert-Http 'Toy API HTTPS preflight' '204' (@('-X','OPTIONS','-H','Access-Control-Request-Method: GET') + $route)
    Assert-Http 'Toy API requires a save credential' '401' $route
}

if ($Mode -eq 'Verify') {
    Verify-Website
    Verify-ToyApi
    return
}

# File handles are released on failure or SSH disconnection.
$lockPath = 'C:/BilibiliToy/release.lock'
$lock = [IO.File]::Open($lockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try {
    $previous = & $git -C $siteRoot rev-parse --verify HEAD
    if ($LASTEXITCODE -ne 0) { throw 'Could not read the deployed website revision.' }
    $dirty = @(& $git -C $siteRoot status --porcelain --untracked-files=normal)
    if ($LASTEXITCODE -ne 0 -or $dirty.Count) { throw 'Website checkout is dirty or inaccessible. No deployment performed.' }
    Write-Output "WEBSITE_PREVIOUS=$previous"
    & $git -C $siteRoot fetch --no-tags $bundle refs/heads/main
    if ($LASTEXITCODE -ne 0) { throw 'Fetching the release bundle failed.' }
    $fetched = & $git -C $siteRoot rev-parse FETCH_HEAD
    if ($LASTEXITCODE -ne 0 -or $fetched -ne $Revision) { throw 'Uploaded revision did not match the requested revision.' }
    if ($previous -ne $Revision) {
        & $git -C $siteRoot merge --ff-only $Revision
        if ($LASTEXITCODE -ne 0) { throw 'Website checkout cannot fast-forward. Inspect deployed history.' }
    }
    # Restart even when HEAD matches, so retrying a failed restart is safe.
    Restart-GameTask $siteTask
    Verify-Website
    Verify-ToyApi
    Write-Output "WEBSITE_REVISION=$Revision"
    Write-Output "TOY_BACKEND_REVISION=$Revision"
} finally { $lock.Dispose() }
