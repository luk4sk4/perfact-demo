#!/usr/bin/env bash
# Instala PERFACT en macOS o Linux, o lo pone al día. No usa sudo.
#   curl -fsSL https://raw.githubusercontent.com/luk4sk4/perfact-demo/main/install.sh | bash
# Carpeta: ~/PERFACT, u otra con PERFACT_DIR=/ruta
set -euo pipefail

main() {
  local dir="${PERFACT_DIR:-$HOME/PERFACT}"
  local url="${PERFACT_TGZ:-https://github.com/luk4sk4/perfact-demo/archive/refs/heads/main.tar.gz}"
  say() { printf '\n\033[36m==> %s\033[0m\n' "$*"; }
  die() { printf '\033[31m%s\033[0m\n' "$*" >&2; exit 1; }
  export PATH="$PATH:$HOME/.local/bin"

  if [ -e "$dir/.git" ]; then die "$dir es un repositorio de git: ponlo al día con «git pull»."; fi
  if [ -n "$(ls -A "$dir" 2>/dev/null)" ] && [ ! -d "$dir/research/src/perfact" ]; then
    die "$dir ya existe y no es PERFACT. Elige otra carpeta con PERFACT_DIR."
  fi

  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  say "Descargando PERFACT en $dir"
  mkdir -p "$tmp/src" "$dir"
  curl -fsSL "$url" | tar -xz -C "$tmp/src" --strip-components=1
  # Se cambia el código entero; data/ (tus textos y papers) y .env no se tocan.
  for old in server shared web scripts research/src dist; do rm -rf "${dir:?}/$old"; done
  cp -R "$tmp/src/." "$dir/"

  if ! command -v uv >/dev/null; then
    say "Instalando uv, que trae Python (astral.sh)"
    curl -fsSL https://astral.sh/uv/install.sh | sh
  fi

  if ! node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 12) ? 0 : 1)' 2>/dev/null && [ ! -x "$dir/.tools/node/bin/node" ]; then
    say "Descargando Node solo para PERFACT (nodejs.org)"
    local os arch base line sum name
    case "$(uname -s)" in Darwin) os=darwin ;; Linux) os=linux ;; *) die "Este instalador es para macOS y Linux." ;; esac
    case "$(uname -m)" in x86_64 | amd64) arch=x64 ;; arm64 | aarch64) arch=arm64 ;; *) die "No hay Node para $(uname -m)." ;; esac
    base=https://nodejs.org/dist/latest-v24.x
    line=$(curl -fsSL "$base/SHASUMS256.txt" | grep -- "-$os-$arch\.tar\.gz$")
    sum=${line%% *}; name=${line##* }
    curl -fsSL "$base/$name" -o "$tmp/node.tgz"
    if command -v sha256sum >/dev/null; then echo "$sum  $tmp/node.tgz" | sha256sum -c - >/dev/null; else echo "$sum  $tmp/node.tgz" | shasum -a 256 -c - >/dev/null; fi ||
      die "La descarga de Node no coincide con su suma de comprobación."
    mkdir -p "$dir/.tools/node"
    tar -xzf "$tmp/node.tgz" -C "$dir/.tools/node" --strip-components=1
  fi

  if ! command -v claude >/dev/null; then
    say "Instalando Claude Code (claude.ai)"
    curl -fsSL https://claude.ai/install.sh | bash
  fi

  say "Preparando PERFACT (la primera vez tarda unos minutos)"
  bash "$dir/start.sh" --prepare
  printf '\n\033[32mPERFACT está en %s. Para abrirlo: %s/start.sh\033[0m\n' "$dir" "$dir"
  echo "La IA usa tu cuenta de Claude: si aún no has entrado, ejecuta «claude auth login»."
}
# Dentro de una función: una descarga cortada a medias no ejecuta nada.
main "$@"
