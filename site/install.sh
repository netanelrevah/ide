#!/bin/sh
# Installs the IDE on Linux into ~/.local/ide.app, with the `ide` command in ~/.local/bin:
#   curl -fsSL https://netanelrevah.github.io/ide/install.sh | sh
# IDE_LANE=beta or canary takes another lane; IDE_TARBALL=<file> installs a local tarball.
set -eu

main() {
  releases=https://github.com/netanelrevah/ide/releases
  local_folder="$HOME/.local"
  [ "$(uname -s)" = Linux ] || fail "this installs the Linux build; for other systems see $releases/latest"

  mkdir -p "$local_folder/bin"
  # Beside ide.app, so the last step is a rename.
  temporary=$(mktemp -d "$local_folder/ide-install.XXXXXX")
  trap 'rm -rf "$temporary"' EXIT
  trap 'exit 1' HUP INT TERM

  tarball=${IDE_TARBALL:-}
  if [ -z "$tarball" ]; then
    lane=${IDE_LANE:-stable}
    case $lane in
      stable) manifest=$releases/latest/download/latest.json ;;
      beta | canary) manifest=$releases/download/$lane/latest.json ;;
      *) fail "IDE_LANE is stable, beta or canary, not $lane" ;;
    esac
    curl -fsSL "$manifest" -o "$temporary/latest.json" || fail "no $lane release at $manifest"
    url=$(grep -o "https://[^\"]*-linux-$(uname -m)\.tar\.gz" "$temporary/latest.json" | head -n 1)
    [ -n "$url" ] || fail "the $lane release has no build for linux-$(uname -m)"
    tarball=$temporary/ide.tar.gz
    curl -fL --progress-bar "$url" -o "$tarball"
  fi

  tar -xzf "$tarball" -C "$temporary"
  "$temporary/ide.app/bin/ide" self version || fail "this build doesn't run here"
  [ ! -e "$local_folder/ide.app" ] || mv "$local_folder/ide.app" "$temporary/old"
  mv "$temporary/ide.app" "$local_folder/ide.app"
  ln -sf ../ide.app/bin/ide "$local_folder/bin/ide"
  echo "Installed into $local_folder/ide.app"

  case ":$PATH:" in
    *":$local_folder/bin:"*) ;;
    *) echo "$local_folder/bin isn't on PATH; add to your shell's profile: export PATH=\"\$HOME/.local/bin:\$PATH\"" ;;
  esac
  command -v hc > /dev/null || [ -x "$local_folder/bin/hc" ] ||
    echo "The IDE's shells run in herdr-core; install hc: https://github.com/herdrdev/herdr-core"
  echo "In a browser: ide server run. On this desktop: ide desktop install-launcher, then ide desktop run."
}

fail() {
  echo "install.sh: $1" >&2
  exit 1
}

# Last, so a download cut short runs nothing.
main
