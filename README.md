# Abyss

A self-custodial Android wallet for [Neptune Cash](https://neptune.cash) (NPT),
built to work on GrapheneOS too. Unofficial, and in testing.

**Abyss is based on [Neptune Onyx](https://github.com/codewordneptune/neptune-onyx)**
by codewordneptune, under the same licences. The wallet engine, the prover and
most of the interface are Onyx's; so is most of the text below.

What Abyss adds:

- Fingerprint unlock, with a key kept by the phone's secure hardware.
- Saving backup files, spreadsheets and contacts on Android.
- Connections through Tor, with Orbot, and nodes at a .onion address.
- Statistics: spending by month and year, categories, a budget, a savings goal.
- French, by the phone's language or in Settings, Appearance.
- Recovery parts: the seed phrase cut into three or five parts for people you
  trust, some of which together give it back. The same scheme as
  `neptune-cli shamir-share`.
- Cheques: NPT sent by a code, to someone who may not have a wallet yet.
- Names (off until asked for in Settings): `yourname.npt`, written on the chain, to be paid without a long
  address. A convention of Abyss, which other wallets do not read yet.
- Check the chain: verify the newest block's proof on the phone, and with it
  every block since the epsilon fork, without trusting the node.
- Notifications that a payment may have arrived, without Google's services or
  any push server: the phone looks through new blocks itself.
- Shared vaults, **on the test networks only**: a coin that moves when enough
  of its members agree, such as two of three, with hash-based one-time
  signatures checked in the lock script (`crates/vault-core/src/shared.rs`).
  New cryptographic code, which needs reviewers.
- Vaults with an heir, **on the test networks only**: a coin its owner can take
  back at any time and an heir can take from a chosen date on. The lock script
  (`crates/vault-core/src/heir.rs`) is new and needs reviewers.
- The seed phrase copied as a secret and cleared from the clipboard after a
  minute, and read out whole by Android's screen reader.

> **Early software.** It has not been independently audited, and Abyss has not
> yet made a real payment on a phone. A bug could lose funds. Use only amounts
> you can afford to lose, and keep your seed phrase safe.

**Test builds** are made by the "Android test build" action, under Artifacts on
each run's page. Each is signed with a throwaway key, so a new one means
uninstalling the old one, which deletes the wallet: write down the seed phrase
first. The steps are in [NOTRE-WALLET.md](NOTRE-WALLET.md), in French.

The pictures under docs/screenshots, and the pages about the web and desktop
apps, are Onyx's.

## Contents

- [Features](#features)
- [Platforms](#platforms)
- [Before you use it](#before-you-use-it)
- [Security and privacy](#security-and-privacy)
- [Backup and recovery](#backup-and-recovery)
- [Getting help](#getting-help)
- [Development](#development)
- [Documentation](#documentation)
- [Licence](#licence)

## Features

**Wallets**

- Create a wallet with a new 18-word seed phrase, which you confirm by
  filling in its missing words.
- Restore from a seed phrase or a backup file. A mistyped word is pointed
  out as you type.
- Keep several wallets on one device, each with its own seed phrase,
  password and backup, and switch between them in the header.

**Receiving**

- Three kinds of address, Standard, Short and View-only, each with a QR
  code. Make a new address for each payer and name it after them.
- Payment requests, as NIP-002 links or QR codes, with an amount, your name
  and a note.
- An address's viewing key and receiver preimage, to watch that address
  from another wallet. Shown under the address list, after the password.
- Incoming payments show as pending until they are in a block.

**Sending**

- A review before anything is sent: the amount, the fee and the total. The
  app asks for your password (or passkey) before each send; you can turn
  that off in Settings, Security.
- Fee presets (Low, Medium, High) or a fee of your own. Max fills in the most
  that can be sent after the fee and any other recipients.
- Saved contacts. A typed or pasted address that is a contact shows its
  name; a name that came in a payment request is marked unverified.
  Export the list as a spreadsheet (CSV) and import it on another device:
  the import shows what it would add before it adds anything, and never
  changes a contact you already have. The file is not encrypted.
- Pay up to 10 recipients in one transaction, with one proof and one fee,
  and add a note for yourself that History keeps.
- Scan a QR code with the camera, or from an image you choose or paste. In
  the Android and desktop apps, a `neptunecash:` payment link opens Send,
  filled in. On Android the installed web app takes an address or a payment
  request shared from another app.
- One form at every size: who, how much, the fee. The amount is large. With
  several recipients the one being filled in stays open, the rest fold into
  rows, and a total joins the fee. The review reads like a receipt, and its
  button says what it sends.

**History**

- Payments by day, each with its details: the coins, and on Mainnet a link
  to each on the explorer.
- Search once History is long, by name, note, amount or address, and show
  only what was sent, received or is waiting, or only one month or year,
  with what that period received and sent.
- The payments one of your addresses received, together: its count on
  Receive leads to them, and a payment's details say which address it was
  paid to.
- Export History as a spreadsheet (CSV), all of it, one year or one
  month, for bookkeeping. The file is not encrypted.
- A note of your own on any send, and on any payment received once a block
  confirms it, added or changed in its details.
- A send that the node has stopped carrying is marked "Not going through".
  You can give up on a pending send to free its coins. It may still go
  through, so your next send, to anyone, spends one of its coins, and only
  one of the two can.
- A send that was not sent can be removed from History once it can no
  longer go through.
- Hide amounts with one tap, for using the wallet where others can see. The
  review before a send still shows what it sends.
- Rescan the chain, fast, or privately from a month or a block you choose.
  A rescan can look for payments on more addresses than usual, for a seed
  phrase that neptune-core or another wallet uses too.

**Security and settings**

- Passkey unlock where the browser supports it.
- The wallet locks after 1 to 30 minutes idle (not while a send or a long
  scan runs), when it goes to the background (at once, or after 30 seconds
  or 2 minutes), and from the header menu.
- Change your password, and export encrypted backup files.
- Light and dark themes, following the system or your choice.
- Optionally, an estimate of the balance in another currency. It is off by
  default, because it asks a price site
  ([docs/PRIVACY.md](docs/PRIVACY.md)).
- Diagnostics (Settings, Advanced) and Report a problem (Settings, About)
  show how this device runs the wallet, and copy the details only when you
  ask.

## Platforms

These are Onyx's own results, made before Abyss. Abyss has so far run only on
an emulator, Android 14.

| Platform | Status |
|---|---|
| Android, Chrome (installed web app) | Main target. Tested on a Galaxy S24, including Mainnet sends. |
| Android app | In testing. Test builds by GitHub Actions, tested on a Galaxy S24, including a Mainnet send. Not released or signed for release yet. |
| iOS, Safari (installed web app) | Intended. Not tested yet. |
| Desktop browsers | Work. Good for trying the app out. |
| Windows desktop app | Builds and runs. Not signed yet. |
| Linux and macOS desktop apps | The release workflow builds them, in runs started by hand so far, so there is no release yet. Not tested, not signed. |

The web app and the native apps (desktop and Android) share one interface.
The native apps run the wallet engine and the prover as native code rather
than WebAssembly, which is much faster: on a Galaxy S24, the Android app
proves a Mainnet send in 16 to 23 seconds, where the web app on the same
phone takes over a minute. They keep the wallet in the app's own storage
rather than in a browser's.

<p align="center">
  <img src="docs/screenshots/wide-home-dark.webp" width="720" alt="Home on a wide screen, in the dark theme">
</p>

## Before you use it

- **Install the web app.** On Android, open Chrome's menu and choose
  "Install app" or "Add to Home screen". A browser is much less likely to
  clear an installed app's storage, and Settings, Backup warns you when the
  browser has not promised to keep it. On an iPhone, open the site in
  Safari, tap Share, then Add to Home Screen, and make or restore the
  wallet in the app that adds: it keeps its own storage, apart from
  Safari's, and Safari deletes a site's storage when it is not opened for
  about a week.
- **Sending takes a minute or more in the web app.** The proof needs about
  1 GB of free memory and one to two minutes on a recent high-end phone,
  longer on others; devices with less than 4 GB of RAM may run out of memory.
  Keep the app open while it proves; where the browser allows, the screen
  stays on. A block that arrives meanwhile is usually no problem, and if the
  node refuses the send, the app proves it again and tells you, up to three
  attempts in all.
- **Choose how to restore.**
  - **Fast restore** takes seconds. The node's coin index finds your
    payments, so the node learns which payments are yours, and can
    recognise later ones, though not the amounts.
  - **Private restore** downloads and scans every block on your device,
    from the start of Mainnet or from a month you choose. From the start
    that is about 8 to 10 GB and hours of scanning, and the node learns
    nothing about your coins.
- **Your seed phrase is the only real backup.** Your password protects the
  wallet on this device. If you forget it, choose Forgot the password? when
  unlocking, and the seed phrase sets a new one. If you lose the seed
  phrase, you lose the funds.

## Security and privacy

- **Neptune's own code.** Keys, addresses, scanning and proving come from
  Neptune's own crates: WebAssembly in the web app, native code in the
  desktop and Android apps. Addresses and signatures match what
  neptune-core produces.
- **Encryption at rest.** The seed phrase is encrypted with AES-256-GCM,
  under a key derived from your password with Argon2id. A passkey can wrap
  the same key, and a key derived from the seed phrase wraps it too, so the
  phrase can set a new password.
- **What the node sees.** It never gets your seed phrase or password, and
  scanning happens on your device. It does see what the wallet asks: the
  blocks it scans, which pending payments are yours, the coins a send
  spends, and the sends. A fast restore or rescan, or a rebuild from the
  chain, also gives it identifiers made from your addresses, as above. The app shows
  the full list under Settings, About, Privacy statement.
- **What the chain shows.** Anyone can link the payments made to one
  address. The change of each send goes to a new key of its own, so your
  sends are not linked through it. Amounts stay hidden. Give each payer a
  new address.
- **What the node is trusted for.** It cannot spend your coins, and on
  Mainnet it cannot invent a confirmed payment without mining it. It can
  hide payments, show a pending payment that never confirms, or show an old
  chain.
  For amounts that matter, wait until History shows several blocks since a
  payment, and use a node you trust or run your own.
- **No tracking.** No analytics, telemetry or crash reports. Diagnostics and
  Report a problem send nothing.
- **Trusting the host.** A web wallet runs whatever code its host serves.
  - The app downloads a new build but never applies it while it is open.
    The build takes effect when you tap Update, or the next time the app
    starts.
  - The update strip names the waiting build and links the changes on
    GitHub.
  - Each deploy publishes a list of file hashes, so anyone can check what
    the site serves ([docs/HOSTING.md](docs/HOSTING.md)).
  - The desktop and Android apps carry their own files. The desktop apps
    only ask GitHub whether a newer release exists.

## Backup and recovery

- **Seed phrase.** Restores your funds in any wallet that supports
  Neptune's 18-word seed phrases, including this app on another device. Write
  down the Start month shown with it too: a private restore can then start
  there instead of the first block.
- **Backup file.** Export one from Settings, Backup, with your password. It
  restores the seed phrase, the network, the start block, your contacts,
  the names you gave your addresses, which addresses you have given out,
  who each send paid, with its amounts and fee, and your notes on sends and
  on payments received.
  - The seed phrase, the contacts, the address names, the addresses given
    out, the sends and the notes are encrypted.
  - The rest of the file is sealed, so the app refuses a file that has been
    changed, with a different message than for a wrong password.
  - Every version of the app reads backup files from earlier versions.
- **Password.** If you forget it, choose Forgot the password? when
  unlocking: the seed phrase sets a new one, and everything on this device
  stays. A wallet that an older version of the app last unlocked needs one
  more unlock with its password or passkey first; without either, restore
  the seed phrase in another browser or on another device. A backup file made
  earlier still opens only with the password it was made with.

## Getting help

- **Bugs:** [open an issue](https://github.com/orizonadvice-ui/Npt-wallet-test/issues).
  - Tap Copy details under Settings, About, Report a problem, and paste them
    into the issue, with what you did. They already name the network and the
    node.
  - **Never share your seed phrase or a backup file.**
- **Questions:** the [Neptune Cash Telegram](https://t.me/neptune_project)
  or the [forum](https://talk.neptune.cash/).
- **News and guides:** <https://useneptune.org>

## Development

### Repository layout

```
web/                    the app: Vite, React, Mantine; wasm packages under public/wasm
crates/vault-core       wallet engine (keys, scanning, transactions, storage format), Rust to wasm
crates/vault-prover     transaction prover, Rust to wasm with threads
crates/vault-qr         QR code reader (rxing), Rust to wasm for the web app, native for the apps
crates/vault-bridge     vault-core, the prover and the QR reader as native code, for the desktop and Android apps
crates/vault-fixtures   deterministic witnesses for the prover benchmark (web/prover-bench)
crates/vendor           neptune-consensus, neptune-primitives, triton-vm, twenty-first,
                        bfieldcodec_derive, with small patches (see crates/vendor/VENDOR.md)
shells/tauri            the desktop and Android apps (Tauri 2)
fixtures/, test-vectors/  test inputs
docs/                   design, privacy, hosting, releases, Android
```

### Prerequisites

- Node 22
- Rust nightly, as pinned in `rust-toolchain.toml` (it pulls in `rust-src`
  and the `wasm32-unknown-unknown` target)
- [`wasm-pack`](https://wasm-bindgen.github.io/wasm-pack/)

### Run the web app

```bash
cd web
npm ci
npm run wasm:core      # crates/vault-core   -> web/public/wasm/core
npm run wasm:prover    # crates/vault-prover -> web/public/wasm/prover
npm run wasm:qr        # crates/vault-qr     -> web/public/wasm/qr
npm run dev            # http://localhost:4400
```

The first wasm build is slow, because the standard library is rebuilt with
atomics for threads. Later builds are quick.

The dev server sends the cross-origin isolation headers that the wallet
engine and the prover need (without them the app does not start), and
proxies `/regtest-node` to a regtest node at `127.0.0.1:9797`.

### Tests

```bash
cd web && npm test                                   # web app (vitest)
cd web && npm run typecheck
cargo test -p vault-core                             # wallet engine, native
cargo test -p vault-bridge                           # the native bridge the desktop and Android apps use
cargo test -p vault-prover                           # the prover's quick checks
cargo test -p vault-qr                               # the QR reader, native
cargo test --release -p vault-prover -- --ignored    # full proof round trip, takes minutes
```

The web tests run the built wallet engine, so run `npm run wasm:core` first.

### Local regtest node

Use neptune-core 0.17 or later. Start the node with JSON-RPC, the coin index
(for fast restores) and proof upgrading; without upgrading, transactions
never leave the mempool on regtest:

```bash
neptune-core --network regtest --data-dir <dir> --listen-rpc 127.0.0.1:9797 --rpc-modules node,chain,wallet,archival,mempool,utxoindex --utxo-index --rpc-port 9799 --peer-port 9798 --peer-listen-addr 127.0.0.1 --max-num-peers 0 --disable-cookie-hint --tx-proving-capability=singleproof --tx-proof-upgrading
```

Then:

1. Fund the node's wallet:

   ```bash
   neptune-cli --data-dir <dir> --port 9799 mine-blocks-to-wallet 5
   ```

2. In the app, make a first wallet (it always goes on Mainnet), then turn on
   Developer networks in Settings, Advanced.
3. Choose Add a wallet in the header's wallet menu, pick Regtest in the
   Network line under its card, and create the wallet.
4. Send it coins from the node, and mine a block:

   ```bash
   neptune-cli --data-dir <dir> --port 9799 send --accept-lustrations <app address> 10 0.1 onyx on-chain on-chain
   ```

   ```bash
   neptune-cli --data-dir <dir> --port 9799 mine-blocks-to-wallet 1
   ```

Things to know about regtest:

- `--peer-listen-addr 127.0.0.1` keeps the node on this machine: without it,
  it asks your router to open a port.
- Mine only after the node logs `single proof: Done`.
- On regtest, coins must be published when they are spent (lustration).
  The node's send needs `--accept-lustrations`, and the app's review says
  "Part of this send will be public": press its button again, which now
  ends in "anyway".
- Restarting the node empties its mempool.
- Regtest nodes accept only mock proofs, so the app skips real proving on
  regtest.

### Networks and nodes

- New wallets go on Mainnet unless Developer networks is on in
  Settings, Advanced. Then Add a wallet also offers Testnet and Regtest,
  and the wallet menu in the header switches between all three. With it
  off, a test network stays in that menu only while a wallet is on it. Each
  wallet belongs to one network, and a backup file restores on the network
  it was saved on.
- You set the node in Settings, Advanced. The node must send CORS headers,
  because the app's page calls it directly, in the desktop and Android apps
  too; the default Mainnet node does.
- Every network is past the delta fork (Mainnet block 55,000), so every
  proof is in the post-fork format (claim version 8).

### Desktop app

```bash
cd web && npm ci
```

```bash
cd shells/tauri && npx --prefix ../../web tauri dev
```

```bash
cd shells/tauri && npx --prefix ../../web tauri build
```

- `tauri dev` runs the desktop app against the web dev server.
- `tauri build` makes the installers. On Windows, keep `CARGO_TARGET_DIR`
  short (for example `C:/nvnative`), or the linker can fail on long paths.
  It also replaces `web/dist` with the desktop page, so run `npm run build`
  in `web` again before you deploy the web app.
- Pushing a `desktop-v<version>` tag builds all platforms and attaches the
  installers, with `SHA256SUMS` and a build attestation, to a draft
  pre-release.
- Details, and the signing and updater keys still needed:
  [docs/DESKTOP-RELEASE.md](docs/DESKTOP-RELEASE.md).

### Versions and deployment

- The app has one version: the `version` field in `web/package.json`. It
  appears under About and on Diagnostics and Report a problem, with the
  commit and the build time. Each release is tagged `v<version>`; desktop
  releases are tagged `desktop-v<version>`.
- Each push to `main` that touches the app or the crates builds the wasm
  packages and runs the tests; the build is deployed to Azure Static Web
  Apps once the maintainer approves it ([docs/HOSTING.md](docs/HOSTING.md)).
- An open web app checks for a new build every hour, and whenever it comes
  back to the front. Each build ships a `version.json` (version, commit,
  build time), which the update strip reads to name the waiting build and
  link to what changed.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): the design and the data-format policy
- [docs/PRIVACY.md](docs/PRIVACY.md): what leaves the device, and who sees it
- [docs/HOSTING.md](docs/HOSTING.md): hosting, headers and verifying a deploy
- [docs/DESKTOP-RELEASE.md](docs/DESKTOP-RELEASE.md): building and releasing the desktop apps
- [docs/ANDROID.md](docs/ANDROID.md): the Android app, its plan and where it stands
- [docs/M0-BENCHMARK.md](docs/M0-BENCHMARK.md): the measured cost of proving in a browser (historical record)
- [docs/screenshots/capture.mjs](docs/screenshots/capture.mjs): how the screenshots above are taken, and the demo wallet they show

## Licence

Neptune Onyx is licensed under either of

- the Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE)), or
- the MIT licence ([LICENSE-MIT](LICENSE-MIT)),

at your option.

Unless you explicitly state otherwise, any contribution you submit for
inclusion in Neptune Onyx, as defined in the Apache-2.0 licence, is licensed
as above, without any additional terms or conditions.

Code from others keeps its own licence. The vendored crates in
`crates/vendor` keep theirs. The Inter and Geist Mono typefaces the
app ships, in `web/src/assets/fonts`, are under the SIL Open Font License
(`Inter-LICENSE.txt` and `GeistMono-LICENSE.txt` there).

Every build ships the list of third-party software it contains, with each
licence text: `third-party-licences.txt` next to the page, shown in the app
under Settings, About, Open-source licences. `web/thirdPartyLicences.ts`
writes it while building, from the lock files and the packages' own licence
files, so `npm run build` needs `cargo`.
