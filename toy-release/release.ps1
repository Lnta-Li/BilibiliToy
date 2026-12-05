# Prepare or deploy a committed BilibiliToy revision. Browser publishing is manual.
[CmdletBinding()]
param(
    [ValidateSet('Plan','Package','Verify','Server','ServerAndToy')]
    [string]$Mode = 'Plan',
    [string]$Server = 'Administrator@47.97.30.66',
    [string]$SshKey = (Join-Path $env:USERPROFILE '.ssh/wb_deploy')
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
Push-Location -LiteralPath $root
try {
    $revision = & git rev-parse --verify HEAD
    if ($LASTEXITCODE -ne 0) { throw 'Cannot read Git HEAD.' }
    $dirty = @(& git status --porcelain --untracked-files=normal)
    if ($LASTEXITCODE -ne 0) { throw 'Cannot check the working tree.' }
    $tag = $revision.Substring(0, 12)
    $out = Join-Path $root "dist/releases/$tag"
    if ($Mode -eq 'Plan') {
        [pscustomobject]@{
            Revision = $revision
            Clean = ($dirty.Count -eq 0)
            ServerMode = 'Update website only'
            ServerAndToyMode = 'Update website, update isolated Toy API, produce ZIP; submit through browser'
            Output = $out
        }
        return
    }
    if ($Mode -in 'Server','ServerAndToy' -and $dirty.Count) {
        throw 'Deployment requires a clean committed working tree. Review and commit the intended files first.'
    }
    if ($Mode -in 'Package','ServerAndToy') {
        if ($dirty.Count) {
            $out = Join-Path $root ('dist/local-release/' + [guid]::NewGuid().ToString('N'))
            Write-Warning 'Uncommitted preview build. Do not upload this ZIP.'
        }
        New-Item -ItemType Directory -Force -Path $out | Out-Null
        # Use a fresh staging directory so removed assets cannot reappear in later ZIPs.
        $stage = Join-Path $out ('frontend-' + [guid]::NewGuid().ToString('N'))
        $previousOrigin = $env:TOY_API_ORIGIN
        try {
            if (!$dirty.Count) { $env:TOY_API_ORIGIN = 'https://df.lnta.online' }
            & node toy-release/build.mjs $stage
            if ($LASTEXITCODE -ne 0) { throw 'Toy frontend build failed.' }
        } finally { $env:TOY_API_ORIGIN = $previousOrigin }
        Get-ChildItem -LiteralPath $stage -File -Filter '*.js' | ForEach-Object {
            & node --check $_.FullName
            if ($LASTEXITCODE -ne 0) { throw "Invalid JavaScript: $($_.Name)" }
        }
        $zip = Join-Path $out 'outpost-toy.zip'
        Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -Force
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $archive = [IO.Compression.ZipFile]::OpenRead($zip)
        try {
            $entry = $archive.GetEntry('index.html')
            if (!$entry -or $entry.Length -gt 1000000 -or (Get-Item -LiteralPath $zip).Length -gt 50000000) {
                throw 'ZIP is missing its root index.html or exceeds the Toy limits.'
            }
            if ($archive.Entries.FullName -match '(^|/)(admin[^/]*|test-save[^/]*|\.git)(/|$)|\.(sqlite|mjs)$') {
                throw 'Unexpected server or development file in the Toy ZIP.'
            }
        } finally { $archive.Dispose() }
        Write-Output "TOY_ZIP=$zip"
        Write-Output "TOY_SHA256=$((Get-FileHash -LiteralPath $zip).Hash)"
        if ($Mode -eq 'Package') { return }
    }

    if (!(Test-Path -LiteralPath $SshKey -PathType Leaf)) { throw 'Existing SSH deployment key is missing.' }
    $sshOptions = @('-i',$SshKey,'-o','BatchMode=yes','-o','ConnectTimeout=10')
    $transferId = [guid]::NewGuid().ToString('N')
    if ($Mode -ne 'Verify') {
        $current = & git rev-parse --verify HEAD
        if ($LASTEXITCODE -ne 0 -or $current -ne $revision) { throw 'HEAD changed while preparing release.' }
        $pending = @(& git status --porcelain --untracked-files=normal)
        if ($LASTEXITCODE -ne 0 -or $pending.Count) { throw 'Working tree changed while preparing release.' }
        New-Item -ItemType Directory -Force -Path $out | Out-Null
        $bundle = Join-Path $out 'website.bundle'
        $branch = & git symbolic-ref --short HEAD
        if ($LASTEXITCODE -ne 0 -or $branch -ne 'main') { throw 'Deploy an approved revision from main.' }
        & git bundle create $bundle refs/heads/main
        if ($LASTEXITCODE -ne 0) { throw 'Website bundle failed.' }
        & scp @sshOptions $bundle "${Server}:C:/Windows/Temp/btoy-$transferId.bundle"
        if ($LASTEXITCODE -ne 0) { throw 'Website bundle upload failed.' }
        if ($Mode -eq 'ServerAndToy') {
            $backend = Join-Path $out 'toy-backend.zip'
            & git archive -o $backend $revision server.mjs appearance.mjs operators.mjs operator-images.mjs inventory.mjs inventory-actions.mjs market.mjs operators.json reference-items.json package.json public
            if ($LASTEXITCODE -ne 0) { throw 'Toy backend archive failed.' }
            & scp @sshOptions $backend "${Server}:C:/Windows/Temp/btoy-$transferId.zip"
            if ($LASTEXITCODE -ne 0) { throw 'Toy backend upload failed.' }
        }
    }
    $remoteScript = Join-Path $out "deploy-$transferId.ps1"
    New-Item -ItemType Directory -Force -Path $out | Out-Null
    # The wrapper contains only validated values and the repository-owned server script.
    $parameters = "'$Mode' '$revision' '$transferId'"
    $body = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'server-release.ps1') -Raw
    Set-Content -LiteralPath $remoteScript -Value ("& {`r`n$body`r`n} $parameters") -Encoding UTF8
    & scp @sshOptions $remoteScript "${Server}:C:/Windows/Temp/btoy-$transferId.ps1"
    if ($LASTEXITCODE -ne 0) { throw 'Remote release script upload failed.' }
    & ssh @sshOptions $Server "powershell.exe -NoProfile -File C:/Windows/Temp/btoy-$transferId.ps1"
    if ($LASTEXITCODE -ne 0) { throw 'Server checks failed. See the server phase output for the actual state.' }
} finally { Pop-Location }
