<div align="center">

<img src="docs/images/logo.png" width="88" alt="Lucid logo">

# Lucid

**The self-custody wallet that explains what you sign, verifies what it shows<br>and tells you why something failed.**

[![Release](https://img.shields.io/github/v/release/jhonymiler/lucid-wallet?include_prereleases&color=FF793D&label=release)](https://github.com/jhonymiler/lucid-wallet/releases)
[![License](https://img.shields.io/badge/license-Apache%202.0-2F2A26)](LICENSE)
![Manifest V3](https://img.shields.io/badge/Manifest-V3-4285F4?logo=googlechrome&logoColor=white)
![Rust core](https://img.shields.io/badge/core-Rust%20%E2%86%92%20WASM-B7410E?logo=rust&logoColor=white)
![Networks](https://img.shields.io/badge/EVM%20networks-2%2C590-1F7A5A)
![Languages](https://img.shields.io/badge/languages-11-6B4FBB)

[Why Lucid](#what-sets-lucid-apart) · [Get paid](#get-paid-pix-style-reconciled-on-its-own) · [Features](#features) · [Install](#install) · [Build](#build-from-source) · [Architecture](docs/ARCHITECTURE.md) · [Roadmap](docs/ROADMAP.md) · [Security](SECURITY.md)

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.png">
  <img src="docs/images/hero-light.png" alt="Lucid screens: assets verified by 3 of 3 sources, account activity, and a phishing site blocked" width="100%">
</picture>

<sub>Watch-only view of a public address on Ethereum mainnet. Lucid needs no key to show you an account.</sub>

</div>

> [!WARNING]
> Lucid is **experimental and has not been audited**. Use it only with amounts you can afford to lose.

## Why Lucid

Most wallet losses do not come from broken cryptography. They come from a signature nobody understood, a site
that looked real, an address copied from history or a balance shown by a node that was wrong. Lucid is built
around those failures.

<table>
<tr>
<td width="33%" valign="top">

### 🔍 Explains
`approve(0x7a25…, 0xffff…)` becomes *"Unlimited USDC allowance: this contract can move your current and
future USDC."* Transactions are simulated before you sign, so you see what leaves and what arrives.

</td>
<td width="33%" valign="top">

### ✅ Verifies
Balances come from several independent RPC nodes and are marked verified only when they agree. Simulations
run on two nodes. A divergent source is named, not trusted.

</td>
<td width="33%" valign="top">

### 🛡️ Protects
Known phishing sites are blocked before they load, look-alike addresses are flagged and approval windows
open one at a time. All of it runs on your machine.

</td>
</tr>
</table>

## What sets Lucid apart

Most wallets ask you to trust them: their servers, their node, their simulation. Lucid is built so that you
do not have to.

| | The common approach | Lucid |
|---|---|---|
| **Your balance** | Read from one node, chosen by the wallet company | Read from several independent nodes, shown as verified only when they agree |
| **Simulation** | Runs on the vendor's servers, or not at all | Runs on two independent nodes; if they disagree, you are told |
| **Phishing check** | Often a lookup that sends the site you visit to a server | A bundled list checked on your machine, before the page even loads |
| **Token and network logos** | Loaded from a CDN, which learns what you hold | Bundled with the extension |
| **Hardware wallet signatures** | Used as the device returns them | Checked against the chosen account before anything is sent |
| **When something fails** | An error code | The cause in plain words, and what to do next |
| **Backend** | Company servers between you and the chain | None. No account, no analytics, no telemetry |

## Built against how people actually lose money

| The scam | How Lucid answers |
|---|---|
| 🎣 A fake site that copies a real dApp | Blocked before it loads, with a page that explains why |
| ✍️ A signature that quietly drains the wallet | Simulation shows what leaves, what arrives and which permissions you grant; unlimited approvals are flagged |
| 🧪 Address poisoning: a look-alike address planted in your history | A recipient that matches the start and end of an address you know, but not the middle, is flagged |
| 🔁 A flood of approval pop-ups until you click "yes" | One window at a time, at most 3 requests waiting per site, duplicates merged |
| 🔀 A site switching your network behind your back | Network changes need a connected site and your approval |
| 📝 A recovery phrase written down wrong | Three words are checked before the wallet is created |
| 🕳️ Old, forgotten unlimited approvals | Found across the full history, Permit2 included, with one-click revoke |
| 🚨 A leaked key being used to drain the account | An alert as soon as money leaves without Lucid sending it, telling you to move the rest |
| 📞 "Support" asking for your recovery phrase | The wallet tells you plainly: no real site or support team ever asks for it |

## Get paid Pix style, reconciled on its own

Charging in stablecoins is easy. Knowing **who paid what** is not: payments land in one address, exchanges take
their withdrawal fee from the amount, and someone ends up matching transfers to orders in a spreadsheet.
Lucid's payment requests do that matching for you.

```mermaid
flowchart LR
  R["Request<br/>50.00 USDC"] --> Q["QR / link<br/>50.000042 USDC<br/>+ reference"]
  Q --> W["Paid from a wallet<br/>reference in calldata"]
  Q --> X["Paid from an exchange<br/>fee taken: 48.990042"]
  W --> M{"Lucid matches"}
  X --> M
  M -->|"reference · exact amount · code"| P["Request paid<br/>payer, tx, fee recorded"]
  M -->|"ambiguous or rounded"| U["Unmatched<br/>linked in one click"]
```

| What a business needs | How Lucid answers |
|---|---|
| One address for every customer | Each request is told apart by its amount and its reference, so no address per order and no contract |
| Payments from wallets | The link carries a reference that the paying wallet writes into the transaction ([ERC-8021](https://github.com/ethereum/ERCs/pull/1209)); Lucid does it when it pays |
| Payments from exchanges that take a fee | The last digits of the amount are a code that flat fees leave intact; the request is found and **the fee is recorded** |
| No wrong guesses | A payment that two requests could explain, or a rounded amount, is never assigned on its own: you link it in one click |
| Know the moment it is paid | The request screen turns to *paid* by itself, and a notification arrives |
| No middleman | No server, no fee, no account: the money goes straight to your address |

The format, the fee study it is based on and its limits are in [docs/PAYMENTS.md](docs/PAYMENTS.md).

## Features

| Feature | What it does |
|---|---|
| **Transaction simulation** | Balance changes and permission grants before you sign, compared across two independent nodes |
| **Readable intent** | Calldata, EIP-712 typed data and messages translated into plain words, with a risk level |
| **Pre-send checklist** | Recipient checksum, network, balance, fee and pending queue checked before anything is signed |
| **Verified balances** | Up to 10 RPC nodes asked, 3 kept; a balance is verified only when the sources agree |
| **Phishing protection** | MetaMask's public list, enforced locally with `declarativeNetRequest` before the page loads |
| **Address poisoning warning** | A recipient that looks like one of your known addresses, but is not, is flagged |
| **Permissions center** | ERC-20, NFT and Permit2 approvals found across the full history, with one-click revoke |
| **Backup check** | You confirm three words of your recovery phrase before any money depends on it |
| **Keyring** | Several recovery phrases, private keys and watch-only accounts side by side |
| **Ledger** <sup>experimental</sup> | Signing over WebHID; every signature is checked against the account before it is used |
| **Payment requests** | Pix-style charges in stablecoins: QR code or link, paid into one address, reconciled by reference, exact amount or the code in the amount, exchange fees included |
| **Pay a request link** | Paste a payment link into Send: token, recipient and amount are filled in, and the request's reference goes with the payment |
| **Notifications** | Funds received, transactions confirmed or failed, and an alert when money leaves an account without Lucid sending it |
| **Speed up and cancel** | Replace a stuck transaction with correctly priced fees |
| **Tokens and history** | Every token an account receives appears on its own, marked unverified when Lucid does not know it, on any network; full history from Blockscout (optional) |
| **2,590 EVM networks** | From the public chain registry, plus testnets and local nodes (Ganache, Anvil, Hardhat) |
| **11 languages** | English, Português, Español, Français, Deutsch, Italiano, Türkçe, Русский, 日本語, 한국어, 简体中文 |
| **Side panel or popup** | Keep the wallet open next to the dApp, or use a classic popup. <kbd>Ctrl</kbd>+<kbd>K</kbd> opens a command palette |

## Privacy by design

> [!NOTE]
> Lucid has **no backend**. It talks directly to public blockchain nodes, and to nothing else unless you choose to.

- No account, no analytics, no telemetry.
- Phishing checks run against a bundled list: the sites you visit are never sent anywhere.
- Token and network logos are bundled: opening the wallet never tells a server what you hold.
- USD prices (DefiLlama) and full history (Blockscout) are optional and can be turned off in Settings.
- With dollar values on, Assets adds up what the account holds on the main networks, so public nodes of those networks see your address. Turn dollar values off to stop it.
- Notifications check your accounts on the selected network once a minute, through the same public nodes; they can be turned off too.
- Payment requests and their notes stay on your machine. Only the request id travels, in the payment itself.

## Install

> [!TIP]
> Store listings are on the way. Until then, install the release package in developer mode.

1. Download `lucid-wallet-v0.1.0.zip` from the [latest release](https://github.com/jhonymiler/lucid-wallet/releases/latest) and unzip it.
2. Load it in your browser:

<details>
<summary><b>Chrome, Brave, Edge, Opera, Vivaldi</b></summary>

<br>

Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and select the unzipped
folder. Click the toolbar icon, or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd>, to open the wallet.

</details>

<details>
<summary><b>Firefox 128+</b></summary>

<br>

Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on** and select `manifest.json` in
the unzipped folder. Firefox asks you to grant site access in the add-on settings so dApps can see the wallet.

</details>

## Build from source

Requirements: Rust (stable) with the `wasm32-unknown-unknown` target, `wasm-pack`, Node.js 22+ and ImageMagick.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-pack
./scripts/build.sh   # builds the core into extension/pkg and fetches networks, tokens and the phishing list
```

Then load the `extension/` folder as described in [Install](#install).

<details>
<summary><b>Tests</b></summary>

<br>

```sh
cd core && cargo test                          # unit tests of the Rust core
node tests/ganache-e2e.mjs                     # WASM core against a local node
node tests/browser-smoke.mjs                   # drives the extension in headless Brave/Chromium
SHOTS=/tmp/shots node tests/browser-smoke.mjs  # same, saving screenshots
```

The end-to-end and smoke tests need Ganache or Anvil on `127.0.0.1:8545` with funded, unlocked accounts.
The smoke test takes a browser binary as its first argument (default `brave-browser`).

</details>

<details>
<summary><b>Project layout</b></summary>

<br>

| Path | What |
|---|---|
| [`core/`](core) | Rust crate: vault, signing, intent, simulation, phishing, diagnostics. Compiles to WASM |
| [`extension/`](extension) | Manifest V3 extension in plain JavaScript modules, no bundler |
| [`scripts/`](scripts) | Build and data refresh scripts |
| [`tests/`](tests) | End-to-end and headless-browser tests |
| [`docs/`](docs) | [Architecture](docs/ARCHITECTURE.md), [roadmap](docs/ROADMAP.md), [post-quantum notes](docs/POST_QUANTUM.md) |

</details>

## Security model

- **Encrypted keyring.** Recovery phrases and keys are stored only encrypted, with Argon2id (64 MiB, 3 passes)
  and XChaCha20-Poly1305. While unlocked they live in session memory, sealed with a key kept apart. The wallet
  locks itself after 15 minutes by default, and when the browser reports that the screen was locked. A copied
  phrase or key is cleared from the clipboard after a minute.
- **One owner of keys.** Signing happens only in the background service worker. Web pages cannot reach the
  wallet API; dApps go through a provider that asks you in a separate window.
- **Closed pages.** No site can frame Lucid's pages, and their content security policy limits scripts and
  connections.
- **Refused by design.** `eth_sign` is disabled, and typed data for a different chain id is rejected.
- **Plays well with others.** Lucid announces itself with EIP-6963 and sets `window.ethereum` only if no other
  wallet owns it.

> [!IMPORTANT]
> Nobody from Lucid will ever ask for your recovery phrase. Anyone who has it can take everything in the wallet.

Found a vulnerability? Please report it privately, as described in [SECURITY.md](SECURITY.md).

## License

Lucid is released under the [Apache License 2.0](LICENSE).
