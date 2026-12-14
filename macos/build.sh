#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p dist/build
work=$(mktemp -d dist/build.XXXXXX)
app="$work/AgentBridge.app"
bin="$app/Contents/MacOS"
res="$app/Contents/Resources"
version=$(node -p "require('./package.json').version")
mkdir -p "$bin" "$res/AgentBridge"
git ls-files -z bridge.mjs package.json lib web examples/login | tar -cf - --null -T - | tar -xf - -C "$res/AgentBridge"
cp "$(command -v node)" "$bin/node"
cp "$(dirname "$(command -v node)")/../LICENSE" "$res/Node-LICENSE.txt"
swiftc -module-cache-path dist/build/cache -target arm64-apple-macosx14.0 macos/main.swift -o "$bin/AgentBridge"
magick -size 1024x1024 xc:none -draw "scale 20.6,20.6 translate 4.85,4.85 fill '#103c36' roundrectangle 0,0 40,40 11,11 fill none stroke-width 3 stroke-linecap round stroke-linejoin round stroke '#8ff2c9' path 'M8 24v-5q0-6 6-6h13m-5-5 5 5-5 5' stroke white path 'M32 16v5q0 6-6 6H13m5-5-5 5 5 5'" "$work/base.png"
python3 - "$work/base.png" "$res/Icon.icns" <<'PYTHON'
import struct, subprocess, sys
def chunk(tag, data):
    return struct.pack(">4sI", tag, len(data)+8) + data
icons = b""
for size, tag in zip((16,32,64,128,256,512,1024), (b"icp4",b"icp5",b"icp6",b"ic07",b"ic08",b"ic09",b"ic10")):
    icons += chunk(tag, subprocess.check_output(["magick", sys.argv[1], "-resize", str(size), "PNG32:-"]))
open(sys.argv[2], "wb").write(chunk(b"icns", icons))
PYTHON
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>AgentBridge</string>
<key>CFBundleIdentifier</key><string>local.agentbridge.demo</string>
<key>CFBundleName</key><string>AgentBridge</string>
<key>CFBundleIconFile</key><string>Icon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundleVersion</key><string>2</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
</dict></plist>
PLIST
codesign --force --sign - "$bin/node"
codesign --sign - "$app"
codesign --verify --deep --strict "$app"
if [[ -d dist/AgentBridge.app ]]; then mv dist/AgentBridge.app "$work/previous.app"; fi
mv "$app" dist/AgentBridge.app
ditto -c -k --norsrc --noextattr --keepParent dist/AgentBridge.app "dist/AgentBridge-$version-macOS-arm64.zip"
