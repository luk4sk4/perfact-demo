# Arranca PERFACT: instala lo que falte, compila la web si ha cambiado y abre el navegador.
# Uso:  .\start.ps1        (-Prepare: lo deja listo sin arrancarlo)
param([switch]$Prepare)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
# Lo que instala install.ps1: Node dentro de PERFACT, uv y Claude Code en ~\.local\bin.
$env:PATH = "$PSScriptRoot\.tools\node;$env:PATH;$env:USERPROFILE\.local\bin"

foreach ($tool in 'uv', 'npm') {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        Write-Host "Falta '$tool'. Ejecuta install.ps1 o mira el README, apartado Instalarlo." -ForegroundColor Red
        exit 1
    }
}
if (-not (Get-Command claude -ErrorAction SilentlyContinue)) {
    Write-Host 'Sin Claude Code funcionan el corrector y tu biblioteca, pero no la IA. Se instala desde https://claude.com/claude-code' -ForegroundColor Yellow
}

uv sync --quiet --no-dev --project research
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
# npm deja esta marca al terminar: si el package-lock es más nuevo, hay dependencias que poner al día.
$mark = 'node_modules\.package-lock.json'
if (-not (Test-Path $mark) -or (Get-Item package-lock.json).LastWriteTime -gt (Get-Item $mark).LastWriteTime) {
    npm ci --no-fund --no-audit
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

# La web solo se recompila si no existe o si algún fuente es más nuevo que la compilación.
$dist = 'dist\index.html'
$stale = -not (Test-Path $dist)
if (-not $stale) {
    $built = (Get-Item $dist).LastWriteTime
    $stale = [bool](Get-ChildItem web, shared -Recurse -File |
        Where-Object { $_.LastWriteTime -gt $built } | Select-Object -First 1)
}
if ($stale) {
    Write-Host 'Compilando la web...'
    npm run build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
if ($Prepare) { exit 0 }

$env:PERFACT_OPEN = '1'
$env:UV_NO_DEV = '1'
npm start
