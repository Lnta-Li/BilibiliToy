param(
    [ValidateSet('Verify','Server','ServerAndToy')][string]$Mode,
    [ValidatePattern('^[a-f0-9]{40}$')][string]$Revision,
    [ValidatePattern('^[a-f0-9]{32}$')][string]$TransferId
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$siteRoot = 'C:/BilibiliToy/app'
$toyRoot = 'C:/BilibiliToy/toy-test-be0b06e'
$git = 'C:/git/cmd/git.exe'
$bundle = "C:/Windows/Temp/btoy-$TransferId.bundle"
$backend = "C:/Windows/Temp/btoy-$TransferId.zip"
$siteTask = 'BilibiliToy'
$toyTask = 'BilibiliToy-PlatformTest'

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
    Assert-Http 'Toy backend loopback' '200' @('http://127.0.0.1:18095/')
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
    Write-Output "WEBSITE_REVISION=$Revision"
    if ($Mode -eq 'Server') { return }

    $launcher = Join-Path $toyRoot 'start.ps1'
    $current = [IO.File]::ReadAllText($launcher)
    foreach ($required in @('18095','toy-test.sqlite','https://www.bilibilitoy.com')) {
        if (!$current.Contains($required)) { throw 'Toy launcher does not match the documented deployment.' }
    }
    $entry = [regex]"(?<=Join-Path \u0024PSScriptRoot ')[^']*server\.mjs(?=')"
    if ($entry.Matches($current).Count -ne 1) { throw 'Cannot safely locate the Toy backend entry in its launcher.' }
    $relative = "releases/$Revision/server.mjs"
    $release = Join-Path $toyRoot "releases/$Revision"
    $entryPath = Join-Path $toyRoot $relative
    if (!(Test-Path -LiteralPath $entryPath)) {
        if (Test-Path -LiteralPath $release) { throw 'Incomplete release directory exists. Inspect it before retrying.' }
        Expand-Archive -LiteralPath $backend -DestinationPath $release
        if (!(Test-Path -LiteralPath $entryPath)) { throw 'Toy backend archive is missing server.mjs.' }
    }
    if (!$current.Contains("'$relative'")) {
        [IO.File]::WriteAllText((Join-Path $toyRoot "start.$TransferId.backup.ps1"),$current,[Text.UTF8Encoding]::new($true))
        [IO.File]::WriteAllText($launcher,$entry.Replace($current,$relative),[Text.UTF8Encoding]::new($true))
    }
    try {
        Restart-GameTask $toyTask
        Verify-ToyApi
    } catch {
        $failure = $_
        [IO.File]::WriteAllText($launcher,$current,[Text.UTF8Encoding]::new($true))
        Restart-GameTask $toyTask
        Verify-ToyApi
        throw $failure
    }
    Write-Output "TOY_BACKEND_REVISION=$Revision"
} finally { $lock.Dispose() }
