# Architecture

Lucid is a Manifest V3 browser extension with a Rust core compiled to WebAssembly.
One rule shapes the whole codebase: **I/O in JavaScript, decisions in Rust.**

```mermaid
flowchart LR
  subgraph Page["Web page (dApp)"]
    IP["inpage.js<br/>EIP-1193 provider<br/>announced via EIP-6963"]
  end
  CS["content.js<br/>isolated-world bridge"]
  subgraph EXT["Extension"]
    BG["background.js<br/>service worker<br/>RPC · storage · signing"]
    CORE[("core (Rust → WASM)<br/>pure logic")]
    UI["panel.html · confirm.html · blocked.html<br/>extension pages"]
  end
  NET[("Public RPC nodes<br/>Blockscout (optional)")]
  HW["Ledger<br/>(WebHID)"]

  IP <-->|postMessage| CS
  CS <-->|runtime port| BG
  UI <-->|runtime.sendMessage| BG
  BG -->|facts| CORE
  CORE -->|verdicts, signed bytes| BG
  BG <-->|JSON-RPC| NET
  UI <-->|APDUs| HW
```

## The core never touches the network

`core/` receives facts (balances, receipts, simulation traces, calldata) and returns verdicts. It has no
network and no storage access, so every decision is a plain function with a unit test.

| Module | Responsibility |
|---|---|
| `vault` | BIP-39 phrases (12/24 words, optional user entropy), private keys, Argon2id + XChaCha20-Poly1305 keyring with an `alg` field for crypto agility |
| `sign` | EIP-1559 and legacy transactions, `personal_sign`, EIP-712 (chain id enforced), assembly of hardware-wallet signatures with signer recovery |
| `intent` | Calldata, typed data and messages translated into human intent plus a risk level |
| `simulate` | `eth_simulateV1` traces turned into balance changes and permission grants; two sources compared |
| `diagnose` | Pre-send checklist, error translation, multi-source balance verdict |
| `phishing` | Domain blocklist, look-alike domains, look-alike addresses |
| `fees` | Fees for replacing a pending transaction (speed up, cancel) |
| `notify` | Whether a balance change is money received or an unexpected withdrawal |
| `payment` | Payment requests: amount codes and tiers, EIP-681 links, ERC-8021 references, reconciliation ([PAYMENTS.md](PAYMENTS.md)) |
| `abi`, `qr`, `i18n` | Minimal ABI codec, QR encoding, translations shared with the UI |
| `wasm` | The JS boundary: everything crosses as strings or JSON |

## The extension

| File | Role |
|---|---|
| `background.js` | The only owner of RPC, storage and signing. Pages call it through a `handlers` map; dApps through the provider port |
| `inpage.js` / `content.js` | EIP-1193 provider in the page and the bridge to the background. `window.ethereum` is set only if no other wallet owns it |
| `panel.*` | The wallet UI, as a side panel or a popup |
| `confirm.*` | Approval window for dApp requests: an area the site cannot draw over |
| `blocked.*` | Warning page for known phishing sites |
| `ledger.js` | WebHID transport and the Ethereum app APDUs (extension pages only) |
| `ui.js` | DOM helpers (`h()`, text only, no `innerHTML`), icons, translations |

## Trust decisions

- **Balances** are read from several independent RPC nodes. A balance is shown as verified only when the
  sources agree; a stale or divergent node is named.
- **Simulations** run on two independent nodes. If they disagree, the approval window says so.
- **Phishing** checks run locally against a bundled list, enforced by `declarativeNetRequest` rules before the
  page loads. Nothing about your browsing leaves the machine.
- **Token and network logos** are bundled. Opening the wallet never tells a server what you hold.
- **Hardware signatures** are checked by the core: a signature that does not recover to the chosen account is
  rejected before anything is sent.

## Generated data

| File | Source | Script |
|---|---|---|
| `extension/pkg/` | `core/` | `scripts/build.sh` |
| `extension/networks.json` | [ethereum-lists/chains](https://github.com/ethereum-lists/chains) | `scripts/fetch-chains.mjs` |
| `extension/tokenlist.json`, `extension/logos/` | Uniswap default token list, Trust Wallet assets | `scripts/fetch-tokens.mjs` |
| `extension/phishing.{txt,json}` | MetaMask [eth-phishing-detect](https://github.com/MetaMask/eth-phishing-detect) | `scripts/fetch-phishing.mjs` |
