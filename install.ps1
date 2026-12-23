# Instala PERFACT en Windows, o lo pone al día. No pide permisos de administrador.
#   irm https://raw.githubusercontent.com/luk4sk4/perfact-demo/main/install.ps1 | iex
# Carpeta: %USERPROFILE%\PERFACT, u otra con  $env:PERFACT_DIR = 'D:\PERFACT'
& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $dir = if ($env:PERFACT_DIR) { $env:PERFACT_DIR } else { Join-Path $env:USERPROFILE 'PERFACT' }
    $zip = if ($env:PERFACT_ZIP) { $env:PERFACT_ZIP } else { 'https://github.com/luk4sk4/perfact-demo/archive/refs/heads/main.zip' }
    function Write-Step($text) { Write-Host "`n==> $text" -ForegroundColor Cyan }

    if (Test-Path (Join-Path $dir '.git')) { throw "$dir es un repositorio de git: ponlo al día con «git pull»." }
    if ((Test-Path $dir) -and (Get-ChildItem $dir -Force | Select-Object -First 1) -and -not (Test-Path (Join-Path $dir 'research\src\perfact'))) {
        throw "$dir ya existe y no es PERFACT. Elige otra carpeta con `$env:PERFACT_DIR."
    }

    Write-Step "Descargando PERFACT en $dir"
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ('perfact-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory $tmp | Out-Null
    try {
        Invoke-WebRequest $zip -OutFile "$tmp\perfact.zip" -UseBasicParsing
        Expand-Archive "$tmp\perfact.zip" "$tmp\src"
        $src = (Get-ChildItem "$tmp\src" -Directory | Select-Object -First 1).FullName
        New-Item -ItemType Directory -Force $dir | Out-Null
        # Se cambia el código entero; data/ (tus textos y papers) y .env no se tocan.
        foreach ($old in 'server', 'shared', 'web', 'scripts', 'research\src', 'dist') {
            $path = Join-Path $dir $old
            if (Test-Path $path) { Remove-Item $path -Recurse -Force }
        }
        Copy-Item "$src\*" $dir -Recurse -Force

        if (-not (Get-Command uv -ErrorAction SilentlyContinue) -and -not (Test-Path "$env:USERPROFILE\.local\bin\uv.exe")) {
            Write-Step 'Instalando uv, que trae Python (astral.sh)'
            powershell -NoProfile -ExecutionPolicy Bypass -Command 'irm https://astral.sh/uv/install.ps1 | iex'
        }

        $node = Get-Command node -ErrorAction SilentlyContinue
        $have = if ($node) { [version]((& node -v).TrimStart('v') -replace '-.*') } else { [version]'0.0' }
        if ($have -lt [version]'22.12' -and -not (Test-Path "$dir\.tools\node\node.exe")) {
            Write-Step 'Descargando Node solo para PERFACT (nodejs.org)'
            $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
            $base = 'https://nodejs.org/dist/latest-v24.x'
            $line = (Invoke-WebRequest "$base/SHASUMS256.txt" -UseBasicParsing).Content -split "`n" | Where-Object { $_ -match "win-$arch\.zip$" }
            $sum, $name = $line.Trim() -split '\s+'
            Invoke-WebRequest "$base/$name" -OutFile "$tmp\node.zip" -UseBasicParsing
            if ((Get-FileHash "$tmp\node.zip").Hash -ne $sum) { throw 'La descarga de Node no coincide con su suma de comprobación.' }
            Expand-Archive "$tmp\node.zip" "$tmp\node"
            New-Item -ItemType Directory -Force "$dir\.tools" | Out-Null
            Move-Item (Get-ChildItem "$tmp\node" -Directory | Select-Object -First 1).FullName "$dir\.tools\node"
        }

        if (-not (Get-Command claude -ErrorAction SilentlyContinue) -and -not (Test-Path "$env:USERPROFILE\.local\bin\claude.exe")) {
            Write-Step 'Instalando Claude Code (claude.ai)'
            powershell -NoProfile -ExecutionPolicy Bypass -Command 'irm https://claude.ai/install.ps1 | iex'
        }
    } finally {
        Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }

    Write-Step 'Preparando PERFACT (la primera vez tarda unos minutos)'
    & powershell -NoProfile -ExecutionPolicy Bypass -File "$dir\start.ps1" -Prepare
    if ($LASTEXITCODE -ne 0) { throw 'No se ha podido preparar PERFACT. El motivo está justo encima.' }
    Write-Host "`nPERFACT está en $dir. Para abrirlo, doble clic en PERFACT.cmd." -ForegroundColor Green
    Write-Host 'La IA usa tu cuenta de Claude: si aún no has entrado, ejecuta «claude auth login» en una terminal nueva.'
    if (-not $env:PERFACT_NO_START) { Start-Process "$dir\PERFACT.cmd" -WorkingDirectory $dir }
}
