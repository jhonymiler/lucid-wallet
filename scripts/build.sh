#!/usr/bin/env bash
# Builds the Rust core to WASM into extension/pkg and fetches the network, token and phishing lists if missing.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"

(cd core && wasm-pack build --target web --release --out-dir ../extension/pkg --no-typescript --no-pack)
[ -f extension/networks.json ] || node scripts/fetch-chains.mjs
[ -f extension/tokenlist.json ] || node scripts/fetch-tokens.mjs
[ -f extension/phishing.txt ] || node scripts/fetch-phishing.mjs
echo "Extension ready in ./extension"
