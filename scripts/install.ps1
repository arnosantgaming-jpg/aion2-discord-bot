# AION 2 GS/CP bot - one-command Cloudflare installer for Windows (PowerShell 5.1 or 7).
#
#   From the bot folder:   powershell -ExecutionPolicy Bypass -File scripts\install.ps1
#   Without downloading:   irm https://raw.githubusercontent.com/arnosantgaming-jpg/aion2-discord-bot/main/scripts/install.ps1 | iex
#
# It gets Bun if you have neither Bun nor Node.js, downloads the bot if needed, then runs the guided
# setup (scripts\setup-cloudflare.js): Cloudflare login, database, deploy, bot token, next steps.
# Run it again any time to update; your settings are kept.

# Everything runs inside a function so errors stop the installer without closing the window
# (a plain `exit` would close PowerShell when run through `irm ... | iex`).
function Install-GscpBot {
$ErrorActionPreference = 'Stop'
$Repo = 'arnosantgaming-jpg/aion2-discord-bot'
$DirName = 'aion2-discord-bot'

function Say($msg)  { Write-Host "> $msg" -ForegroundColor Yellow }
function Fail($msg) { throw $msg }
function Has($cmd)  { [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }

# 1. The bot's files: use this folder if we're in it, otherwise download (or update) a copy.
$here = if ($PSScriptRoot) { $PSScriptRoot } else { $null }
if ($here -and (Test-Path (Join-Path $here '..\wrangler.toml')) -and (Test-Path (Join-Path $here 'setup-cloudflare.js'))) {
    Set-Location (Join-Path $here '..')
} elseif (Test-Path '.\wrangler.toml') {
    # already in the bot folder
} else {
    if ((Test-Path "$DirName\.git") -and (Has git)) {
        Say "Updating .\$DirName"
        git -C $DirName pull --ff-only
        if ($LASTEXITCODE -ne 0) { Fail 'git pull failed.' }
    } elseif (Test-Path "$DirName\wrangler.toml") {
        Say "Using .\$DirName"
    } elseif (Has git) {
        Say "Downloading the bot into .\$DirName"
        git clone --depth 1 "https://github.com/$Repo.git" $DirName
        if ($LASTEXITCODE -ne 0) { Fail 'git clone failed.' }
    } else {
        Say "Downloading the bot into .\$DirName"
        $zip = Join-Path $env:TEMP "$DirName.zip"
        $tmp = Join-Path $env:TEMP "$DirName-unzip"
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest "https://github.com/$Repo/archive/refs/heads/main.zip" -OutFile $zip -UseBasicParsing
        if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
        Expand-Archive $zip -DestinationPath $tmp
        Move-Item (Get-ChildItem $tmp | Select-Object -First 1).FullName $DirName
        Remove-Item $zip, $tmp -Recurse -Force
    }
    Set-Location $DirName
}

# 2. A JavaScript runtime: Bun (preferred) or Node.js 18+.
$bunBin = Join-Path $env:USERPROFILE '.bun\bin'
if (Test-Path (Join-Path $bunBin 'bun.exe')) { $env:Path = "$bunBin;$env:Path" }
$run = $null
if (Has bun) {
    $run = 'bun'
} elseif ((Has node) -and ([int](node -p "process.versions.node.split('.')[0]") -ge 18)) {
    $run = 'node'
} else {
    Say 'Neither Bun nor Node.js 18+ is installed.'
    $a = Read-Host '  Install Bun now (from https://bun.sh, no admin rights needed)? [Y/n]'
    if ($a -and $a -notmatch '^[Yy]') { Fail 'Install Bun (https://bun.sh) or Node.js (https://nodejs.org), then run this again.' }
    powershell -NoProfile -ExecutionPolicy Bypass -Command 'irm bun.sh/install.ps1 | iex'
    $env:Path = "$bunBin;$env:Path"
    if (-not (Has bun)) { Fail 'Bun did not install. Open a new PowerShell window and run this again.' }
    $run = 'bun'
}

# 3. Guided setup.
& $run scripts/setup-cloudflare.js @args
if ($LASTEXITCODE -ne 0) { Write-Host 'Setup stopped. Fix the problem above and run the installer again.' -ForegroundColor Red }
}

Install-GscpBot @args
