# Lucid Wallet

Self-custody EVM wallet: Manifest V3 browser extension + Rust core compiled to WASM.
Public repo: github.com/jhonymiler/lucid-wallet (Apache-2.0). Public docs: `README.md`, `SECURITY.md`,
`docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, `docs/PAYMENTS.md`, `docs/POST_QUANTUM.md`. Working notes stay local and gitignored:
`docs/PLAN.md`, `docs/FEATURE_GAP.md`, `docs/UI_SPEC.md`, `docs/ERC_FORUM_POST.md`, the design file and `Infos.md`. Never commit them.

## Language
- All code, identifiers, comments, UI strings and docs are in **English** (public project).
- `Infos.md` is the original market research, in Portuguese; leave it as is (it still says "Lucida", the old name).

## Architecture rule
- **I/O in JS, decisions in Rust.** `core/` never touches network or storage; `extension/background.js`
  gathers facts (RPC) and calls the core. Keep new logic that decides/explains in `core/` with a unit test.
- `extension/background.js` is the only owner of RPC, storage and signing. Pages talk to it via
  `runtime.sendMessage` (`handlers` map); dApps via the `provider` port (`handleProvider`).
- UI builds DOM with `h()` from `extension/ui.js` (textContent only). Never use `innerHTML` with
  dApp-provided strings. Fill containers with `fill(el, ...)`, not `el.replaceChildren(...)`: the DOM method
  prints `null` and arrays as text.
- Visual design source: `docs/Lucid-Fire-preview.html` (44 screens). `extension/style.css` is its CSS minus
  the `.studio` review shell, plus overrides at the end; icons are the `ICONS` map in `extension/ui.js`.
  Panel views are the `VIEWS` map in `extension/panel.js` (`show(name, arg)` renders header + body + footer + tabs).
  Assets, activity and permissions render the last saved answer first (`cached` handler, storage `cache:<view>:<chain>:<addr>`),
  then the fresh one; check `body.isConnected` before rendering after an `await`.
- UI/core strings live in `extension/i18n/<code>.json` (flat keys, `{name}` placeholders; `en.json` is source
  and fallback). Rust embeds them (`core/src/i18n.rs`, `tr!`), pages use `t()` from `ui.js`. A new string goes in
  **every** catalog: `cargo test` fails on missing keys/placeholders. dApp-facing EIP-1193 errors stay English.
- Unlocked keyring: `setKeyring()`/`openKeyring()` only. Storage `session.keyring` is AES-GCM sealed, the key is in IndexedDB `seal`.
- CSP (manifest) has no inline styles: use `el.style.x =`, not a `style` attribute. `panel.html` narrows `connect-src` to the
  Blockscout hosts, so a page that must call a new host needs it there.
- Vault plaintext is the keyring `{ v: 2, wallets: [{ id, secret }] }` (secret = phrase or `0x` key); a v1 vault
  (bare secret) is upgraded on unlock. Accounts in storage: `{ index, wallet, path, address }`; sign via `signerOf()`.
- Activity: storage `activity` logs what this wallet sent or signed (all accounts and chains; signatures have
  `kind: 'sign'` and no hash); `inbox[chainId:address]` caches incoming transfers of listed tokens found via
  `eth_getLogs`. `activity()` merges both for the selected account and chain. On networks in `BLOCKSCOUT` (and setting
  `useIndexer` on) history comes from Blockscout instead of the log scan.
- Tokens of `tokenlist.json` with a balance are added on their own (`detectTokens` → `tokenBalances`, Multicall3 with a JSON-RPC batch as fallback); any other token that
  moved is found by `discoverTokens` (Transfer logs from any contract, storage `discovered`) or Blockscout (`indexed`) and marked
  `unverified`: never priced, notified, matched by symbol or offered for payment requests. `addToken` clears the mark; a removed
  token goes to `hiddenTokens` so discovery does not bring it back.
- Everything with a value is per network (`onNetwork()` titles); only `totalAll` crosses networks (dollars, cached 2 min). Pages pass `from`
  with the history they fetched: the background drops it if the network or account changed meanwhile. Change `tokens` with `edit()`.
- The open assets screen follows the chain (`followAssets` → handler `pulse`, 12 s) and redraws only on a change.
- Phishing: `phishing.txt`/`phishing.json` (MetaMask eth-phishing-detect) become declarativeNetRequest dynamic rules on
  install (redirect to `blocked.html#<url>`, 10,000 domains per rule); "continue anyway" adds a session allow rule.
  The core (`phishing.rs`) also checks each dApp origin and flags look-alike recipients (`similar_address`).
- Simulation: `simulateTx` asks `eth_simulateV1` (traceTransfers) on two RPCs; `core.read_simulation` turns the
  traces into balance changes/grants and flags disagreement. Ganache has no `eth_simulateV1`: the card says unavailable.
- dApp approval windows open one at a time (`ask()` queue, max 3 waiting per site); `wallet_switchEthereumChain`
  needs a connected site and the user's approval.
- Ledger (experimental, never tested on a device): WebHID lives in `extension/ledger.js` (pages only, not the
  service worker). The background returns `hwPayload`; the core assembles the signed tx/signature and rejects it
  unless it recovers to the account. Ledger accounts have `ledger: true` and no `wallet`.
- Alerts: alarm `watch` (1 min) runs `watch()`: native balances of the first 10 accounts on the selected chain
  (`watchBalances`, the core's `balance_alert` decides), listed-token Transfer logs, and `activityLog()` status changes.
  Setting `notify` (default on). Headless browsers keep no notifications: the smoke test stubs `notifications.create`.
  Every `notifyUser()` is also kept in storage `notifications` (newest 200): toolbar badge = unread count, the header bell opens
  the `notifications` view, which marks them read.
- Charts (`chart` view): storage `portfolio[chainId:addr]` = `[[ms, usd], ...]`, recorded at most hourly by `recordPortfolio()`
  (from `watch()`, selected account only) and thinned by `core.portfolio_compact`; read with handler `valueHistory`
  (handler `portfolio` is the accounts screen total). Token prices over time: `priceChart` (DefiLlama `/chart`).
- Payment requests (`docs/PAYMENTS.md`): storage `requests` (`{ id, chainId, token, decimals, to, amount, code, tier, status, payment }`),
  stablecoins only (`STABLE` regex). `watchRequests()` (in `watch()`) scans incoming transfers, reads each tx's ERC-8021
  reference once (`referenceOf`), and `core.reconcile_payments` decides: reference → exact amount → code (unique only).
  Unmatched payments go to `unmatchedPayments` for a manual link. Pasting an `ethereum:` link into Send uses `readPaymentLink`.
- The toolbar button opens a side panel or a popup (`setUiMode`, stored as `uiMode`); the popup is `panel.html?popup`.

## Release
- Bump `version` in `extension/manifest.json` and `core/Cargo.toml`, run `./scripts/build.sh` and the tests, zip
  `extension/` (with the generated files) as `lucid-wallet-vX.Y.Z.zip`, then `gh release create vX.Y.Z <zip>`.
- README hero images are `docs/images/hero-{light,dark}.png`.

## Commands
- Rust is in `~/.cargo/bin` (not on PATH by default): `export PATH=$HOME/.cargo/bin:$PATH`.
- Build WASM + networks: `./scripts/build.sh` (outputs `extension/pkg/`, generated, not committed).
- Regenerate toolbar icons (ImageMagick): `./scripts/make-icons.sh` → `extension/icon-*.png`.
- Refresh network registry: `node scripts/fetch-chains.mjs` → `extension/networks.json` (generated).
- Refresh token list and logos (Uniswap list + Trust Wallet network logos, needs ImageMagick): `node scripts/fetch-tokens.mjs`
  → `extension/tokenlist.json` + `extension/logos/` (generated). Logos are bundled: never fetched at run time (privacy).
- Refresh the phishing list: `node scripts/fetch-phishing.mjs` → `extension/phishing.{txt,json}` (generated).
- Reload the unpacked extension in a running browser started with `--remote-debugging-port` (default 9222):
  `node scripts/reload-extension.mjs` (the wallet locks after a reload).
- Unit tests: `cd core && cargo test`.
- E2E vs local node: `node tests/ganache-e2e.mjs` (Ganache v7 runs on `127.0.0.1:8545`, chain id 1337).
- Browser smoke test: `node tests/browser-smoke.mjs` (headless Brave; `SHOTS=<dir>` saves screenshots).
  Rebuild WASM before it if `core/` changed.

## Gotchas
- `call(type, data)` spreads `data` into the message: a `type` key in `data` silently calls another handler.
- Cloudflare in front of some Blockscout instances (Polygon, Base, Arbitrum) answers 403 to fetches from the
  service worker but not from extension pages: the panel fetches `historySource` URLs and passes the raw JSON.
- `brave-browser` is a wrapper script: kill the browser by process group (the smoke test does), or
  leftover headless browsers hold port 9333.
- Ganache accepts re-sent and stale-nonce raw transactions without error; don't write tests that
  expect it to reject them. Its mining is async: wait for receipts.
- Project path contains a space: use `fileURLToPath`, not `URL.pathname`, in Node scripts.
- Many public RPCs in the registry are dead (403) or rate-limited (429) at any given time; that is
  why `fetch-chains.mjs` keeps 12 per network and balance verification asks 10 and keeps 3.
- Chain ids 1337/31337 are overridden as local nodes in `scripts/fetch-chains.mjs` (chainlist maps
  them to unrelated legacy chains).
