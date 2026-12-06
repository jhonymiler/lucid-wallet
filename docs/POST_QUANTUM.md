# Post-quantum notes

Research summary from 2026-12-05. Facts are cited; anything marked *inference* is our reading.

## Trigger: Anthropic's "Four papers on lattices"

[anthropics/formal-math/lattices](https://github.com/anthropics/formal-math/tree/main/lattices) is a
Lean 4 formalization of four papers on lattice problems. Results were discovered by an internal
Claude model and the formalization (132 main theorems) was AI-written. Paper 1 gives a
**quasi-polynomial quantum** algorithm for Module-LWE / Ring-LWE. The README states the results are
asymptotic and **not practical for the ML-KEM and ML-DSA parameter sets**.

The [CIRG statement](https://cirg.org/statements/1/) (21 cryptographers) adds: the attack cost is
"galactic"; the gain grows with ring degree, while ML-KEM/ML-DSA fix n=256 and scale by module rank;
there is no classical improvement. Recommendations: keep migrating to PQ, use the highest security
level available, prefer **hybrid** schemes with different mathematical bases, and build
**crypto agility**. RSA was not broken (the social-media panic was unfounded:
[BleepingComputer](https://bleepingcomputer.com/news/security/anthropic-cryptography-disclosure-draws-backlash-after-rsa-panic)).

## Second result: a flaw found in HAWK (lattice-based PQ signature)

Read in full: [Discovering cryptographic weaknesses with Claude](https://www.anthropic.com/research/discovering-cryptographic-weaknesses)
(paper: [hawk_key_recovery.pdf](https://anthropic.com/document/hawk_key_recovery.pdf), demo code:
[anthropics/cryptography-research-demo](https://github.com/anthropics/cryptography-research-demo)).

- **What broke.** HAWK, a NIST round-3 candidate in the *additional* post-quantum signatures call,
  rests on the Lattice Isomorphism Problem. Claude Mythos Preview found a previously unexploited
  symmetry (a nontrivial automorphism) in HAWK's lattice that speeds up key recovery: HAWK-256 went
  from an expected 2^64 to **2^38**, i.e. the **effective key size is halved**. Restoring security
  means doubling key sizes, which removes HAWK's main appeal (compact keys and signatures).
- **What did not break.** The post states the attack is still exponential, is **specific to HAWK**,
  and **does not affect other NIST post-quantum signature candidates or lattice-based cryptography in
  general**. HAWK is not deployed anywhere. ML-DSA, ML-KEM, Falcon and SLH-DSA are unaffected.
- **Same post, other results.** An attack on 7-round AES-128 (200–800× faster than prior work; full
  10-round AES is not affected), a practical attack on 13-round LEA, 6-round Serpent-128, and small
  (<10×) improvements on Salsa20, **Poseidon** and SHA-1. None affects full-round production use.
- **Why it matters to us.** HAWK was attractive precisely for small on-chain signatures; it is now
  off the table. More broadly, AI-assisted cryptanalysis is finding flaws in young schemes quickly:
  prefer **standardized, long-reviewed** schemes, **hybrid** constructions and **crypto agility**.
  Poseidon matters only if Lucid ever adopts zero-knowledge features; the gain found is small.

## Where the quantum risk actually is for this wallet

| Component | Risk | Why |
|---|---|---|
| On-chain ECDSA secp256k1 | **Real, long-term** | Shor recovers the private key from the public key, which is exposed after an account's first transaction ([pq.ethereum.org](https://pq.ethereum.org/)) |
| Local vault (Argon2id + XChaCha20-Poly1305, 256-bit key) | Negligible | Grover leaves ~128-bit effective security; the weak link is password entropy |
| BIP-39 / BIP-32 derivation | Low, with a caveat | PBKDF2/HMAC-SHA512 are quantum-resistant, but a leaked **xpub** plus Shor exposes all non-hardened children (*inference*) |

## Options

| Scheme | Public key / signature | Notes |
|---|---|---|
| ML-DSA-44/65 (FIPS 204) | 1312/2420 B; 1952/3309 B | NIST standard; target of [EIP-8355](https://eips.ethereum.org/EIPS/eip-8355) (Draft); structured lattice |
| FN-DSA / Falcon-512 | 896/666 B | Smallest lattice option; [EIP-8052](https://eips.ethereum.org/EIPS/eip-8052) precompile (Draft); floating-point signing is hard to make constant-time in WASM (*inference*) |
| SLH-DSA (FIPS 205) | 32 B / ~8–17 KB | Hash-based, most conservative; large and expensive to verify on-chain |
| XMSS / WOTS | small / few KB | **Stateful**: index reuse leaks the key. Unsafe for a browser wallet with backups |
| ML-KEM-768 (FIPS 203) | 1184/1088 B | Key exchange, not signatures; use hybrid with X25519 |

On-chain cost today: Solidity Falcon verifiers are experimental and unaudited, roughly 1.4M–7M gas
depending on the variant ([ZKNOX ETHFALCON](https://raw.githubusercontent.com/ZKNoxHQ/ETHFALCON/main/README.md);
numbers differ between README versions). The Ethereum Foundation plans execution-layer migration
through account abstraction, with no scheme chosen yet (L1 readiness ~2029).

Rust crates: RustCrypto `ml-dsa` states it has never been independently audited; `ml-kem` docs do
not mention an audit; WASM compatibility of the pure-Rust crates is likely but **not yet tested**.

## Decisions for Lucid

**Now (phase 1):**
1. No PQ on-chain accounts yet: too expensive, unaudited, precompiles still Draft.
2. The vault format carries an `alg` field (`argon2id+xchacha20poly1305`) so a future version can
   migrate it. Unknown values are rejected rather than guessed. **Done.**
3. Never export xpubs; keep password policy and Argon2id parameters strict.

**Phase 2:**
4. Desktop/phone channel: hybrid X25519 + ML-KEM-768, never ML-KEM alone.
5. Release signing with SLH-DSA (or hybrid Ed25519 + ML-DSA): signed offline, size doesn't matter.
6. UI hint: an address that has sent a transaction has an exposed public key; suggest a fresh
   address for long-term cold storage.

**Roadmap (2027–2029):**
7. PQ smart account via EIP-7702 / ERC-4337 once precompiles ship and verifiers are audited.
8. Track follow-ups to the Module-LWE result before relying only on structured lattices.
9. Only standardized schemes (FIPS 203/204/205, and FN-DSA once FIPS 206 is final). No round-3
   candidates such as HAWK, however compact: the HAWK result shows how fast young schemes can fall.
