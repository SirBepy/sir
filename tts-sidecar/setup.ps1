# One-time setup for the Pocket voices of spoken asks (docs/architecture/speech.md).
# Makes tts-sidecar/.venv with the CPU build of torch and pocket-tts, and records this folder so an
# installed app finds it. Downloads a few hundred MB once; the voice model itself is fetched on the
# first render. Safe to run again.
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$venv = Join-Path $here '.venv'
if (-not (Test-Path $venv)) { python -m venv $venv }
$py = Join-Path $venv 'Scripts/python.exe'
& $py -m pip install --upgrade pip
& $py -m pip install torch --index-url https://download.pytorch.org/whl/cpu
& $py -m pip install -r (Join-Path $here 'requirements.txt')

# The installed app looks here when the folder is not next to it.
$data = Join-Path $env:APPDATA 'claude-conductor/voice'
New-Item -ItemType Directory -Force $data | Out-Null
[System.IO.File]::WriteAllText((Join-Path $data 'tts-sidecar-path.txt'), $here)
Write-Host "Pocket voices are set up. Pick one in Settings, Spoken asks."
