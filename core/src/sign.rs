//! Signing: transactions (EIP-1559 / legacy), personal_sign and EIP-712.

use alloy_consensus::{SignableTransaction, TxEip1559, TxEnvelope, TxLegacy};
use alloy_dyn_abi::TypedData;
use alloy_eips::eip2718::Encodable2718;
use alloy_primitives::{Address, B256, Bytes, Signature, TxKind, U256, hex};
use alloy_signer::SignerSync;
use alloy_signer_local::PrivateKeySigner;
use serde::Deserialize;

/// Transaction ready to sign; numbers accept hex ("0x..") or decimal.
#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TxRequest {
    pub chain_id: U256,
    pub nonce: U256,
    pub to: Option<Address>,
    #[serde(default)]
    pub value: U256,
    #[serde(default)]
    pub data: Bytes,
    pub gas: U256,
    pub max_fee_per_gas: Option<U256>,
    pub max_priority_fee_per_gas: Option<U256>,
    pub gas_price: Option<U256>,
}

fn kind(to: Option<Address>) -> TxKind {
    to.map(TxKind::Call).unwrap_or(TxKind::Create)
}

/// The transaction as built from a request: EIP-1559 when it has maxFeePerGas, legacy (EIP-155) with gasPrice.
enum Built {
    Eip1559(TxEip1559),
    Legacy(TxLegacy),
}

fn build(r: &TxRequest) -> Result<Built, String> {
    let n = |v: U256, what: &str| -> Result<u64, String> {
        v.try_into().map_err(|_| format!("{what} out of range"))
    };
    let w = |v: U256| -> Result<u128, String> { v.try_into().map_err(|_| "fee out of range".to_string()) };
    let (chain_id, nonce, gas_limit) = (n(r.chain_id, "chainId")?, n(r.nonce, "nonce")?, n(r.gas, "gas")?);
    match (r.max_fee_per_gas, r.gas_price) {
        (Some(max_fee), _) => Ok(Built::Eip1559(TxEip1559 {
            chain_id,
            nonce,
            gas_limit,
            max_fee_per_gas: w(max_fee)?,
            max_priority_fee_per_gas: w(r.max_priority_fee_per_gas.unwrap_or(U256::ZERO))?,
            to: kind(r.to),
            value: r.value,
            input: r.data.clone(),
            access_list: Default::default(),
        })),
        (None, Some(gp)) => Ok(Built::Legacy(TxLegacy {
            chain_id: Some(chain_id),
            nonce,
            gas_price: w(gp)?,
            gas_limit,
            to: kind(r.to),
            value: r.value,
            input: r.data.clone(),
        })),
        (None, None) => Err("Transaction has no fee set (maxFeePerGas or gasPrice).".into()),
    }
}

fn encode_signed<T: SignableTransaction<Signature>>(tx: T, sig: Signature) -> String
where
    TxEnvelope: From<alloy_consensus::Signed<T>>,
{
    let env: TxEnvelope = tx.into_signed(sig).into();
    hex::encode_prefixed(env.encoded_2718())
}

pub fn sign_transaction(s: &PrivateKeySigner, r: &TxRequest) -> Result<String, String> {
    let sign = |h: B256| s.sign_hash_sync(&h).map_err(|e| e.to_string());
    Ok(match build(r)? {
        Built::Eip1559(tx) => { let sig = sign(tx.signature_hash())?; encode_signed(tx, sig) }
        Built::Legacy(tx) => { let sig = sign(tx.signature_hash())?; encode_signed(tx, sig) }
    })
}

// ---------- external signers (hardware wallets) ----------
// The device signs the exact bytes Lucid would hash; the core then rebuilds the signed transaction and checks
// that the signature recovers to the expected account, so a wrong device account or a tampered answer fails.

/// The unsigned payload a hardware wallet signs: 0x02 || rlp(...) for EIP-1559, rlp with chainId,0,0 for legacy.
pub fn signing_payload(r: &TxRequest) -> Result<String, String> {
    let mut out = Vec::new();
    match build(r)? {
        Built::Eip1559(tx) => tx.encode_for_signing(&mut out),
        Built::Legacy(tx) => tx.encode_for_signing(&mut out),
    }
    Ok(hex::encode_prefixed(out))
}

/// y-parity from a device's v byte: 27/28, 0/1, or EIP-155 (chainId*2+35+parity, truncated to a byte by Ledger).
fn parity(v: u64, chain_id: Option<u64>) -> bool {
    match (v, chain_id) {
        (0 | 1, _) => v == 1,
        (27 | 28, _) => v == 28,
        (_, Some(c)) => (v.wrapping_sub((c * 2 + 35) & 0xff) & 0xff) == 1,
        _ => v % 2 == 0,
    }
}

fn signature(v: u64, r: &str, s: &str, chain_id: Option<u64>) -> Result<Signature, String> {
    let word = |x: &str| U256::from_str_radix(x.trim_start_matches("0x"), 16).map_err(|e| e.to_string());
    Ok(Signature::new(word(r)?, word(s)?, parity(v, chain_id)))
}

/// Raw signed transaction from a device signature, only if it was signed by `from`.
pub fn assemble_transaction(r: &TxRequest, from: Address, v: u64, sr: &str, ss: &str) -> Result<String, String> {
    let chain: u64 = r.chain_id.try_into().map_err(|_| "chainId out of range")?;
    let (raw, signer) = match build(r)? {
        Built::Eip1559(tx) => {
            let sig = signature(v, sr, ss, None)?;
            let who = sig.recover_address_from_prehash(&tx.signature_hash()).map_err(|e| e.to_string())?;
            (encode_signed(tx, sig), who)
        }
        Built::Legacy(tx) => {
            let sig = signature(v, sr, ss, Some(chain))?;
            let who = sig.recover_address_from_prehash(&tx.signature_hash()).map_err(|e| e.to_string())?;
            (encode_signed(tx, sig), who)
        }
    };
    if signer != from {
        return Err(crate::tr!("sign.wrongSigner", got = signer, expected = from));
    }
    Ok(raw)
}

/// 65-byte message signature (r || s || v=27/28) from a device, only if it recovers to `from` for `prehash`.
pub fn assemble_signature(prehash: B256, from: Address, v: u64, sr: &str, ss: &str) -> Result<String, String> {
    let sig = signature(v, sr, ss, None)?;
    let who = sig.recover_address_from_prehash(&prehash).map_err(|e| e.to_string())?;
    if who != from {
        return Err(crate::tr!("sign.wrongSigner", got = who, expected = from));
    }
    Ok(hex::encode_prefixed(sig.as_bytes()))
}

/// EIP-712 domain separator and message hash, the two values a Ledger signs ("hashed" mode), after the chain check.
pub fn typed_data_hashes(json: &str, expected_chain: u64) -> Result<(B256, B256, B256), String> {
    let td: TypedData = serde_json::from_str(json).map_err(|e| format!("invalid EIP-712: {e}"))?;
    if let Some(c) = td.domain.chain_id {
        if c != U256::from(expected_chain) {
            return Err(crate::tr!("sign.chainMismatch", got = c, expected = expected_chain));
        }
    }
    let message = td.hash_struct().map_err(|e| format!("invalid EIP-712: {e}"))?;
    let full = td.eip712_signing_hash().map_err(|e| format!("invalid EIP-712: {e}"))?;
    Ok((td.domain.separator(), message, full))
}

pub fn personal_sign(s: &PrivateKeySigner, message: &[u8]) -> Result<String, String> {
    let sig = s.sign_message_sync(message).map_err(|e| e.to_string())?;
    Ok(hex::encode_prefixed(sig.as_bytes()))
}

pub fn sign_typed_data(s: &PrivateKeySigner, json: &str, expected_chain: u64) -> Result<String, String> {
    let td: TypedData = serde_json::from_str(json).map_err(|e| format!("invalid EIP-712: {e}"))?;
    if let Some(c) = td.domain.chain_id {
        if c != U256::from(expected_chain) {
            return Err(crate::tr!("sign.chainMismatch", got = c, expected = expected_chain));
        }
    }
    let hash = td.eip712_signing_hash().map_err(|e| format!("invalid EIP-712: {e}"))?;
    let sig = s.sign_hash_sync(&hash).map_err(|e| e.to_string())?;
    Ok(hex::encode_prefixed(sig.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloy_consensus::transaction::SignerRecoverable as _;
    use alloy_eips::eip2718::Decodable2718;

    fn signer() -> PrivateKeySigner {
        crate::vault::signer("test test test test test test test test test test test junk", 0).unwrap()
    }

    #[test]
    fn eip1559_roundtrip_recovers_signer() {
        let s = signer();
        let r: TxRequest = serde_json::from_str(
            r#"{"chainId":"0x539","nonce":"0x0","to":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
                "value":"0xde0b6b3a7640000","gas":"0x5208","maxFeePerGas":"0x77359400","maxPriorityFeePerGas":"0x3b9aca00"}"#,
        )
        .unwrap();
        let raw = sign_transaction(&s, &r).unwrap();
        let env = TxEnvelope::decode_2718(&mut hex::decode(raw).unwrap().as_slice()).unwrap();
        assert!(env.is_eip1559());
        assert_eq!(env.recover_signer().unwrap(), s.address());
    }

    #[test]
    fn legacy_and_missing_fee() {
        let s = signer();
        let mut r: TxRequest =
            serde_json::from_str(r#"{"chainId":1337,"nonce":1,"to":null,"gas":"100000","gasPrice":"1"}"#).unwrap();
        let raw = sign_transaction(&s, &r).unwrap();
        let env = TxEnvelope::decode_2718(&mut hex::decode(raw).unwrap().as_slice()).unwrap();
        assert!(env.is_legacy());
        r.gas_price = None;
        assert!(sign_transaction(&s, &r).is_err());
    }

    #[test]
    fn device_signature_assembles_only_for_the_right_account() {
        let s = signer();
        for fee in [r#""maxFeePerGas":"0x77359400","maxPriorityFeePerGas":"0x1""#, r#""gasPrice":"0x77359400""#] {
            let r: TxRequest = serde_json::from_str(&format!(
                r#"{{"chainId":"0x89","nonce":"0x5","to":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8","value":"0x1","gas":"0x5208",{fee}}}"#)).unwrap();
            // Play the device: sign the payload's hash, answer v the way Ledger does.
            let payload = hex::decode(signing_payload(&r).unwrap()).unwrap();
            let sig = s.sign_hash_sync(&alloy_primitives::keccak256(&payload)).unwrap();
            let v = if r.gas_price.is_some() { (137 * 2 + 35 + u64::from(sig.v())) & 0xff } else { u64::from(sig.v()) };
            let (rr, ss) = (format!("{:x}", sig.r()), format!("{:x}", sig.s()));
            assert_eq!(assemble_transaction(&r, s.address(), v, &rr, &ss).unwrap(), sign_transaction(&s, &r).unwrap());
            assert!(assemble_transaction(&r, Address::ZERO, v, &rr, &ss).is_err());
        }
    }

    #[test]
    fn personal_sign_recovers() {
        let s = signer();
        let sig = personal_sign(&s, b"hello").unwrap();
        let sig = alloy_primitives::Signature::try_from(hex::decode(sig).unwrap().as_slice()).unwrap();
        assert_eq!(sig.recover_address_from_msg(b"hello").unwrap(), s.address());
    }

    #[test]
    fn typed_data_rejects_wrong_chain() {
        let td = r#"{"types":{"EIP712Domain":[{"name":"name","type":"string"},{"name":"chainId","type":"uint256"}],
          "Mail":[{"name":"contents","type":"string"}]},"primaryType":"Mail",
          "domain":{"name":"X","chainId":1},"message":{"contents":"hi"}}"#;
        assert!(sign_typed_data(&signer(), td, 1).is_ok());
        assert!(sign_typed_data(&signer(), td, 1337).unwrap_err().contains("chain 1"));
    }
}
