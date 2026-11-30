#!/bin/sh
# Adds the Margin built in this folder to the Linux app launcher, for this user only (nothing needs sudo): a
# launcher entry and the icons, which the .deb would otherwise install. For running Margin from the source on
# Linux or a Chromebook without building and installing the .deb.
#
#   sh scripts/install-launcher.sh             add or update the entry
#   sh scripts/install-launcher.sh --wayland   the same, and the entry starts Margin under Wayland
#   sh scripts/install-launcher.sh --x11       the same, under X11
#   sh scripts/install-launcher.sh --remove    take the entry and the icons away again
#
# The entry starts target/release/margin in this folder, so build first (`npm run app`), and a later build is what
# the launcher starts. Without --wayland or --x11 Margin picks the display system itself (X11 on a Chromebook).
#
# The entry's file name is Margin's identifier (org.vikasmishra.margin.desktop), not margin.desktop: under Wayland
# ChromeOS finds the entry for a window by that id, and shows a generic icon on the shelf when it finds none.
# StartupWMClass does the same for X11.
#
# For testing: XDG_DATA_HOME=<folder> installs under that folder instead of ~/.local/share.

set -eu

ID=org.vikasmishra.margin
SIZES="16 24 32 48 64 128 256 512"
repo=$(cd "$(dirname "$0")/.." && pwd)
data="${XDG_DATA_HOME:-$HOME/.local/share}"
entry="$data/applications/$ID.desktop"
bin="$repo/target/release/margin"

fail() { printf 'install-launcher: %s\n' "$*" >&2; exit 1; }

refresh() {
  if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database "$data/applications" 2>/dev/null || true; fi
  if command -v gtk-update-icon-cache >/dev/null 2>&1; then gtk-update-icon-cache -q -t "$data/icons/hicolor" 2>/dev/null || true; fi
}

backend=""
remove=""
for arg in "$@"; do
  case "$arg" in
    --wayland) backend=wayland ;;
    --x11) backend=x11 ;;
    --remove) remove=1 ;;
    *) fail "unknown option $arg (use --wayland, --x11 or --remove)" ;;
  esac
done

[ "$(uname -s)" = Linux ] || fail "this adds a Linux launcher entry; run it on Linux."

if [ -n "$remove" ]; then
  rm -f "$entry"
  for s in $SIZES; do rm -f "$data/icons/hicolor/${s}x${s}/apps/margin.png"; done
  refresh
  echo "Removed Margin's launcher entry and icons from $data."
  exit 0
fi

[ -x "$bin" ] || fail "$bin is not there yet: build Margin first with 'npm run app'."
# The path goes into the entry in double quotes; these characters would need escaping there.
case "$bin" in
  *[\"\`\$\\]*) fail "the path $bin has a character a launcher entry cannot hold (\" \` \$ or \\)." ;;
esac

for s in $SIZES; do
  [ -f "$repo/build/icons/${s}x${s}.png" ] || fail "build/icons/${s}x${s}.png is missing."
  install -D -m 644 "$repo/build/icons/${s}x${s}.png" "$data/icons/hicolor/${s}x${s}/apps/margin.png"
done

# Quoted only when it must be (a space, say): a plain path is what every launcher reads the same way.
case "$bin" in
  *[!A-Za-z0-9/_.+@-]*) run="\"$bin\"" ;;
  *) run="$bin" ;;
esac
[ -z "$backend" ] || run="env GDK_BACKEND=$backend $run"
mkdir -p "$data/applications"
cat > "$entry" <<EOF
[Desktop Entry]
Type=Application
Name=Margin
Comment=A fast, local-first markdown note-taking app
Exec=$run
Icon=margin
StartupWMClass=margin
Categories=Office;
Terminal=false
EOF
refresh

echo "Added Margin to the launcher: $entry"
echo "It starts $bin${backend:+ under $backend}."
if [ -e "$data/applications/margin.desktop" ]; then
  echo "There is also an older entry, $data/applications/margin.desktop: remove it, or Margin is listed twice."
fi
echo "Quit Margin if it is open, then start it from the launcher. If the icon does not appear, restart Linux (on a Chromebook: right-click Terminal on the shelf, Shut down Linux)."
