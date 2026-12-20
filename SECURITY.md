# Security policy

Lucid holds keys that control real money, so security reports get priority over everything else.

## Reporting a vulnerability

Please **do not open a public issue**. Report it privately through
[GitHub private vulnerability reporting](https://github.com/jhonymiler/lucid-wallet/security/advisories/new).

Include what you can: the affected version, steps to reproduce, and the impact you expect. You will get an
answer within 7 days. Once a fix ships, you are credited in the advisory unless you prefer otherwise.

## Scope

In scope: the Rust core (`core/`), the browser extension (`extension/`) and the build scripts (`scripts/`).
Examples: key or phrase disclosure, signing something the user did not approve, a way for a web page to reach
the wallet API, a bypass of the phishing or simulation checks.

Out of scope: third-party RPC nodes, Blockscout, and the public lists Lucid bundles (report those upstream).

## What Lucid cannot protect against

A program running as your user on your computer, or a browser started with `--remote-debugging-port`, can control the
extension while it is unlocked. Do not keep real funds in a browser profile with remote debugging enabled, and
install Lucid from a release, not from a folder you develop in.

## Status

Lucid has **not been audited**. Ledger support is experimental and has not been tested on a physical device.
