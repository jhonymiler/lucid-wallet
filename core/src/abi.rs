//! Minimal ABI: only what the wallet needs to read and write.

use alloy_primitives::{Address, Bytes, U256, utils};

pub const TRANSFER: [u8; 4] = [0xa9, 0x05, 0x9c, 0xbb];
pub const APPROVE: [u8; 4] = [0x09, 0x5e, 0xa7, 0xb3];
pub const TRANSFER_FROM: [u8; 4] = [0x23, 0xb8, 0x72, 0xdd];
pub const SET_APPROVAL_FOR_ALL: [u8; 4] = [0xa2, 0x2c, 0xb4, 0x65];
pub const INCREASE_ALLOWANCE: [u8; 4] = [0x39, 0x50, 0x93, 0x51];
pub const PERMIT2_APPROVE: [u8; 4] = [0x87, 0x51, 0x7c, 0x45];

pub fn selector(data: &[u8]) -> Option<[u8; 4]> {
    data.get(..4).map(|s| s.try_into().unwrap())
}

pub fn word(data: &[u8], i: usize) -> Option<&[u8]> {
    data.get(4 + i * 32..4 + (i + 1) * 32)
}

pub fn word_u256(data: &[u8], i: usize) -> Option<U256> {
    word(data, i).map(U256::from_be_slice)
}

pub fn word_address(data: &[u8], i: usize) -> Option<Address> {
    word(data, i).map(|w| Address::from_slice(&w[12..]))
}

fn call(sel: [u8; 4], words: &[[u8; 32]]) -> Bytes {
    let mut v = sel.to_vec();
    words.iter().for_each(|w| v.extend_from_slice(w));
    v.into()
}

fn addr_word(a: Address) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[12..].copy_from_slice(a.as_slice());
    w
}

pub fn encode_transfer(to: Address, amount: U256) -> Bytes {
    call(TRANSFER, &[addr_word(to), amount.to_be_bytes()])
}

pub fn encode_approve(spender: Address, amount: U256) -> Bytes {
    call(APPROVE, &[addr_word(spender), amount.to_be_bytes()])
}

pub fn encode_set_approval_for_all(operator: Address, approved: bool) -> Bytes {
    call(SET_APPROVAL_FOR_ALL, &[addr_word(operator), U256::from(approved as u8).to_be_bytes()])
}

/// Return of `symbol()`/`name()`: ABI string or bytes32 (old tokens, e.g. MKR).
pub fn decode_string(ret: &[u8]) -> Option<String> {
    if ret.len() >= 64 {
        let off: usize = U256::from_be_slice(&ret[..32]).try_into().ok()?;
        let len: usize = U256::from_be_slice(ret.get(off..off + 32)?).try_into().ok()?;
        if let Some(b) = ret.get(off + 32..off + 32 + len) {
            return String::from_utf8(b.to_vec()).ok();
        }
    }
    if ret.len() == 32 {
        let end = ret.iter().position(|&b| b == 0).unwrap_or(32);
        return String::from_utf8(ret[..end].to_vec()).ok().filter(|s| !s.is_empty());
    }
    None
}

/// Revert reason: `Error(string)` or `Panic(uint256)`.
pub fn decode_revert(data: &[u8]) -> Option<String> {
    match selector(data)? {
        [0x08, 0xc3, 0x79, 0xa0] => decode_string(&data[4..]),
        [0x4e, 0x48, 0x7b, 0x71] => {
            let code = word_u256(data, 0)?;
            let why = match code.to::<u64>() {
                0x01 => "assertion failed",
                0x11 => "arithmetic overflow",
                0x12 => "division by zero",
                0x32 => "array index out of bounds",
                _ => "internal contract error",
            };
            Some(format!("Panic 0x{code:x}: {why}"))
        }
        _ => None,
    }
}

/// Human amount: "1.5" from 1500000000000000000 with 18 decimals.
pub fn fmt_units(v: U256, decimals: u8) -> String {
    let s = utils::format_units(v, decimals).unwrap_or_else(|_| v.to_string());
    if s.contains('.') { s.trim_end_matches('0').trim_end_matches('.').to_string() } else { s }
}

pub fn parse_units(s: &str, decimals: u8) -> Result<U256, String> {
    let s = s.trim().replace(',', ".");
    utils::parse_units(&s, decimals)
        .map(|v| v.get_absolute())
        .map_err(|_| format!("Invalid amount: \"{s}\""))
}

/// Allowances at or above 2^159 are effectively unlimited.
pub fn is_unlimited(v: U256) -> bool {
    v >= U256::from(1) << 159
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloy_primitives::{address, hex};

    #[test]
    fn transfer_roundtrip() {
        let to = address!("70997970C51812dc3A010C7d01b50e0d17dc79C8");
        let d = encode_transfer(to, U256::from(5));
        assert_eq!(selector(&d), Some(TRANSFER));
        assert_eq!(word_address(&d, 0), Some(to));
        assert_eq!(word_u256(&d, 1), Some(U256::from(5)));
    }

    #[test]
    fn strings_and_reverts() {
        let abi = hex::decode("0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000455534443").unwrap();
        let mut padded = abi.clone();
        padded.extend([0u8; 28]);
        assert_eq!(decode_string(&padded).as_deref(), Some("USDC"));
        let mut b32 = b"MKR".to_vec();
        b32.resize(32, 0);
        assert_eq!(decode_string(&b32).as_deref(), Some("MKR"));
        let mut rev = vec![0x08, 0xc3, 0x79, 0xa0];
        rev.extend(&padded);
        assert_eq!(decode_revert(&rev).as_deref(), Some("USDC"));
    }

    #[test]
    fn units() {
        assert_eq!(fmt_units(U256::from(1_500_000_000_000_000_000u128), 18), "1.5");
        assert_eq!(fmt_units(U256::from(1_000_000u64), 6), "1");
        assert_eq!(parse_units("0,25", 6).unwrap(), U256::from(250_000));
        assert!(parse_units("abc", 18).is_err());
        assert!(is_unlimited(U256::MAX));
        assert!(!is_unlimited(U256::from(10).pow(U256::from(30))));
    }
}
