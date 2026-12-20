//! JS bindings. Everything crosses the boundary as strings/JSON to keep the surface small.

use crate::{abi, diagnose, fees, i18n, intent, notify, payment, portfolio, qr, sign, vault};
use alloy_primitives::{Address, U256, hex};
use wasm_bindgen::prelude::*;

fn err(e: impl std::fmt::Display) -> JsError {
    JsError::new(&e.to_string())
}

fn json<T: serde::Serialize>(v: &T) -> Result<String, JsError> {
    serde_json::to_string(v).map_err(err)
}

fn parse<'a, T: serde::Deserialize<'a>>(s: &'a str) -> Result<T, JsError> {
    serde_json::from_str(s).map_err(err)
}

fn addr(s: &str) -> Result<Address, JsError> {
    s.parse().map_err(|_| err(format!("Invalid address: {s}")))
}

fn u256(s: &str) -> Result<U256, JsError> {
    s.parse().map_err(|_| err(format!("Invalid number: {s}")))
}

/// `user_entropy_hex`: bytes collected from keyboard/mouse (may be empty).
#[wasm_bindgen]
pub fn generate_mnemonic(user_entropy_hex: &str, words: usize) -> Result<String, JsError> {
    let extra = hex::decode(user_entropy_hex).map_err(err)?;
    vault::generate_mnemonic_mixed(&extra, words).map_err(err)
}

#[wasm_bindgen]
pub fn normalize_secret(secret: &str) -> Result<String, JsError> {
    vault::normalize_secret(secret).map_err(err)
}

#[wasm_bindgen]
pub fn vault_encrypt(plaintext: &str, password: &str) -> Result<String, JsError> {
    json(&vault::encrypt(plaintext, password, vault::DEFAULT_KDF).map_err(err)?)
}

#[wasm_bindgen]
pub fn vault_decrypt(vault_json: &str, password: &str) -> Result<String, JsError> {
    let v: vault::Vault = parse(vault_json)?;
    Ok(vault::decrypt(&v, password).map_err(err)?.to_string())
}

#[wasm_bindgen]
pub fn derive_address(mnemonic: &str, index: u32) -> Result<String, JsError> {
    Ok(vault::signer(mnemonic, index).map_err(err)?.address().to_checksum(None))
}

#[wasm_bindgen]
pub fn private_key(secret: &str, index: u32) -> Result<String, JsError> {
    vault::private_key(secret, index).map_err(err)
}

#[wasm_bindgen]
pub fn sign_transaction(mnemonic: &str, index: u32, tx_json: &str) -> Result<String, JsError> {
    let s = vault::signer(mnemonic, index).map_err(err)?;
    sign::sign_transaction(&s, &parse(tx_json)?).map_err(err)
}

#[wasm_bindgen]
pub fn personal_sign(mnemonic: &str, index: u32, message_hex: &str) -> Result<String, JsError> {
    let s = vault::signer(mnemonic, index).map_err(err)?;
    sign::personal_sign(&s, &hex::decode(message_hex).map_err(err)?).map_err(err)
}

#[wasm_bindgen]
pub fn sign_typed_data(mnemonic: &str, index: u32, typed_json: &str, chain_id: u64) -> Result<String, JsError> {
    let s = vault::signer(mnemonic, index).map_err(err)?;
    sign::sign_typed_data(&s, typed_json, chain_id).map_err(err)
}

#[wasm_bindgen]
pub fn describe_transaction(ctx_json: &str) -> Result<String, JsError> {
    json(&intent::describe_transaction(&parse(ctx_json)?))
}

#[wasm_bindgen]
pub fn describe_typed_data(typed_json: &str) -> Result<String, JsError> {
    json(&intent::describe_typed_data(typed_json).map_err(err)?)
}

#[wasm_bindgen]
pub fn describe_message(message_hex: &str, origin_host: &str) -> Result<String, JsError> {
    json(&intent::describe_message(&hex::decode(message_hex).map_err(err)?, origin_host))
}

#[wasm_bindgen]
pub fn preflight(facts_json: &str) -> Result<String, JsError> {
    json(&diagnose::preflight(&parse(facts_json)?))
}

#[wasm_bindgen]
pub fn explain_error(message: &str) -> Result<String, JsError> {
    json(&diagnose::explain_error(message))
}

#[wasm_bindgen]
pub fn verify_balance(readings_json: &str, symbol: &str, decimals: u8) -> Result<String, JsError> {
    let r: Vec<diagnose::Reading> = parse(readings_json)?;
    json(&diagnose::verify_balance(&r, symbol, decimals))
}

#[wasm_bindgen]
pub fn format_units(value: &str, decimals: u8) -> Result<String, JsError> {
    Ok(abi::fmt_units(u256(value)?, decimals))
}

/// Returns a 0x-hex quantity.
#[wasm_bindgen]
pub fn parse_units(value: &str, decimals: u8) -> Result<String, JsError> {
    Ok(format!("{:#x}", abi::parse_units(value, decimals).map_err(err)?))
}

#[wasm_bindgen]
pub fn is_unlimited(value: &str) -> Result<bool, JsError> {
    Ok(abi::is_unlimited(u256(value)?))
}

/// Multicall3 calldata reading `owner`'s balance of every token in the JSON list of addresses.
#[wasm_bindgen]
pub fn encode_balances(owner: &str, tokens_json: &str) -> Result<String, JsError> {
    Ok(format!("0x{}", hex::encode(abi::encode_balances(owner.parse().map_err(err)?, &parse::<Vec<_>>(tokens_json)?))))
}

/// JSON list of hex balances, null where a token gave none.
#[wasm_bindgen]
pub fn decode_balances(ret_hex: &str) -> Result<String, JsError> {
    json(&abi::decode_balances(&hex::decode(ret_hex).map_err(err)?).map_err(err)?)
}

#[wasm_bindgen]
pub fn encode_transfer(to: &str, amount: &str) -> Result<String, JsError> {
    Ok(abi::encode_transfer(addr(to)?, u256(amount)?).to_string())
}

#[wasm_bindgen]
pub fn encode_approve(spender: &str, amount: &str) -> Result<String, JsError> {
    Ok(abi::encode_approve(addr(spender)?, u256(amount)?).to_string())
}

#[wasm_bindgen]
pub fn encode_set_approval_for_all(operator: &str, approved: bool) -> Result<String, JsError> {
    Ok(abi::encode_set_approval_for_all(addr(operator)?, approved).to_string())
}

/// Decodes `symbol()`/`name()` return data; empty string if undecodable.
#[wasm_bindgen]
pub fn decode_string(ret_hex: &str) -> String {
    hex::decode(ret_hex).ok().and_then(|b| abi::decode_string(&b)).unwrap_or_default()
}

#[wasm_bindgen]
pub fn checksum_address(a: &str) -> Result<String, JsError> {
    Ok(addr(a)?.to_checksum(None))
}

/// Language for every message the core produces (e.g. "pt-BR"). Returns false for unknown codes.
#[wasm_bindgen]
pub fn set_locale(code: &str) -> bool {
    i18n::set_locale(code)
}

/// Translates a catalog key; `args_json` is an object of placeholder values, e.g. {"name":"x"}.
#[wasm_bindgen]
pub fn t(key: &str, args_json: &str) -> Result<String, JsError> {
    let args: serde_json::Map<String, serde_json::Value> = if args_json.is_empty() { Default::default() } else { parse(args_json)? };
    let args: Vec<(&str, String)> = args.iter().map(|(k, v)| (k.as_str(), v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))).collect();
    Ok(i18n::t(key, &args))
}

/// Available languages as JSON: [{"code":"en","name":"English"}, ...].
#[wasm_bindgen]
pub fn languages() -> String {
    let list: Vec<_> = i18n::LANGUAGES.iter().map(|(code, name, _)| serde_json::json!({ "code": code, "name": name })).collect();
    serde_json::Value::Array(list).to_string()
}

/// QR matrix as JSON: { size, bits } (bits: row-major '1' = dark).
#[wasm_bindgen]
pub fn qr(text: &str) -> Result<String, JsError> {
    let (size, bits) = qr::matrix(text).map_err(err)?;
    json(&serde_json::json!({ "size": size, "bits": bits }))
}

/// Fee fields for replacing a pending transaction (speed up / cancel).
#[wasm_bindgen]
pub fn bump_fees(old_json: &str, now_json: &str) -> Result<String, JsError> {
    json(&fees::bump(&parse(old_json)?, &parse(now_json)?).map_err(err)?)
}

/// What an `eth_simulateV1` call result does to `account` (see `simulate::read`), with `disagree` set when a
/// second node's result (`other_json`, or "") tells a different story.
#[wasm_bindgen]
pub fn read_simulation(call_json: &str, other_json: &str, account: &str) -> Result<String, JsError> {
    let call: serde_json::Value = serde_json::from_str(call_json).map_err(err)?;
    let sim = crate::simulate::read(&call, account);
    let disagree = if other_json.is_empty() { false } else {
        let other: serde_json::Value = serde_json::from_str(other_json).map_err(err)?;
        !crate::simulate::agree(&sim, &crate::simulate::read(&other, account))
    };
    let mut v = serde_json::to_value(&sim).map_err(err)?;
    v["disagree"] = disagree.into();
    v["sources"] = (if other_json.is_empty() { 1 } else { 2 }).into();
    json(&v)
}

thread_local! {
    static PHISHING: std::cell::RefCell<Option<crate::phishing::Lists>> = const { std::cell::RefCell::new(None) };
}

/// Loads the bundled phishing lists once (phishing.txt lines + phishing.json).
#[wasm_bindgen]
pub fn load_phishing(blocked_lines: &str, config_json: &str) -> Result<(), JsError> {
    let config: crate::phishing::Config = serde_json::from_str(config_json).map_err(err)?;
    PHISHING.with(|p| *p.borrow_mut() = Some(crate::phishing::Lists::new(blocked_lines, config)));
    Ok(())
}

/// Verdict for a host; "ok" while no list is loaded.
#[wasm_bindgen]
pub fn check_site(host: &str) -> Result<String, JsError> {
    PHISHING.with(|p| match p.borrow().as_ref() {
        Some(l) => json(&l.check(host)),
        None => json(&crate::phishing::Verdict { status: "ok", matched: None }),
    })
}

/// The known address (JSON array) that `address` imitates, or "" when none.
#[wasm_bindgen]
pub fn similar_address(address: &str, known_json: &str) -> Result<String, JsError> {
    let known: Vec<String> = serde_json::from_str(known_json).map_err(err)?;
    Ok(crate::phishing::similar_address(address, &known).unwrap_or_default())
}

// ---------- hardware wallets: the device signs, the core builds and checks ----------
#[wasm_bindgen]
pub fn tx_signing_payload(tx_json: &str) -> Result<String, JsError> {
    sign::signing_payload(&parse(tx_json)?).map_err(err)
}

#[wasm_bindgen]
pub fn assemble_transaction(tx_json: &str, from: &str, v: u32, r: &str, s: &str) -> Result<String, JsError> {
    sign::assemble_transaction(&parse(tx_json)?, addr(from)?, v.into(), r, s).map_err(err)
}

#[wasm_bindgen]
pub fn assemble_message_signature(message_hex: &str, from: &str, v: u32, r: &str, s: &str) -> Result<String, JsError> {
    let msg = hex::decode(message_hex).map_err(err)?;
    sign::assemble_signature(alloy_primitives::eip191_hash_message(&msg), addr(from)?, v.into(), r, s).map_err(err)
}

/// {"domain": separator, "message": struct hash} for a device's hashed EIP-712 mode.
#[wasm_bindgen]
pub fn typed_data_hashes(typed_json: &str, chain_id: u64) -> Result<String, JsError> {
    let (d, m, _) = sign::typed_data_hashes(typed_json, chain_id).map_err(err)?;
    Ok(serde_json::json!({ "domain": d.to_string(), "message": m.to_string() }).to_string())
}

#[wasm_bindgen]
pub fn assemble_typed_signature(typed_json: &str, chain_id: u64, from: &str, v: u32, r: &str, s: &str) -> Result<String, JsError> {
    let (_, _, full) = sign::typed_data_hashes(typed_json, chain_id).map_err(err)?;
    sign::assemble_signature(full, addr(from)?, v.into(), r, s).map_err(err)
}

/// The value history to keep: `points_json` and the result are `[[time_ms, value], ...]`, oldest first.
#[wasm_bindgen]
pub fn portfolio_compact(points_json: &str, now: f64) -> Result<String, JsError> {
    let points: Vec<(u64, f64)> = serde_json::from_str(points_json).map_err(err)?;
    json(&portfolio::compact(&points, now as u64))
}

/// `{"kind": "received" | "unexpected", "amount": wei}` for a native balance change worth an alert, or "".
#[wasm_bindgen]
pub fn balance_alert(before: &str, after: &str, sent_by_wallet: bool, can_sign: bool) -> Result<String, JsError> {
    match notify::balance_alert(u256(before)?, u256(after)?, sent_by_wallet, can_sign) {
        Some(a) => json(&a),
        None => Ok(String::new()),
    }
}

/// Amount for a new payment request of `price` (base units, at most two decimals): JSON `{amount, code, tier}`,
/// clear of the open requests in `open_json` (`[{amount, tier}]`, same token and address).
#[wasm_bindgen]
pub fn request_amount(price: &str, decimals: u8, open_json: &str, seed: u64) -> Result<String, JsError> {
    json(&payment::allocate(u256(price)?, decimals, &parse::<Vec<payment::Open>>(open_json)?, seed).map_err(err)?)
}

/// EIP-681 link (and QR content) for paying a request; `reference` rides along for wallets that append it.
#[wasm_bindgen]
pub fn payment_uri(chain_id: u64, token: &str, to: &str, amount: &str, reference: &str) -> Result<String, JsError> {
    Ok(payment::uri(chain_id, addr(token)?, addr(to)?, u256(amount)?, reference))
}

/// A pasted or scanned payment link (EIP-681 token transfer) as JSON `{chainId, token, to, amount, reference}`, or "".
#[wasm_bindgen]
pub fn read_payment_uri(uri: &str) -> Result<String, JsError> {
    payment::parse_uri(uri).map_or(Ok(String::new()), |l| json(&l))
}

/// The payment reference at the end of a transaction's calldata (ERC-8021 schema 2), or "".
#[wasm_bindgen]
pub fn payment_reference(data_hex: &str) -> String {
    hex::decode(data_hex).ok().and_then(|d| payment::reference_of(&d)).unwrap_or_default()
}

/// Calldata (0x hex) to append to a payment so the receiver finds `reference`; "0x" when it is not valid.
#[wasm_bindgen]
pub fn reference_suffix(reference: &str) -> String {
    hex::encode_prefixed(payment::reference_suffix(reference))
}

/// Which payments settle which requests, and which payments match none (see `payment::reconcile`).
#[wasm_bindgen]
pub fn reconcile_payments(requests_json: &str, payments_json: &str) -> Result<String, JsError> {
    json(&payment::reconcile(&parse::<Vec<payment::Request>>(requests_json)?, &parse::<Vec<payment::Payment>>(payments_json)?))
}
