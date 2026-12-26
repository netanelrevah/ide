#!/bin/sh
# The Linux tarball, target/release/bundle/linux/ide-<version>-linux-<arch>.tar.gz, from the page `npm run build` built:
# bin/ide (the command and the server, glibc only), libexec/ide (the desktop app), its launcher entry and icon.
set -eu
cd "$(dirname "$0")/.."

version=${IDE_VERSION:-$(sed -n 's/^  "version": "\(.*\)",$/\1/p' package.json)}
export IDE_VERSION="$version"
cargo build --locked --release --package ide-cli
# custom-protocol: the page embedded, as `tauri build` does, not the dev server's.
cargo build --locked --release --package ide-desktop --features tauri/custom-protocol

bundle=target/release/bundle/linux
rm -rf "$bundle"
install -D --strip --mode=755 target/release/ide "$bundle/ide.app/bin/ide"
install -D --strip --mode=755 target/release/ide-desktop "$bundle/ide.app/libexec/ide"
install -D --mode=644 desktop/ide.desktop "$bundle/ide.app/share/applications/ide.desktop"
install -D --mode=644 desktop/icons/icon.png "$bundle/ide.app/share/icons/hicolor/512x512/apps/ide.png"
tarball="$bundle/ide-$version-linux-$(uname -m).tar.gz"
tar --create --gzip --owner=0 --group=0 --file "$tarball" --directory "$bundle" ide.app
echo "$tarball"
