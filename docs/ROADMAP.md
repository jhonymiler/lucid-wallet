# Roadmap

## v0.1 (this release)

- [x] Rust core: vault, signing, intent, diagnostics, simulation, phishing
- [x] Keyring: several recovery phrases, private keys and watch-only accounts side by side
- [x] Verified balances across independent RPC nodes
- [x] Transaction simulation compared across two nodes
- [x] Pre-send checklist, readable errors, speed up and cancel
- [x] Permissions center (ERC-20, NFT and Permit2 approvals) with revoke
- [x] Token auto-detection and full history (Blockscout, optional)
- [x] Local phishing protection and look-alike address warnings
- [x] Backup check when creating a wallet
- [x] Ledger over WebHID (experimental)
- [x] Notifications: funds received, confirmations, unexpected withdrawals
- [x] 2,590 EVM networks, 11 languages, side panel or popup

## Next

- [ ] Ledger tested on real devices, then out of experimental
- [ ] QR-based air-gapped signing (ERC-4527): Keystone, AirGap Vault, an offline phone
- [ ] Swap and bridge through keyless providers, with a transparent quote breakdown
- [ ] NFT gallery with send
- [ ] Chrome Web Store, Firefox Add-ons and Edge Add-ons releases
- [ ] Reproducible builds with published hashes and signed releases
- [ ] External security audit

## Later

- [ ] Desktop app (Tauri) holding keys outside the browser, through native messaging
- [ ] Approval on a second device, over a hybrid X25519 + ML-KEM-768 channel
- [ ] Post-quantum smart account once precompiles ship and verifiers are audited, see [POST_QUANTUM.md](POST_QUANTUM.md)
- [ ] Non-EVM chains as core modules
