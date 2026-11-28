#!/bin/sh
# The Apple-silicon installer: the app Tauri built, a link to Applications and the printable guides, in a compressed
# disk image made by hdiutil. Run after `npx tauri build --target aarch64-apple-darwin --bundles app` and
# `npm run docs:pdf`; writes release/Margin-<version>-<ARCH, default arm64>.dmg.
set -eu
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
arch=${ARCH:-arm64}
app=$(ls -d target/*/release/bundle/macos/Margin.app target/release/bundle/macos/Margin.app 2>/dev/null | head -1)
[ -n "$app" ] && [ -d "$app" ] || { echo "No Margin.app: build it first with npx tauri build --bundles app" >&2; exit 1; }
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
cp -R "$app" "$stage/"
ln -s /Applications "$stage/Applications"
[ -d build/Documentation ] && cp -R build/Documentation "$stage/Documentation"
mkdir -p release
out="release/Margin-$version-$arch.dmg"
rm -f "$out"
hdiutil create -volname "Margin $version" -srcfolder "$stage" -fs HFS+ -format UDZO -ov "$out" >/dev/null
echo "$out"
