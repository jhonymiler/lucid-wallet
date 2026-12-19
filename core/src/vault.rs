//! Vault: the keyring (BIP-39 phrases and raw private keys) encrypted with Argon2id + XChaCha20-Poly1305.

use alloy_primitives::hex;
use alloy_signer_local::{
    MnemonicBuilder, PrivateKeySigner,
    coins_bip39::{English, Entropy, Mnemonic, Wordlist},
};
use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305, XNonce,
    aead::Aead,
};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct Kdf {
    pub m: u32,
    pub t: u32,
    pub p: u32,
}

/// OWASP minimum recommended parameters for Argon2id.
pub const ALG: &str = "argon2id+xchacha20poly1305";

/// RFC 9106's second recommended option (64 MiB, 3 passes). Older vaults keep their own params until re-encrypted.
pub const DEFAULT_KDF: Kdf = Kdf { m: 64 * 1024, t: 3, p: 1 };

#[derive(Serialize, Deserialize, Debug)]
pub struct Vault {
    pub v: u8,
    /// Crypto agility: lets a future version migrate to another KDF/cipher.
    pub alg: String,
    pub kdf: Kdf,
    pub salt: String,
    pub nonce: String,
    pub ct: String,
}

fn random<const N: usize>() -> Result<[u8; N], String> {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).map_err(|e| format!("system random generator unavailable: {e}"))?;
    Ok(b)
}

fn derive_key(password: &str, salt: &[u8], k: Kdf) -> Result<Zeroizing<[u8; 32]>, String> {
    let params = Params::new(k.m, k.t, k.p, Some(32)).map_err(|e| e.to_string())?;
    let mut out = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(password.as_bytes(), salt, out.as_mut())
        .map_err(|e| e.to_string())?;
    Ok(out)
}

pub fn generate_mnemonic() -> Result<String, String> {
    generate_mnemonic_mixed(&[], 12)
}

/// Generates the phrase by mixing the OS CSPRNG with user entropy (keyboard/mouse).
/// User entropy can only ADD strength: even if it is predictable, the result is at least as
/// strong as the OS CSPRNG, because the hash always covers 32 fresh OS random bytes.
pub fn generate_mnemonic_mixed(user_entropy: &[u8], words: usize) -> Result<String, String> {
    let os = Zeroizing::new(random::<32>()?);
    let mut buf = Zeroizing::new(Vec::with_capacity(64 + user_entropy.len()));
    buf.extend_from_slice(b"lucid/mnemonic/v1");
    buf.extend_from_slice(os.as_ref());
    buf.extend_from_slice(user_entropy);
    let h = Zeroizing::new(alloy_primitives::keccak256(buf.as_slice()).0);
    let entropy = match words {
        12 => Entropy::from(<[u8; 16]>::try_from(&h[..16]).unwrap()),
        24 => Entropy::from(*h),
        _ => return Err(crate::tr!("vault.words")),
    };
    Ok(Mnemonic::<English>::new_from_entropy(entropy).to_phrase().to_string())
}

pub fn normalize_mnemonic(phrase: &str) -> Result<String, String> {
    let norm = phrase.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    // Name the first word outside the English list: the usual typo, or a phrase from another language's list.
    if let Some((i, w)) = norm.split_whitespace().enumerate().find(|(_, w)| English::get_index(w).is_err()) {
        return Err(crate::tr!("vault.unknownWord", n = i + 1, word = w));
    }
    Mnemonic::<English>::new_from_phrase(&norm)
        .map_err(|_| crate::tr!("vault.invalidPhrase"))?;
    Ok(norm)
}

/// A raw private key: 64 hex characters, `0x` optional. A phrase can never match this shape.
fn as_key(s: &str) -> Option<&str> {
    let h = s.strip_prefix("0x").unwrap_or(s);
    (h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit())).then_some(h)
}

fn key_signer(h: &str) -> Result<PrivateKeySigner, String> {
    let bytes = Zeroizing::new(hex::decode(h).map_err(|_| crate::tr!("vault.invalidKey"))?);
    PrivateKeySigner::from_slice(&bytes).map_err(|_| crate::tr!("vault.invalidKey"))
}

/// Accepts a recovery phrase or a private key; returns the canonical form stored in the vault
/// (normalized phrase, or `0x` + lowercase hex).
pub fn normalize_secret(input: &str) -> Result<String, String> {
    let s = input.trim().to_lowercase();
    match as_key(&s) {
        Some(h) => {
            key_signer(h)?; // rejects zero and keys above the curve order
            Ok(format!("0x{h}"))
        }
        // One hex-looking token of the wrong length is a mistyped key, not a phrase.
        None if s.starts_with("0x") || (!s.contains(char::is_whitespace) && s.len() > 8 && s.bytes().all(|b| b.is_ascii_hexdigit())) => {
            Err(crate::tr!("vault.invalidKey"))
        }
        None => normalize_mnemonic(input),
    }
}

/// Encrypts the vault plaintext: the keyring JSON the extension keeps (v1 vaults held one bare
/// secret). Secrets are validated with `normalize_secret` before they enter the keyring.
pub fn encrypt(plaintext: &str, password: &str, kdf: Kdf) -> Result<Vault, String> {
    if password.chars().count() < 8 {
        return Err(crate::tr!("vault.shortPassword"));
    }
    let salt = random::<16>()?;
    let nonce = random::<24>()?;
    let key = derive_key(password, &salt, kdf)?;
    let cipher = XChaCha20Poly1305::new_from_slice(key.as_ref()).map_err(|_| "bad key length".to_string())?;
    let ct = cipher
        .encrypt(&XNonce::from(nonce), plaintext.as_bytes())
        .map_err(|_| "encryption failed".to_string())?;
    Ok(Vault { v: 1, alg: ALG.into(), kdf, salt: hex::encode(salt), nonce: hex::encode(nonce), ct: hex::encode(ct) })
}

pub fn decrypt(vault: &Vault, password: &str) -> Result<Zeroizing<String>, String> {
    let bad = || crate::tr!("vault.corrupted");
    let salt = hex::decode(&vault.salt).map_err(|_| bad())?;
    let nonce = hex::decode(&vault.nonce).map_err(|_| bad())?;
    let ct = hex::decode(&vault.ct).map_err(|_| bad())?;
    if vault.alg != ALG || nonce.len() != 24 {
        return Err(bad());
    }
    let key = derive_key(password, &salt, vault.kdf)?;
    let pt = XChaCha20Poly1305::new_from_slice(key.as_ref()).map_err(|_| "bad key length".to_string())?
        .decrypt(&XNonce::try_from(nonce.as_slice()).map_err(|_| bad())?, ct.as_slice())
        .map_err(|_| crate::tr!("vault.wrongPassword"))?;
    let pt = Zeroizing::new(pt);
    Ok(Zeroizing::new(String::from_utf8(pt.to_vec()).map_err(|_| bad())?))
}

/// Account `index` on the standard path m/44'/60'/0'/0/{index} (same as MetaMask).
/// An imported private key is a single account: only index 0 exists.
pub fn signer(mnemonic: &str, index: u32) -> Result<PrivateKeySigner, String> {
    if let Some(h) = as_key(mnemonic) {
        return if index == 0 { key_signer(h) } else { Err(crate::tr!("vault.singleKey")) };
    }
    MnemonicBuilder::<English>::default()
        .phrase(mnemonic)
        .index(index)
        .and_then(|b| b.build())
        .map_err(|e| format!("account derivation failed: {e}"))
}

/// The private key behind account `index`, as `0x` + hex, for the user to export.
pub fn private_key(secret: &str, index: u32) -> Result<String, String> {
    Ok(format!("0x{}", hex::encode(signer(secret, index)?.to_bytes())))
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEST_KDF: Kdf = Kdf { m: 256, t: 1, p: 1 };
    // Known vector (Hardhat/Anvil test phrase).
    const PHRASE: &str = "test test test test test test test test test test test junk";

    #[test]
    fn derives_known_address() {
        let a = signer(PHRASE, 0).unwrap().address();
        assert_eq!(a.to_string(), "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266");
    }

    #[test]
    fn roundtrip_and_wrong_password() {
        let v = encrypt(PHRASE, "strong-pass-1", TEST_KDF).unwrap();
        assert_eq!(decrypt(&v, "strong-pass-1").unwrap().as_str(), PHRASE);
        assert_eq!(decrypt(&v, "wrong-pass").unwrap_err(), "Wrong password.");
    }

    #[test]
    fn exports_the_key_of_each_account() {
        // Hardhat/Anvil accounts 0 and 1 of PHRASE.
        assert_eq!(private_key(PHRASE, 0).unwrap(), "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
        let second = private_key(PHRASE, 1).unwrap();
        assert_eq!(second, "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
        assert_eq!(private_key(&second, 0).unwrap(), second);
    }

    #[test]
    fn private_key_is_one_account() {
        // Hardhat/Anvil account 0 of PHRASE.
        let key = "AC0974BEC39A17E36BA4A6B4D238FF944BACB478CBED5EFCAE784D7BF4F2FF80";
        let norm = normalize_secret(&format!("  0x{key} ")).unwrap();
        assert_eq!(norm, format!("0x{}", key.to_lowercase()));
        assert_eq!(normalize_secret(key).unwrap(), norm);
        assert_eq!(signer(&norm, 0).unwrap().address(), signer(PHRASE, 0).unwrap().address());
        assert!(signer(&norm, 1).is_err());
        assert!(normalize_secret(&"0".repeat(64)).is_err());
        assert!(normalize_secret(&"f".repeat(64)).is_err()); // above the curve order
        assert_eq!(normalize_secret(&key[..63]).unwrap_err(), crate::tr!("vault.invalidKey"));
        assert!(normalize_secret(PHRASE).is_ok());
        let v = encrypt(&norm, "strong-pass-1", TEST_KDF).unwrap();
        assert_eq!(decrypt(&v, "strong-pass-1").unwrap().as_str(), norm);
    }

    #[test]
    fn generated_is_valid_and_normalizes() {
        let m = generate_mnemonic().unwrap();
        assert_eq!(m.split(' ').count(), 12);
        assert_eq!(normalize_mnemonic(&format!("  {}  ", m.to_uppercase())).unwrap(), m);
        assert!(normalize_mnemonic("test test test").is_err());
        let mut w: Vec<&str> = m.split(' ').collect();
        w[2] = "zzzz";
        let typo = w.join(" ");
        assert!(normalize_mnemonic(&typo).unwrap_err().contains("zzzz"));
        assert!(encrypt(PHRASE, "short", TEST_KDF).is_err());
    }

    #[test]
    fn mixed_entropy_never_repeats_even_with_constant_user_input() {
        let a = generate_mnemonic_mixed(b"same input", 24).unwrap();
        let b = generate_mnemonic_mixed(b"same input", 24).unwrap();
        assert_ne!(a, b, "OS entropy must dominate");
        assert_eq!(a.split(' ').count(), 24);
        assert!(normalize_mnemonic(&a).is_ok());
        assert!(generate_mnemonic_mixed(b"", 13).is_err());
    }
}
