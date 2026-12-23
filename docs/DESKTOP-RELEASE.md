# Desktop releases

The desktop apps are the Tauri shell in `shells/tauri` around the same web
page, talking to the native wallet engine, prover and QR reader
(`crates/vault-bridge`) instead of the wasm packages. `.github/workflows/release-desktop.yml` builds
them for Windows (x64), Linux (x64) and macOS (Apple silicon and Intel).
The Android app is built from the same shell; see [ANDROID.md](ANDROID.md).

## Making a release

1. Set the version from `web`, which updates `package.json` and
   `package-lock.json`:

   ```
   npm version <version> --no-git-tag-version
   ```

   The web app and the desktop apps both take their version from there,
   so pushing it to `main` also deploys the web app under that version,
   once you approve the deploy.
2. Commit and push that change, then tag the same commit and push the tag,
   for example:

   ```
   git tag desktop-v0.5.0
   git push origin desktop-v0.5.0
   ```

   The running apps compare the tag's version with their own to tell
   people a new version is out, so the two must match: the workflow stops
   if the tag does not name the version in `web/package.json`.
3. The workflow builds for the four targets; the build jobs can only read
   the repository. Once all four have built, a job of its own, which runs
   none of the build's code, lists the installers' SHA-256 in
   `SHA256SUMS`, records a build provenance attestation for them, and
   attaches them to a **draft** pre-release whose notes say "Unsigned test
   build". Try the installers, replace the notes with what people should
   read (the app's Download button opens this page), then publish the
   draft:
   - as a full release ("Set as a pre-release" unticked), for the apps'
     update notice to offer it;
   - as a pre-release, to share it with testers: the apps never offer a
     pre-release, nor a draft.

Two repository settings guard releases, since 2026-10-13. The tag ruleset
"Desktop release tags" lets only the repository's admin create, move or
delete a `desktop-v*` tag, so neither a workflow nor anyone else with write
access can start a release. Release immutability locks a published
release's files and tag: a mistake in one needs a new version, while a
draft stays editable.

A run started by hand from the Actions tab only builds. Start it on a
branch other than `main`: on `main` it stops at once (see
[HOSTING.md](HOSTING.md#deploying)). Every run, tagged or not, also keeps
the installers as workflow artifacts, for as long as the repository's
artifact retention setting says (90 days unless changed).

What each platform should get:

| Platform | Files |
|---|---|
| Windows | `.msi` and a `-setup.exe` (NSIS) |
| Linux | `.deb` and an `.rpm` |
| macOS | `.app` in a `.dmg`, one per chip |

A release also carries `SHA256SUMS`. No release has been published yet.

No AppImage: to make one, the bundler downloads AppRun, linuxdeploy and
three plugins while it builds, and checks none of them, and two of them
would ship inside it. The `.deb` and `.rpm` it makes by itself. If a
package for every Linux distribution is wanted later, look at Flatpak:
Flathub builds from sources pinned by checksum.

## Checking a download

`SHA256SUMS` lists each file's SHA-256, and GitHub keeps a signed
attestation, also in Sigstore's public log, that each file was built by
this workflow from the tagged commit. With the file and `SHA256SUMS` in one
folder:

```
sha256sum -c SHA256SUMS --ignore-missing
gh attestation verify <file> --repo codewordneptune/neptune-onyx
```

On Windows, `Get-FileHash <file>` in PowerShell prints the SHA-256 to
compare with the list. Both show that a file is the one the workflow
built, not that the build was safe, and neither replaces code signing.

## Building locally

Install Tauri's prerequisites for your system (on Linux, the packages the
workflow installs: `libwebkit2gtk-4.1-dev libappindicator3-dev
librsvg2-dev patchelf`), and the web app's dependencies once (`npm ci` in
`web`; the Tauri CLI is one of them). The Rust toolchain comes from
`rust-toolchain.toml`. Then, from `shells/tauri`:

```
npx --prefix ../../web tauri dev
npx --prefix ../../web tauri build
```

- `tauri dev` runs the shell against the web dev server on port 4400.
- `tauri build` makes the installers, in `target/release/bundle/` at the
  repository root unless `CARGO_TARGET_DIR` says otherwise. On Windows,
  keep that directory short, or the linker can fail on long paths: in
  PowerShell, run `$env:CARGO_TARGET_DIR = 'C:\nvnative'` first.
- `tauri build` replaces `web/dist` with the desktop page, which has no
  wasm, no service worker and no `staticwebapp.config.json`. Run
  `npm run build` in `web` again before you preview or deploy the web app.

## The app icon

The desktop icons (the files at the top of `shells/tauri/icons`, and
`ios/`) are generated from two drawings in `shells/tauri`, both white on a
black tile. `app-icon.svg` is the Onyx mark, its letters 68% of the tile
across. `app-icon-small.svg` is the stone on its own, 70% across, for every
picture of 32 px or less (a taskbar, a title bar), where the four letters
blur. The Android launcher icon in `icons/android/` has its own source; see
[shells/tauri/icons/README.md](../shells/tauri/icons/README.md).

After changing either drawing, generate each into an empty folder, from
`shells/tauri`, then let the script put the two sets together in `icons/`:

```
npx --prefix ../../web tauri icon app-icon.svg --ios-color "#0e1013" -o <an empty folder>
npx --prefix ../../web tauri icon app-icon-small.svg --ios-color "#0e1013" -o <another empty folder>
node icons/small-sizes.mjs <the first folder> <the second folder>
```

`--ios-color` is the tile's black: an iOS icon has no transparency, and
the tool fills the corners outside the rounded tile with white unless told
otherwise. The script leaves `icons/android/` alone. Without `-o`,
`tauri icon` overwrites it. After a change to `app-icon-small.svg`, also
copy `icons/32x32.png` to `web/public/icons/icon-32.png`: the installed web
app uses the same picture.

## Not done yet: signing and updates

These need keys only the maintainer can create. None of them goes in the
repository: each is a secret under Settings, Secrets and variables,
Actions. Adding a secret is not enough: a step must name it in its `env`.
Do not give signing keys to the build jobs, which run the dependencies'
build scripts. Sign in a job of its own, as the release job drafts the
release, with the keys in an environment that only tags can use and that
waits for your approval.

**macOS** (without it, macOS refuses to open the app until the person
allows it in System Settings, Privacy and Security). An Apple Developer
account, then:
`APPLE_CERTIFICATE` (the Developer ID Application certificate, a base64
.p12), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, and for
notarization `APPLE_ID`, `APPLE_PASSWORD` (an app-specific password) and
`APPLE_TEAM_ID`.

**Windows** (without it, SmartScreen warns on first run). A code signing
certificate from a certificate authority, or Azure Trusted Signing; the
signing command goes into `bundle.windows` in `tauri.conf.json`.

**Updates** (without them, a new version is a new download). From
`shells/tauri`, generate a key pair with
`npx --prefix ../../web tauri signer generate -w <a path outside the repository>`,
and keep the private key and its password as `TAURI_SIGNING_PRIVATE_KEY`
and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Then add the plugin to the shell
(`tauri-plugin-updater`, and `updater:default` in
`capabilities/desktop.json`, which applies to the desktop only), put the
public key in
`plugins.updater.pubkey` and the endpoint in `plugins.updater.endpoints`,
and set `bundle.createUpdaterArtifacts` to `true`; the app then checks the
release's `latest.json`. GitHub's `releases/latest` skips pre-releases, as
the update notice does, so a release meant for everyone is published as a
full release.

Until then the app only tells people that a newer version is out: when it
starts, and every six hours, it asks GitHub's releases API
(`web/src/components/DesktopUpdateNotice.tsx`) and links the newest full
release's page, built from its tag.

Linux packages are usually not signed.
