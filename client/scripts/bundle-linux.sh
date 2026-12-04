#!/bin/bash
# Usage: bash client/scripts/bundle-linux.sh <icon.png>  (builds client/target/bundle/hato-linux/)
set -euo pipefail

client="$(cd "$(dirname "$0")/.." && pwd)"
icon="${1:?icon.png path required}"
out="$client/target/bundle/hato-linux"

cargo build --release --manifest-path "$client/Cargo.toml"

rm -rf "$out"
mkdir -p "$out"
cp "$client/target/release/hato" "$out/hato"
cp "$icon" "$out/hato.png"
bash "$client/scripts/copy-core.sh" "$out/core"

cat > "$out/hato.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Hato
Exec=hato
Icon=hato
Categories=Utility;
Terminal=false
EOF
