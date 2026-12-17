# Packaging and release runbook

FoldGraph ships as a Tauri 2 desktop app. This document is the per-platform build,
signing, and install guide for version `0.1.0` (bundle identifier `com.foldgraph.app`).
The build has no Node/npm step: Tauri serves the static `src/` folder and the Rust
binary owns every filesystem operation.

Every build prints a Tauri warning that the bundle identifier ends in `.app` and is
therefore not recommended. Keep `com.foldgraph.app` anyway: it is the identifier the
release requires.

What is committed:

| File | Purpose |
| --- | --- |
| `src-tauri/tauri.conf.json` | Shared metadata: product name, version, identifier, icon set, publisher, license, bundled README/LICENSE |
| `src-tauri/tauri.macos.conf.json` | `.app` + `.dmg` targets, macOS 14.0 minimum, hardened runtime, DMG layout |
| `src-tauri/tauri.windows.conf.json` | NSIS target, per-user install, WebView2 download bootstrapper |
| `src-tauri/tauri.linux.conf.json` | AppImage + `.deb` targets, deb runtime dependencies |
| `src-tauri/Info.plist` | macOS Files-and-Folders usage strings, merged into the bundle |
| `src-tauri/icons/` | Generated icon set (`icon.icns`, `icon.ico`, PNG sizes) from `app-icon.svg` |
| `LICENSE` | Proprietary, all rights reserved; copied into the bundle |
| `scripts/build-dmg.sh` | One-command macOS build, signature verification, verified DMG, SHA-256 checksum |
| `.github/workflows/release.yml` | Tag/dispatch release workflow: tests, DMG + checksum artifact, GitHub Release |

Do not commit signing certificates, API keys, passwords, or `.env` files. Tauri reads
signing material from the environment at build time.

## macOS

### Prerequisites

- macOS 14 or newer on the build machine.
- Xcode Command Line Tools: `xcode-select --install`.
- A Rust toolchain (`rustup` or Homebrew `rust`).
- Tauri CLI 2: `cargo install tauri-cli --version "^2"` (this repository was built
  with `tauri-cli 2.13.0`).
- No Node.js or npm.

### Local ad-hoc build (no Apple credentials)

From the repository root, build the signed app bundle, verified DMG, and SHA-256 checksum in
one command:

```bash
scripts/build-dmg.sh
```

The script:

- reads the version from `src-tauri/tauri.conf.json` and maps `uname -m` to Tauri's artifact
  naming (`arm64` → `aarch64`, `x86_64` → `x64`);
- defaults `APPLE_SIGNING_IDENTITY="-"` (ad-hoc) when unset; a Developer ID identity plus
  Apple notarization variables is passed through to Tauri untouched;
- builds only the app bundle with `cargo tauri build --bundles app`, explicitly skipping
  Tauri's `bundle_dmg.sh` DMG step;
- verifies `codesign --verify --deep --strict` and requires `Identifier=com.foldgraph.app`;
- stages `FoldGraph.app` and an `/Applications` symlink in a temporary directory, creates the
  DMG with `hdiutil create -volname FoldGraph -srcfolder … -ov -format UDZO`, runs
  `hdiutil verify`, and writes `<dmg>.sha256`;
- cleans up its temporary staging directory (and detaches only a device it attached) on exit;
- accepts `--no-build` to package an existing
  `src-tauri/target/release/bundle/macos/FoldGraph.app` (useful in CI matrix jobs).

**Why the Tauri DMG step is bypassed:** on this macOS Tauri's `bundle_dmg.sh` calls deprecated
`hdiutil` forms and fails with `hdiutil: couldn't unmount "disk10" - Resource busy`, leaving a
mounted volume behind. Building with `--bundles app` never runs that script; the DMG is made
directly with `hdiutil create` over a staging folder containing `FoldGraph.app` and the
`Applications` symlink. The resulting image is a plain UDZO DMG (no Finder-window layout and
no EULA prompt).

Build result on this machine (macOS 27.2.1, Apple silicon, 2026-12-17): `FoldGraph.app`,
`FoldGraph_0.1.0_aarch64.dmg`, and `FoldGraph_0.1.0_aarch64.dmg.sha256` under
`src-tauri/target/release/bundle/`. The ad-hoc app reports `Signature=adhoc` with the
hardened-runtime flag.

If you only need the raw app-only build without packaging:

```bash
cd src-tauri
APPLE_SIGNING_IDENTITY="-" cargo tauri build --bundles app
```

`-` is an ad-hoc signature. It makes the binary runnable on the build machine but is
not a Developer ID signature: Gatekeeper rejects the DMG on other Macs, and the app
cannot be notarized. This is the intended build when no Developer ID is available.

Artifacts (Apple silicon; Intel uses `x64`, a universal build uses `universal`):

- `src-tauri/target/release/bundle/macos/FoldGraph.app`
- `src-tauri/target/release/bundle/dmg/FoldGraph_0.1.0_aarch64.dmg`
- `src-tauri/target/release/bundle/dmg/FoldGraph_0.1.0_aarch64.dmg.sha256`

Verify the app, DMG, and checksum:

```bash
cd src-tauri
codesign -dv --verbose=4 target/release/bundle/macos/FoldGraph.app
# expect: Signature=adhoc, Identifier=com.foldgraph.app, flags=0x10002(adhoc,runtime)

plutil -p target/release/bundle/macos/FoldGraph.app/Contents/Info.plist \
  | grep -E "CFBundleIdentifier|CFBundleShortVersionString|LSMinimumSystemVersion|UsageDescription"

ls target/release/bundle/macos/FoldGraph.app/Contents/Resources
# expect README.md and LICENSE (plus the icon)

hdiutil verify target/release/bundle/dmg/FoldGraph_0.1.0_aarch64.dmg
(cd target/release/bundle/dmg && shasum -a 256 -c FoldGraph_0.1.0_aarch64.dmg.sha256)
# expect: FoldGraph_0.1.0_aarch64.dmg: OK

hdiutil attach -nobrowse -readonly target/release/bundle/dmg/FoldGraph_0.1.0_aarch64.dmg
# drag FoldGraph.app to Applications, then:
hdiutil detach "/Volumes/FoldGraph"
```

The checksum file records the DMG basename, so `shasum -a 256 -c
FoldGraph_0.1.0_aarch64.dmg.sha256` must run from the `dmg/` folder.

On a clean machine the ad-hoc bundle must be unquarantined manually
(`xattr -dr com.apple.quarantine /Applications/FoldGraph.app`) or launched with
right-click → Open. Say so in any hand-off; never present an ad-hoc build as a
Gatekeeper-clean release.

### Developer ID signing and notarization

Prerequisites the owner must supply:

1. An Apple Developer Program membership and a **Developer ID Application**
   certificate in the login keychain. Confirm it with:
   ```bash
   security find-identity -v -p codesigning
   ```
   The line must read `Developer ID Application: <Name> (<TEAMID>)`.
2. The 10-character Team ID from the developer account membership page.
3. Notarization credentials, one of:
   - Apple ID + an app-specific password from appleid.apple.com, plus the Team ID; or
   - an App Store Connect API key (`.p8`, key ID, issuer ID) with the Notary Tool role.

Tauri signs and notarizes automatically when the environment is complete:

```bash
cd src-tauri
export APPLE_SIGNING_IDENTITY="Developer ID Application: <Name> (<TEAMID>)"
export APPLE_TEAM_ID="<TEAMID>"
export APPLE_ID="<apple-id@example.com>"
export APPLE_PASSWORD="<app-specific-password>"
cargo tauri build
```

or with an API key:

```bash
export APPLE_SIGNING_IDENTITY="Developer ID Application: <Name> (<TEAMID>)"
export APPLE_API_KEY="<key-id>"
export APPLE_API_ISSUER="<issuer-uuid>"
export APPLE_API_KEY_PATH="/absolute/path/AuthKey_<key-id>.p8"
cargo tauri build
```

To skip Tauri's DMG bundler step, export the same variables and run `scripts/build-dmg.sh`
instead of `cargo tauri build`: Tauri still signs and notarizes the `.app` bundle, and the
script then packages the app into the DMG and writes its checksum.

Tauri signs the `.app` with the hardened runtime (enabled by
`tauri.macos.conf.json`), notarizes it, and staples the ticket. With the CLI version
pinned here (`tauri-cli 2.13.0` / `tauri-bundler 2.11.0`) the DMG itself is not
submitted to the notary service, so notarize and staple the DMG manually before
distribution:

```bash
DMG="target/release/bundle/dmg/FoldGraph_0.1.0_aarch64.dmg"
xcrun notarytool submit "$DMG" --keychain-profile foldgraph-notary --wait
xcrun stapler staple "$DMG"
xcrun stapler validate "$DMG"
```

The credentials are read from the environment only; nothing is written to the
repository.

If you need the manual path (for example when the CLI skips a step):

```bash
APP="target/release/bundle/macos/FoldGraph.app"
DMG="target/release/bundle/dmg/FoldGraph_0.1.0_aarch64.dmg"

codesign --force --options runtime --timestamp \
  --sign "Developer ID Application: <Name> (<TEAMID>)" "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"

xcrun notarytool store-credentials foldgraph-notary \
  --apple-id "<apple-id@example.com>" --team-id "<TEAMID>" \
  --password "<app-specific-password>"
xcrun notarytool submit "$DMG" --keychain-profile foldgraph-notary --wait
xcrun stapler staple "$DMG"
xcrun stapler validate "$DMG"

spctl --assess --type open --context context:primary-signature -v "$DMG"
# expect: accepted, source=Notarized Developer ID
```

Notes:

- Notarization requires a Developer ID signature with hardened runtime and a secure
  timestamp; ad-hoc signatures are rejected by the notary service.
- Staple the DMG after notarization so Gatekeeper works offline. Staple the `.app`
  too if it is distributed outside the DMG.
- `hdiutil` is the fallback when Tauri's Finder-driven DMG styling fails with an
  Apple Events error (`-1743`): create a plain DMG from the built `.app` with
  `hdiutil create -volname FoldGraph -srcfolder <stage> -ov -format UDZO <path>.dmg`.
  `scripts/build-dmg.sh` automates that path because `bundle_dmg.sh` also calls deprecated
  `hdiutil` forms on this macOS and fails with `hdiutil: couldn't unmount "disk10" - Resource busy`,
  sometimes leaving a mounted volume behind. Building with `--bundles app` skips
  `bundle_dmg.sh` entirely.

## Cutting a release

The release workflow is `.github/workflows/release.yml` (macOS `macos-14` runner).

1. Make sure the release commit is on `main`; the workflow rejects a tag that is not an
   ancestor of `origin/main`.
2. Tag and push:

   ```bash
   git tag v0.1.0
   git push origin v0.1.0
   ```

3. The workflow runs `npm run test:layout`, `cargo fmt --check`,
   `cargo clippy --all-targets -- -D warnings`, `cargo test`, and `scripts/build-dmg.sh`.
   It uploads the `.dmg` and `.dmg.sha256` as workflow artifacts and creates a GitHub
   Release titled `FoldGraph v0.1.0` with the DMG, checksum, and generated notes.
   Re-running uploads with `--clobber` replaces existing release assets.
4. A manual **Release** workflow dispatch builds and uploads artifacts when no tag is
   supplied, or publishes the tag given in its optional `tag` input (which must start with
   `v` and point at a commit on `main`).

The workflow uses an ad-hoc signature (the script default `APPLE_SIGNING_IDENTITY="-"`):
no Apple signing or notarization credentials are stored in the repository. Until secrets
and the Developer ID/notarization steps above are wired in, GitHub release artifacts carry
the same Gatekeeper caveat as local ad-hoc builds.

## Windows

### Prerequisites

- Windows 10 or 11, x64. Tauri bundles are built on a Windows host (cross-compiling
  from macOS is not supported for the installer).
- Visual Studio Build Tools with the **Desktop development with C++** workload and a
  Windows 10/11 SDK.
- Rust stable with the `x86_64-pc-windows-msvc` toolchain.
- Tauri CLI 2: `cargo install tauri-cli --version "^2"`.
- WebView2 runtime: included in Windows 11; on Windows 10 the installer downloads the
  bootstrapper (internet required at install time).
- NSIS itself does not need a manual install; the Tauri CLI downloads its pinned NSIS
  distribution on the first bundle (internet required on the build machine).

### Build

```powershell
cd src-tauri
cargo tauri build
```

Artifact:

- `src-tauri\target\release\bundle\nsis\FoldGraph_0.1.0_x64-setup.exe`

Configuration chooses the NSIS target only (`tauri.windows.conf.json`), a per-user
install (`installMode: "currentUser"`, no elevation) and the WebView2
`downloadBootstrapper` install mode. Optional Authenticode signing is configured with
`bundle.windows.certificateThumbprint`, `digestAlgorithm`, and `timestampUrl`; no
certificate is committed.

**Unverified:** this configuration has not been built or run on Windows from this
machine. Treat the command and artifact name as documented intent, not a tested
result.

## Linux

### Prerequisites (Ubuntu 24.04)

```bash
sudo apt update
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
cargo install tauri-cli --version "^2"
```

### Build

```bash
cd src-tauri
cargo tauri build
```

Artifacts:

- `src-tauri/target/release/bundle/appimage/FoldGraph_0.1.0_amd64.AppImage`
- `src-tauri/target/release/bundle/deb/FoldGraph_0.1.0_amd64.deb`

Runtime and packaging notes:

- The `.deb` declares `libwebkit2gtk-4.1-0`, `libgtk-3-0 | libgtk-3-0t64` (the
  GTK 3 package is `libgtk-3-0t64` on Ubuntu 24.04), and `libglib2.0-bin`. The last
  one provides `/usr/bin/gio`, which the `trash` crate needs for Move to Trash; without
  it the app reports a `gio` install hint.
- AppImage needs FUSE 2 (`libfuse2` on 22.04, `libfuse2t64` on 24.04) to run directly.
  Without FUSE, run `./FoldGraph_0.1.0_amd64.AppImage --appimage-extract-and-run`.
- Install the deb with `sudo apt install ./FoldGraph_0.1.0_amd64.deb` (apt resolves the
  declared dependencies).

**Unverified:** neither the AppImage nor the `.deb` has been built or run from this
machine. The dependency list and installer config are documented intent.

## Bundle metadata and resources

The shared config pins:

- product name `FoldGraph`, version `0.1.0`, identifier `com.foldgraph.app`;
- category `Productivity`, publisher `FoldGraph`;
- proprietary license with `LICENSE` included in the bundle;
- `README.md` and `LICENSE` copied into the macOS app's `Contents/Resources` and into
  the resource directory on other platforms;
- the generated icon set (`icon.icns`, `icon.ico`, PNG sizes) from `app-icon.svg`.

To regenerate icons after changing `app-icon.svg`:

```bash
cd src-tauri
cargo tauri icon app-icon.svg
```

The `Info.plist` contains the five Files-and-Folders usage descriptions (Desktop,
Documents, Downloads, removable volumes, network volumes). It is merged into the
generated plist and must not override `CFBundleIdentifier`, `CFBundleShortVersionString`
or `LSMinimumSystemVersion`.

Version bumps must update `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`
together, then refresh `Cargo.lock` with `cargo check`.

## Release checklist

1. `cd src-tauri && cargo fmt --check`
2. `cargo clippy --all-targets -- -D warnings`
3. `cargo test`
4. Build the macOS DMG with the script (ad-hoc by default, or with your Developer ID and
   notarization environment set): `scripts/build-dmg.sh`. Check the checksum from the
   `dmg/` folder: `shasum -a 256 -c FoldGraph_0.1.0_aarch64.dmg.sha256`. On Windows and
   Linux, use plain `cargo tauri build`.
5. Verify the platform artifact, signature, and (macOS Developer ID builds) the
   notarization ticket; inspect `Contents/Info.plist` and `Contents/Resources`.
6. Install from the artifact and run the packaged-app QA in `README.md`.
7. Confirm `git grep -nE "BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY|APPLE_PASSWORD|APPLE_API_KEY"` finds
   only documentation placeholders, and `git status` is clean.
8. Publish the release by pushing a `v*` tag whose commit is on `main`:
   `git tag v0.1.0 && git push origin v0.1.0` (see [Cutting a release](#cutting-a-release)).

## Unverified from this machine

The build host is macOS 27.2.1 on Apple silicon and has no Developer ID identity
(`security find-identity -v -p codesigning` reports 0 valid identities). Therefore:

- The macOS build is ad-hoc signed and **not notarized**. Gatekeeper will reject it on
  other Macs; the commands above are the documented Developer ID path.
- The macOS app was installed from the DMG into a throwaway `~/Applications` folder,
  given a clean profile, and launched with a synthetic fixture: the welcome screen and
  the historical one-time first-run sheet appeared, and the next launch restored the
  seeded root and opened the graph with files visible by default and the RKS-46 load
  HUD (`Loaded 10 levels`, 32 items / 17 folders). A seeded window rectangle also
  restored on the packaged bundle. `docs/screenshots/graph.png` comes from that
  packaged build; RKS-153 replaced the first-run sheet with Welcome, the sample
  workspace, and coach tips, whose Chromium-harness screenshots are
  `docs/screenshots/welcome.png`, `coach-tip.png`, and `sample-graph.png`.
- The packaged GUI drag + `Cmd+Z` step could not be driven from this shell: `osascript`
  has no assistive access (`-1719`) and the session screen was locked, so synthetic
  clicks were ignored. Move/apply/undo is covered by `cargo test` (`apply_test`,
  `undo_test`, `ops_flow_test`) and the renderer harness; the manual drag check remains
  for a human. The historical first-run Continue click was not re-run for the same
  reason; the RKS-153 Welcome/sample/tips flow is covered by the renderer harness.
- Windows NSIS packaging was not built or run (no Windows host).
- Linux AppImage/`.deb` packaging was not built or run (no Linux host/desktop), and the
  `gio`/FUSE behavior was not exercised.
- The QA checklist in `README.md` marks every Windows/Linux item as unverified; only
  the macOS items that were actually run are reported as passing.
