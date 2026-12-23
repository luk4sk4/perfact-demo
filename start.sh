#!/usr/bin/env bash
# Arranca PERFACT: instala lo que falte, compila la web si ha cambiado y abre el navegador.
# Uso:  ./start.sh        (--prepare: lo deja listo sin arrancarlo)
set -euo pipefail
cd "$(dirname "$0")"
# Lo que instala install.sh: Node dentro de PERFACT, uv y Claude Code en ~/.local/bin.
export PATH="$PWD/.tools/node/bin:$PATH:$HOME/.local/bin"

for tool in uv npm; do
  command -v "$tool" >/dev/null || { echo "Falta '$tool'. Ejecuta install.sh o mira el README, apartado Instalarlo." >&2; exit 1; }
done
command -v claude >/dev/null || echo "Sin Claude Code funcionan el corrector y tu biblioteca, pero no la IA: https://claude.com/claude-code"

uv sync --quiet --no-dev --project research
# npm deja esta marca al terminar: si el package-lock es más nuevo, hay dependencias que poner al día.
[ node_modules/.package-lock.json -nt package-lock.json ] || npm ci --no-fund --no-audit
if [ ! -f dist/index.html ] || [ -n "$(find web shared -type f -newer dist/index.html | head -1)" ]; then
  echo "Compilando la web..."
  npm run build
fi
if [ "${1:-}" = --prepare ]; then exit 0; fi
PERFACT_OPEN=1 UV_NO_DEV=1 exec npm start
