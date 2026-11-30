#!/bin/bash
# Builds Margin from this folder and puts it where you start it from: the three steps done by hand until now
# (build, quit the running Margin, copy the new one in).
#
#   npm run app:install               build, replace the installed Margin, open it
#   npm run app:install -- --no-open  the same, without opening it afterwards
#
# On a Mac: `npm run app:pack` builds Margin.app; the Margin running from /Applications is asked to quit (your notes
# are saved as you type) only once the build has succeeded, so a failed build leaves it open; the new app is copied in
# under a hidden name and then takes the old one's place; and it is opened again.
#
# On Linux there is nothing to copy: the launcher entry (scripts/install-launcher.sh) starts target/release/margin
# in this folder. So this builds that and adds or updates the entry; --wayland and --x11 are passed on to it.
#
# scripts/install-latest.sh is the other way to get Margin onto a Mac: it downloads a released installer, for a
# computer that does not build.
#
# For testing: MARGIN_APPS=<folder> installs into that folder instead of /Applications, leaves a running Margin
# alone and does not open the new one.

set -euo pipefail

APPS="${MARGIN_APPS:-/Applications}"
repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
open_after=1
launcher_args=()

say() { printf '%s\n' "$*"; }
fail() { printf 'install-local: %s\n' "$*" >&2; exit 1; }

for arg in "$@"; do
  case "$arg" in
    --no-open) open_after="" ;;
    --wayland | --x11) launcher_args+=("$arg") ;;
    -h | --help) sed -n '2,19p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) fail "unknown option: $arg (see --help)" ;;
  esac
done

cd "$repo"

case "$(uname -s)" in
  Linux)
    npm run build
    cargo build --release -p margin-desktop
    sh scripts/install-launcher.sh ${launcher_args[@]+"${launcher_args[@]}"}
    say "Built. If Margin is open, quit and start it again to use the new build."
    exit 0
    ;;
  Darwin) ;;
  *) fail "this works on a Mac and on Linux." ;;
esac

# ---- 1. Build ------------------------------------------------------------------------------------
npm run app:pack
built="$repo/target/aarch64-apple-darwin/release/bundle/macos/Margin.app"
[ -d "$built" ] || fail "the build did not leave an app at $built."
version=$(plutil -extract CFBundleShortVersionString raw -o - "$built/Contents/Info.plist")

# ---- 2. Close the installed Margin, so it can be replaced ----------------------------------------
# Only the one started from the folder being installed into: a Margin run from the source (`npm run app`) is not it.
running() { pgrep -f "^$APPS/Margin.app/Contents/MacOS/" >/dev/null 2>&1; }
if [ -z "${MARGIN_APPS:-}" ] && running; then
  say "Closing Margin (your notes are saved as you type)…"
  osascript -e "tell application \"$APPS/Margin.app\" to quit" >/dev/null 2>&1 || true
  for _ in $(seq 10); do running || break; sleep 0.5; done
  # It did not answer (a dialog open, or it is stuck): end it, as `kill` by hand did.
  if running; then
    pkill -f "^$APPS/Margin.app/Contents/MacOS/" || true
    for _ in $(seq 10); do running || break; sleep 0.5; done
  fi
  running && fail "Margin is still open. Quit it and run this again; the new build is at $built."
fi

# ---- 3. Copy the new app in ----------------------------------------------------------------------
mkdir -p "$APPS"
# Under a hidden name first, so Spotlight and the like never list a half-copied app; then in the old one's place.
staging="$APPS/.Margin.app.new"
rm -rf "$staging"
# ditto keeps the app's signature and extended attributes intact.
ditto "$built" "$staging" || fail "could not write to $APPS. Is it a folder you can change?"
rm -rf "$APPS/Margin.app"
mv "$staging" "$APPS/Margin.app"
say "Margin $version is installed in $APPS."

if [ -z "${MARGIN_APPS:-}" ] && [ -n "$open_after" ]; then open "$APPS/Margin.app"; fi
exit 0
