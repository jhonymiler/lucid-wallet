//! Fees for a replacement (speed up / cancel) of a pending transaction. Nodes only accept a
//! replacement for the same nonce when every fee field is at least 10% above the pending one;
//! it must also be no lower than what the network asks now.

use alloy_primitives::U256;
use serde_json::{Map, Value};

const FIELDS: [&str; 3] = ["maxFeePerGas", "maxPriorityFeePerGas", "gasPrice"];

fn num(v: Option<&Value>) -> Result<U256, String> {
    match v.and_then(Value::as_str) {
        None => Ok(U256::ZERO),
        Some(s) => U256::from_str_radix(s.trim_start_matches("0x"), 16).map_err(|_| format!("bad fee value: {s}")),
    }
}

/// `old`: the pending transaction's fee fields; `now`: fee fields the network suggests now.
/// Keeps the old transaction's fee type (EIP-1559 or legacy).
pub fn bump(old: &Map<String, Value>, now: &Map<String, Value>) -> Result<Map<String, Value>, String> {
    let mut out = Map::new();
    for f in FIELDS.iter().filter(|f| old.contains_key(**f)) {
        let o = num(old.get(*f))?;
        let min = o * U256::from(11) / U256::from(10) + U256::from(1);
        // A legacy network price can stand in for an EIP-1559 cap and vice versa.
        let n = num(now.get(*f))?.max(if *f == "maxPriorityFeePerGas" { U256::ZERO } else { num(now.get("gasPrice"))?.max(num(now.get("maxFeePerGas"))?) });
        out.insert(f.to_string(), Value::String(format!("{:#x}", min.max(n))));
    }
    if let (Some(fee), Some(prio)) = (out.get("maxFeePerGas"), out.get("maxPriorityFeePerGas")) {
        let (fee, prio) = (num(Some(fee))?, num(Some(prio))?);
        if prio > fee {
            out.insert("maxFeePerGas".into(), Value::String(format!("{prio:#x}")));
        }
    }
    if out.is_empty() {
        return Err("pending transaction has no fee fields".into());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn m(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    #[test]
    fn at_least_ten_percent_above_pending() {
        let old = m(json!({ "maxFeePerGas": "0x64", "maxPriorityFeePerGas": "0xa" })); // 100, 10
        let now = m(json!({ "maxFeePerGas": "0x50", "maxPriorityFeePerGas": "0x5" })); // network cheaper now
        let b = bump(&old, &now).unwrap();
        assert_eq!(b["maxFeePerGas"], "0x6f"); // 111
        assert_eq!(b["maxPriorityFeePerGas"], "0xc"); // 12
    }

    #[test]
    fn follows_the_network_when_it_rose() {
        let old = m(json!({ "gasPrice": "0x64" }));
        let now = m(json!({ "gasPrice": "0x3e8" }));
        assert_eq!(bump(&old, &now).unwrap(), m(json!({ "gasPrice": "0x3e8" })));
        // legacy pending tx on a network now quoting EIP-1559: the cap still counts
        let now = m(json!({ "maxFeePerGas": "0x3e8", "maxPriorityFeePerGas": "0x1" }));
        assert_eq!(bump(&old, &now).unwrap(), m(json!({ "gasPrice": "0x3e8" })));
    }

    #[test]
    fn priority_never_exceeds_cap() {
        let old = m(json!({ "maxFeePerGas": "0x64", "maxPriorityFeePerGas": "0x64" }));
        let now = m(json!({ "maxFeePerGas": "0x1", "maxPriorityFeePerGas": "0x1f4" }));
        let b = bump(&old, &now).unwrap();
        assert_eq!(b["maxPriorityFeePerGas"], "0x1f4");
        assert_eq!(b["maxFeePerGas"], "0x1f4");
        assert!(bump(&m(json!({})), &now).is_err());
    }
}
