#!/usr/bin/env bash
# Builds "Minuta Facilito.app" in desktop/dist. macOS asks for the microphone and for system audio
# recording ("Ellos") only for a bundled app that declares why, so run the app from this bundle.
set -euo pipefail
cd "$(dirname "$0")/.."

cargo build --release
target_dir="${CARGO_TARGET_DIR:-target}"
app="dist/Minuta Facilito.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS"
cp "$target_dir/release/minuta-facilito" "$app/Contents/MacOS/minuta-facilito"
version="$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>es</string>
  <key>CFBundleName</key><string>Minuta Facilito</string>
  <key>CFBundleDisplayName</key><string>Minuta Facilito</string>
  <key>CFBundleIdentifier</key><string>app.minutafacilito.desktop</string>
  <key>CFBundleExecutable</key><string>minuta-facilito</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>Minuta Facilito graba tu voz en las reuniones para generar la minuta.</string>
  <key>NSAudioCaptureUsageDescription</key><string>Minuta Facilito graba el audio de los demás participantes de la reunión.</string>
</dict>
</plist>
PLIST
# A config file next to the executable travels with the app.
if [ -f minuta-facilito.json ]; then cp minuta-facilito.json "$app/Contents/MacOS/"; fi
codesign --force --deep --sign - "$app"
echo "Listo: $app"
