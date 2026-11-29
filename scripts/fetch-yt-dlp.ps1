# Downloads the yt-dlp folder build that the installer bundles, into app/bin/yt-dlp.
#
# The folder build (yt-dlp_win.zip) is used instead of the single-file yt-dlp.exe because the
# single file unpacks itself into TEMP on every launch, and antivirus rescans it each time:
# lookups took 9-20 s with it versus ~5 s with the folder build.
#
# Usage:  powershell -ExecutionPolicy Bypass -File scripts/fetch-yt-dlp.ps1 [-Version 2026.11.23]

param([string]$Version = "latest")

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$dest = Join-Path $root "app\bin\yt-dlp"
$base = if ($Version -eq "latest") {
    "https://github.com/yt-dlp/yt-dlp/releases/latest/download"
} else {
    "https://github.com/yt-dlp/yt-dlp/releases/download/$Version"
}

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("yt-dlp-fetch-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
    $zip  = Join-Path $tmp "yt-dlp_win.zip"
    $sums = Join-Path $tmp "SHA2-256SUMS"
    Write-Host "Downloading yt-dlp ($Version)..."
    Invoke-WebRequest "$base/yt-dlp_win.zip" -OutFile $zip -UseBasicParsing
    Invoke-WebRequest "$base/SHA2-256SUMS" -OutFile $sums -UseBasicParsing

    $expected = (Select-String -Path $sums -Pattern ' yt-dlp_win\.zip$').Line.Split(' ')[0].ToLower()
    $actual = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
    if (-not $expected -or $expected -ne $actual) {
        throw "Checksum mismatch for yt-dlp_win.zip (expected $expected, got $actual). Not using it."
    }
    Write-Host "Checksum OK: $actual"

    if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
    New-Item -ItemType Directory -Path $dest -Force | Out-Null
    Expand-Archive $zip -DestinationPath $dest
    $v = & (Join-Path $dest "yt-dlp.exe") --version
    Write-Host "Installed yt-dlp $v to $dest"
} finally {
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
