#!/usr/bin/env bash
# Build, verify, and package FoldGraph as a macOS DMG with a SHA-256 checksum.
#
# Usage:
#   scripts/build-dmg.sh [--no-build]
#
# Options:
#   --no-build   Package the existing
#                src-tauri/target/release/bundle/macos/FoldGraph.app instead of building.
#   -h, --help   Show this help.
#
# Environment:
#   APPLE_SIGNING_IDENTITY   Code-signing identity. Defaults to "-" (ad-hoc) when unset.
#                            With a Developer ID identity plus notarization variables
#                            (APPLE_ID/APPLE_PASSWORD/APPLE_TEAM_ID or APPLE_API_KEY/...),
#                            Tauri signs and notarizes the app as documented in
#                            docs/packaging.md. Credentials are never written by this script.
#
# Tauri's bundle_dmg.sh is bypassed on purpose: it calls deprecated hdiutil forms and can
# fail with "hdiutil: couldn't unmount ... - Resource busy", leaving a mounted volume
# behind. This script builds only the app bundle (--bundles app), verifies its signature,
# stages FoldGraph.app plus an Applications symlink, and creates the DMG with
# hdiutil create -srcfolder.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC_TAURI_DIR="$REPO_ROOT/src-tauri"
CONFIG="$SRC_TAURI_DIR/tauri.conf.json"
APP_PATH="$SRC_TAURI_DIR/target/release/bundle/macos/FoldGraph.app"
DMG_DIR="$SRC_TAURI_DIR/target/release/bundle/dmg"

NO_BUILD=0
STAGE_DIR=""
MOUNTED_DEVICE=""

usage() {
  cat <<'EOF'
Usage: scripts/build-dmg.sh [--no-build]

Builds FoldGraph.app (app-only target, skipping Tauri's DMG bundler), verifies the code
signature and bundle identifier, then creates and verifies:
  src-tauri/target/release/bundle/dmg/FoldGraph_<version>_<arch>.dmg
  src-tauri/target/release/bundle/dmg/FoldGraph_<version>_<arch>.dmg.sha256

Options:
  --no-build   Package the existing
               src-tauri/target/release/bundle/macos/FoldGraph.app instead of building.
  -h, --help   Show this help.

Environment:
  APPLE_SIGNING_IDENTITY   Defaults to "-" (ad-hoc) when unset. A Developer ID identity
                           plus Apple notarization variables is passed through to Tauri.
EOF
}

log() {
  printf '==> %s\n' "$*"
}

die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

cleanup() {
  local status=$?
  set +e
  if [ -n "$MOUNTED_DEVICE" ]; then
    hdiutil detach "$MOUNTED_DEVICE" -force >/dev/null 2>&1 || true
  fi
  if [ -n "$STAGE_DIR" ] && [ -d "$STAGE_DIR" ]; then
    rm -rf "$STAGE_DIR"
  fi
  exit "$status"
}
trap cleanup EXIT

while [ "$#" -gt 0 ]; do
  case "$1" in
    --no-build)
      NO_BUILD=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf 'error: unknown option: %s\n\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

[ "$(uname -s)" = "Darwin" ] || die "build-dmg.sh supports macOS only (found $(uname -s))"

[ -f "$CONFIG" ] || die "missing $CONFIG"
VERSION="$(sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$CONFIG" | head -n 1)"
[ -n "$VERSION" ] || die "could not read version from $CONFIG"

case "$(uname -m)" in
  arm64) ARCH="aarch64" ;;
  x86_64) ARCH="x64" ;;
  *) die "unsupported architecture: $(uname -m) (expected arm64 or x86_64)" ;;
esac

if [ -z "${APPLE_SIGNING_IDENTITY:-}" ]; then
  APPLE_SIGNING_IDENTITY="-"
fi
export APPLE_SIGNING_IDENTITY

log "FoldGraph $VERSION ($ARCH)"
if [ "$APPLE_SIGNING_IDENTITY" = "-" ]; then
  log "Signing: ad-hoc (-)"
else
  log "Signing: $APPLE_SIGNING_IDENTITY (Tauri notarizes when Apple credentials are set)"
fi

if [ "$NO_BUILD" -eq 1 ]; then
  [ -d "$APP_PATH" ] || die "--no-build: missing app bundle at $APP_PATH"
  log "Skipping build; packaging existing FoldGraph.app"
else
  log "Building FoldGraph.app only (--bundles app; bypassing Tauri's bundle_dmg.sh)"
  ( cd "$SRC_TAURI_DIR" && cargo tauri build --bundles app )
fi
[ -d "$APP_PATH" ] || die "expected app bundle not found: $APP_PATH"

log "Verifying code signature"
codesign --verify --deep --strict "$APP_PATH"
log "codesign --verify --deep --strict passed"

SIG_INFO="$(codesign -dv --verbose=4 "$APP_PATH" 2>&1)"
printf '%s\n' "$SIG_INFO" | grep -E '^(Identifier|Signature|TeamIdentifier|Flags)=' || true
IDENTIFIER="$(printf '%s\n' "$SIG_INFO" | sed -n 's/^Identifier=//p' | head -n 1)"
[ "$IDENTIFIER" = "com.foldgraph.app" ] \
  || die "unexpected bundle identifier: ${IDENTIFIER:-<missing>} (expected com.foldgraph.app)"

STAGE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/foldgraph-dmg.XXXXXX")"
log "Staging FoldGraph.app and Applications symlink"
ditto "$APP_PATH" "$STAGE_DIR/FoldGraph.app"
ln -s /Applications "$STAGE_DIR/Applications"

DMG_BASENAME="FoldGraph_${VERSION}_${ARCH}.dmg"
DMG_PATH="$DMG_DIR/$DMG_BASENAME"
CHECKSUM_PATH="$DMG_PATH.sha256"
mkdir -p "$DMG_DIR"

log "Creating DMG"
hdiutil create \
  -volname FoldGraph \
  -srcfolder "$STAGE_DIR" \
  -ov \
  -format UDZO \
  "$DMG_PATH"

log "Verifying DMG"
hdiutil verify "$DMG_PATH"

log "Writing and verifying SHA-256 checksum"
(
  cd "$DMG_DIR"
  shasum -a 256 "$DMG_BASENAME" > "${DMG_BASENAME}.sha256"
  shasum -a 256 -c "${DMG_BASENAME}.sha256"
)

printf '\nArtifacts:\n'
printf '  DMG:    %s\n' "$DMG_PATH"
printf '  SHA256: %s\n' "$CHECKSUM_PATH"
printf 'Checksum: '
cat "$CHECKSUM_PATH"
printf '\nVerify from %s:\n' "$DMG_DIR"
printf '  shasum -a 256 -c %s\n' "${DMG_BASENAME}.sha256"
