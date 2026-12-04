#!/bin/bash
# Usage: bash client/scripts/bundle-macos.sh  (builds client/target/bundle/Hato.app, ad-hoc signed)
set -euo pipefail

client="$(cd "$(dirname "$0")/.." && pwd)"
version="$(sed -n 's/^version = "\(.*\)"/\1/p' "$client/Cargo.toml" | head -1)"
app="$client/target/bundle/Hato.app"

cargo build --release --manifest-path "$client/Cargo.toml"

rm -rf "$app"
mkdir -p "$app/Contents/MacOS"
cp "$client/target/release/hato" "$app/Contents/MacOS/hato"
bash "$client/scripts/copy-core.sh" "$app/Contents/Resources/core"

cat > "$app/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleIdentifier</key>
	<string>ai.hato.app</string>
	<key>CFBundleName</key>
	<string>Hato</string>
	<key>CFBundleDisplayName</key>
	<string>Hato</string>
	<key>CFBundleExecutable</key>
	<string>hato</string>
	<key>CFBundlePackageType</key>
	<string>APPL</string>
	<key>CFBundleShortVersionString</key>
	<string>$version</string>
	<key>CFBundleVersion</key>
	<string>$version</string>
	<key>LSMinimumSystemVersion</key>
	<string>14.0</string>
	<key>NSHighResolutionCapable</key>
	<true/>
</dict>
</plist>
EOF

codesign --force --sign - "$app"
