//! Reads an `eth_simulateV1` call result (with `traceTransfers`) and says what it does to one account:
//! coins and tokens in and out, NFTs moved, and allowances granted. The node runs the transaction against
//! the current state; this only interprets the logs it returns.

use alloy_primitives::U256;
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;

use crate::abi::is_unlimited;

const TRANSFER: &str = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const APPROVAL: &str = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";
const APPROVAL_ALL: &str = "0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31";
/// Pseudo-address the node uses for native coin movements when `traceTransfers` is on.
pub const NATIVE: &str = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

#[derive(Serialize, Debug, PartialEq)]
pub struct Change {
    /// Token contract, or `NATIVE`.
    pub token: String,
    /// Signed amount in base units: "-1500000", "+3".
    pub delta: String,
    /// ERC-721 token id when an NFT moved.
    pub nft: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Grant {
    pub token: String,
    pub spender: String,
    /// Base units; None for a whole collection (setApprovalForAll).
    pub amount: Option<String>,
    pub unlimited: bool,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Simulation {
    /// False when the transaction would revert; `error` then says why if the node told.
    pub success: bool,
    pub error: Option<String>,
    pub changes: Vec<Change>,
    pub grants: Vec<Grant>,
}

fn topic_addr(t: &Value) -> String {
    let s = t.as_str().unwrap_or("");
    format!("0x{}", &s[s.len().saturating_sub(40)..]).to_lowercase()
}

fn word(s: &str) -> U256 {
    U256::from_str_radix(s.trim_start_matches("0x").get(..64).unwrap_or(s.trim_start_matches("0x")), 16).unwrap_or_default()
}

pub fn read(call: &Value, account: &str) -> Simulation {
    let me = account.to_lowercase();
    let success = call["status"].as_str().map(|s| s == "0x1").unwrap_or(false);
    let error = call["error"]["message"].as_str().map(str::to_string);
    let mut flows: BTreeMap<String, (U256, U256)> = BTreeMap::new(); // token -> (in, out)
    let mut changes = Vec::new();
    let mut grants = Vec::new();
    for log in call["logs"].as_array().into_iter().flatten() {
        let topics = log["topics"].as_array().cloned().unwrap_or_default();
        let token = log["address"].as_str().unwrap_or("").to_lowercase();
        let data = log["data"].as_str().unwrap_or("0x");
        match (topics.first().and_then(Value::as_str), topics.len()) {
            (Some(TRANSFER), 3) => {
                let (from, to, amount) = (topic_addr(&topics[1]), topic_addr(&topics[2]), word(data));
                if from == to {
                    continue;
                }
                let f = flows.entry(token).or_default();
                if to == me { f.0 += amount; }
                if from == me { f.1 += amount; }
            }
            (Some(TRANSFER), 4) => {
                let (from, to) = (topic_addr(&topics[1]), topic_addr(&topics[2]));
                let id = word(topics[3].as_str().unwrap_or("0x0")).to_string();
                if from != to && (from == me || to == me) {
                    changes.push(Change { token, delta: if to == me { "+1" } else { "-1" }.into(), nft: Some(id) });
                }
            }
            (Some(APPROVAL), 3) if topic_addr(&topics[1]) == me => {
                let amount = word(data);
                if !amount.is_zero() {
                    grants.push(Grant { token, spender: topic_addr(&topics[2]), amount: Some(amount.to_string()), unlimited: is_unlimited(amount) });
                }
            }
            (Some(APPROVAL_ALL), 3) if topic_addr(&topics[1]) == me && !word(data).is_zero() => {
                grants.push(Grant { token, spender: topic_addr(&topics[2]), amount: None, unlimited: true });
            }
            _ => {}
        }
    }
    let mut fungible: Vec<Change> = flows.into_iter().filter(|(_, (i, o))| i != o).map(|(token, (i, o))| Change {
        token,
        delta: if i > o { format!("+{}", i - o) } else { format!("-{}", o - i) },
        nft: None,
    }).collect();
    // Native first, then what leaves before what comes in.
    fungible.sort_by_key(|c| (c.token != NATIVE, !c.delta.starts_with('-')));
    fungible.extend(changes);
    Simulation { success, error, changes: fungible, grants }
}

/// Do two nodes' simulations tell the same story? Same outcome, same tokens moving the same way and the same
/// allowances; amounts may differ by up to 5% (the nodes can be a block apart, and prices move).
pub fn agree(a: &Simulation, b: &Simulation) -> bool {
    let close = |x: &str, y: &str| {
        let (sx, sy) = (&x[..1], &y[..1]);
        let (vx, vy) = (U256::from_str_radix(&x[1..], 10).unwrap_or_default(), U256::from_str_radix(&y[1..], 10).unwrap_or_default());
        let (hi, lo) = if vx > vy { (vx, vy) } else { (vy, vx) };
        sx == sy && (hi - lo) * U256::from(100) <= hi * U256::from(5)
    };
    a.success == b.success
        && a.changes.len() == b.changes.len()
        && a.changes.iter().zip(&b.changes).all(|(x, y)| x.token == y.token && x.nft == y.nft && close(&x.delta, &y.delta))
        && a.grants.len() == b.grants.len()
        && a.grants.iter().zip(&b.grants).all(|(x, y)| x.token == y.token && x.spender == y.spender && x.unlimited == y.unlimited)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ME: &str = "0x1111111111111111111111111111111111111111";
    const DEX: &str = "0x2222222222222222222222222222222222222222";
    fn t(a: &str) -> String { format!("0x000000000000000000000000{}", &a[2..]) }

    #[test]
    fn swap_shows_out_and_in() {
        let call = json!({ "status": "0x1", "logs": [
            { "address": NATIVE, "topics": [TRANSFER, t(ME), t(DEX)], "data": "0x0de0b6b3a7640000" },
            { "address": "0xToKeN", "topics": [TRANSFER, t(DEX), t(ME)], "data": format!("0x{:064x}", 2_500_000u64) },
        ]});
        let s = read(&call, ME);
        assert!(s.success);
        assert_eq!(s.changes, vec![
            Change { token: NATIVE.into(), delta: "-1000000000000000000".into(), nft: None },
            Change { token: "0xtoken".into(), delta: "+2500000".into(), nft: None },
        ]);
    }

    #[test]
    fn unlimited_approval_and_collection_access() {
        let call = json!({ "status": "0x1", "logs": [
            { "address": "0xaaaa", "topics": [APPROVAL, t(ME), t(DEX)], "data": format!("0x{}", "f".repeat(64)) },
            { "address": "0xbbbb", "topics": [APPROVAL_ALL, t(ME), t(DEX)], "data": format!("0x{:064x}", 1) },
        ]});
        let s = read(&call, ME);
        assert_eq!(s.grants.len(), 2);
        assert!(s.grants[0].unlimited && s.grants[0].amount.is_some());
        assert!(s.grants[1].unlimited && s.grants[1].amount.is_none());
        assert!(s.changes.is_empty());
    }

    #[test]
    fn agreement_tolerates_small_price_moves_only() {
        let sim = |out: u64| read(&json!({ "status": "0x1", "logs": [
            { "address": "0xtoken", "topics": [TRANSFER, t(DEX), t(ME)], "data": format!("0x{:064x}", out) },
        ]}), ME);
        assert!(agree(&sim(1000), &sim(1030)));
        assert!(!agree(&sim(1000), &sim(100_000)));
        assert!(!agree(&sim(1000), &read(&json!({ "status": "0x0", "logs": [] }), ME)));
    }

    #[test]
    fn revert_and_nft() {
        let call = json!({ "status": "0x0", "error": { "message": "execution reverted: too little received" }, "logs": [
            { "address": "0xnft", "topics": [TRANSFER, t(ME), t(DEX), format!("0x{:064x}", 42)], "data": "0x" },
        ]});
        let s = read(&call, ME);
        assert!(!s.success);
        assert_eq!(s.error.as_deref(), Some("execution reverted: too little received"));
        assert_eq!(s.changes[0].nft.as_deref(), Some("42"));
        assert_eq!(s.changes[0].delta, "-1");
    }
}
