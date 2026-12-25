# One-time setup for ONE engine of spoken asks (docs/architecture/speech.md): the engine of the
# voice Joe chose, so nothing is installed for voices he did not pick.
#   -Engine pocket (default): CPU torch + pocket-tts, a few hundred MB; the voice model is fetched on the first render.
#   -Engine kokoro: onnxruntime + kokoro-onnx and two model files (about 120 MB), no torch.
# Makes tts-sidecar/.venv, marks the engine ready, and records this folder so an installed app
# finds it. Safe to run again.
param([ValidateSet('pocket', 'kokoro')][string]$Engine = 'pocket')
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$venv = Join-Path $here '.venv'
# A venv from before the markers (no ready-* file, Pocket's packages installed) is a finished Pocket
# setup; it is marked now, or setting up Kokoro on it would make the app stop seeing Pocket as ready.
$legacyPocket = (Test-Path $venv) -and -not (Get-ChildItem $venv -Filter 'ready-*.txt' -ErrorAction SilentlyContinue) `
    -and (Test-Path (Join-Path $venv 'Lib/site-packages/torch')) -and (Test-Path (Join-Path $venv 'Lib/site-packages/pocket_tts'))
if ($legacyPocket) { [System.IO.File]::WriteAllText((Join-Path $venv 'ready-pocket.txt'), 'ok') }
if (-not (Test-Path $venv)) { python -m venv $venv }
$py = Join-Path $venv 'Scripts/python.exe'
# A native pip that fails does not stop the script by itself, so each call is checked: a failed
# install must never reach the ready marker below.
function Invoke-Pip {
    & $py -m pip @args
    if ($LASTEXITCODE -ne 0) { throw "pip $($args -join ' ') failed with exit code $LASTEXITCODE" }
}
# A new venv's bundled setuptools can be old enough to carry advisories (78.1.0 had five on
# 2026-12-25); torch keeps it installed, so it is brought up to date with pip.
Invoke-Pip install --upgrade pip setuptools

if ($Engine -eq 'pocket') {
    Invoke-Pip install torch --index-url https://download.pytorch.org/whl/cpu
    Invoke-Pip install -r (Join-Path $here 'requirements.txt')
} else {
    Invoke-Pip install -r (Join-Path $here 'requirements-kokoro.txt')
    $models = Join-Path $here 'models'
    New-Item -ItemType Directory -Force $models | Out-Null
    $base = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0'
    foreach ($f in 'kokoro-v1.0.int8.onnx', 'voices-v1.0.bin') {
        $dest = Join-Path $models $f
        if (-not (Test-Path $dest)) {
            # Downloaded beside the final name and renamed, so an interrupted download is never mistaken for the model on the next run.
            $part = "$dest.part"
            Invoke-WebRequest -Uri "$base/$f" -OutFile $part
            Move-Item -Force $part $dest
        }
    }
}

# The page reads this marker, so a half-finished setup never shows as ready.
[System.IO.File]::WriteAllText((Join-Path $venv "ready-$Engine.txt"), 'ok')

# The installed app looks here when the folder is not next to it.
$data = Join-Path $env:APPDATA 'claude-conductor/voice'
New-Item -ItemType Directory -Force $data | Out-Null
[System.IO.File]::WriteAllText((Join-Path $data 'tts-sidecar-path.txt'), $here)
Write-Host "The $Engine voices are set up. Pick one in Settings, Spoken asks."
