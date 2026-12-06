//! Diagnostics: pre-send checklist, error translation and balance verification.

use crate::abi::{self, fmt_units};
use crate::tr;
use alloy_primitives::{Address, Bytes, U256, hex};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Ok,
    Warn,
    Fail,
}

#[derive(Serialize, Debug)]
pub struct Step {
    pub label: String,
    pub status: Status,
    pub detail: String,
}

fn step(label: impl Into<String>, status: Status, detail: impl Into<String>) -> Step {
    Step { label: label.into(), status, detail: detail.into() }
}

/// Facts gathered by the background (via RPC). The core only decides.
#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Facts {
    /// Recipient exactly as the user/site typed it (to validate the checksum).
    pub to: Option<String>,
    #[serde(default)]
    pub value: U256,
    #[serde(default)]
    pub data: Bytes,
    pub native_symbol: String,
    pub native_balance: U256,
    pub expected_chain_id: u64,
    pub rpc_chain_id: u64,
    pub gas: Option<U256>,
    /// maxFeePerGas (EIP-1559) or gasPrice.
    pub fee_per_gas: U256,
    pub estimate_error: Option<String>,
    pub nonce_latest: u64,
    pub nonce_pending: u64,
    /// For token sends: token balance and metadata.
    pub token_balance: Option<U256>,
    pub token_symbol: Option<String>,
    pub token_decimals: Option<u8>,
}

#[derive(Serialize, Debug)]
pub struct Preflight {
    pub ok: bool,
    pub steps: Vec<Step>,
    pub max_fee: String,
}

pub fn preflight(f: &Facts) -> Preflight {
    let mut steps = vec![];
    let sym = &f.native_symbol;
    let n = |v: U256| fmt_units(v, 18);

    // 1. recipient
    steps.push(match f.to.as_deref() {
        None => step(tr!("check.recipient"), Status::Ok, tr!("check.recipient.creation")),
        Some(raw) => match raw.parse::<Address>() {
            Err(_) => step(tr!("check.recipient"), Status::Fail, tr!("check.recipient.invalid", value = raw)),
            Ok(a) if a.is_zero() => step(tr!("check.recipient"), Status::Fail, tr!("check.recipient.zero")),
            Ok(_) => {
                let body = raw.trim_start_matches("0x");
                let mixed = body.chars().any(|c| c.is_ascii_lowercase()) && body.chars().any(|c| c.is_ascii_uppercase());
                if mixed && Address::parse_checksummed(raw, None).is_err() {
                    step(tr!("check.recipient"), Status::Fail, tr!("check.recipient.checksum"))
                } else {
                    step(tr!("check.recipient"), Status::Ok, tr!("check.recipient.ok"))
                }
            }
        },
    });

    // 2. network
    steps.push(if f.rpc_chain_id == f.expected_chain_id {
        step(tr!("check.network"), Status::Ok, tr!("check.network.ok", chain = f.expected_chain_id))
    } else {
        step(tr!("check.network"), Status::Fail, tr!("check.network.mismatch", got = f.rpc_chain_id, expected = f.expected_chain_id))
    });

    // 3. balance of the asset being sent
    let token_amount = (abi::selector(&f.data) == Some(abi::TRANSFER)).then(|| abi::word_u256(&f.data, 1)).flatten();
    match (token_amount, f.token_balance) {
        (Some(amt), Some(bal)) => {
            let (ts, td) = (f.token_symbol.clone().unwrap_or_else(|| tr!("word.token")), f.token_decimals.unwrap_or(18));
            let label = tr!("check.balance", sym = ts);
            steps.push(if bal >= amt {
                step(label, Status::Ok, tr!("check.balance.ok", have = fmt_units(bal, td), sym = ts))
            } else {
                step(label, Status::Fail, tr!("check.balance.short", have = fmt_units(bal, td), sym = ts, send = fmt_units(amt, td)))
            });
        }
        _ if !f.value.is_zero() => {
            let label = tr!("check.balance", sym = sym);
            steps.push(if f.native_balance >= f.value {
                step(label, Status::Ok, tr!("check.balance.ok", have = n(f.native_balance), sym = sym))
            } else {
                step(label, Status::Fail, tr!("check.balance.short", have = n(f.native_balance), sym = sym, send = n(f.value)))
            })
        }
        _ => {}
    }

    // 4. simulation + fee
    let mut max_fee = U256::ZERO;
    match (&f.estimate_error, f.gas) {
        (Some(e), _) => {
            let x = explain_error(e);
            steps.push(step(tr!("check.simulation"), Status::Fail, format!("{} {}", x.title, x.explanation)));
        }
        (None, Some(gas)) => {
            steps.push(step(tr!("check.simulation"), Status::Ok, tr!("check.simulation.ok")));
            max_fee = gas.saturating_mul(f.fee_per_gas);
            let need = max_fee.saturating_add(f.value);
            steps.push(if f.native_balance >= need {
                step(tr!("check.fee"), Status::Ok, tr!("check.fee.ok", fee = n(max_fee), sym = sym))
            } else if f.value > f.native_balance {
                // the balance step already failed; don't report the same problem twice
                step(tr!("check.fee"), Status::Warn, tr!("check.fee.fixAmount", fee = n(max_fee), sym = sym))
            } else if f.value.is_zero() {
                step(tr!("check.fee"), Status::Fail, tr!("check.fee.noNative", fee = n(max_fee), have = n(f.native_balance), sym = sym))
            } else {
                step(tr!("check.fee"), Status::Fail, tr!("check.fee.total", need = n(need), have = n(f.native_balance), short = n(need - f.native_balance), sym = sym))
            });
        }
        (None, None) => steps.push(step(tr!("check.simulation"), Status::Warn, tr!("check.simulation.noGas"))),
    }

    // 5. queue
    if f.nonce_pending > f.nonce_latest {
        let k = f.nonce_pending - f.nonce_latest;
        steps.push(step(tr!("check.queue"), Status::Warn, tr!("check.queue.pending", count = k)));
    }

    Preflight { ok: steps.iter().all(|s| s.status != Status::Fail), steps, max_fee: max_fee.to_string() }
}

#[derive(Serialize, Debug)]
pub struct Explained {
    /// Stable id of the recognized pattern; "unknown" when none matched.
    pub code: &'static str,
    pub title: String,
    pub explanation: String,
    pub action: String,
    pub raw: String,
}

pub fn explain_error(raw: &str) -> Explained {
    let m = raw.to_lowercase();
    let x = |code: &'static str, why: Option<String>| Explained {
        code,
        title: tr!(&format!("err.{code}.title")),
        explanation: why.unwrap_or_else(|| tr!(&format!("err.{code}.explanation"))),
        action: tr!(&format!("err.{code}.action")),
        raw: raw.into(),
    };
    // Revert reason, either hex-encoded revert data or plain text after "revert".
    let reason = raw
        .split(|c: char| !c.is_ascii_hexdigit() && c != 'x')
        .filter_map(|w| w.strip_prefix("0x"))
        .find_map(|h| hex::decode(h).ok().and_then(|b| abi::decode_revert(&b)))
        .or_else(|| raw.split_once("revert").map(|(_, r)| r.trim().trim_start_matches(':').trim().to_string()).filter(|r| !r.is_empty()));

    if m.contains("insufficient funds") {
        x("funds", None)
    } else if m.contains("nonce too low") || m.contains("already known") {
        x("nonce", None)
    } else if m.contains("replacement transaction underpriced") || m.contains("replacement fee too low") {
        x("replace", None)
    } else if m.contains("max fee per gas less than block base fee") || m.contains("fee cap less than block base fee") {
        x("baseFee", None)
    } else if m.contains("intrinsic gas too low") || m.contains("out of gas") {
        x("gas", None)
    } else if m.contains("transfer amount exceeds allowance") || m.contains("insufficient allowance") {
        x("allowance", None)
    } else if m.contains("transfer amount exceeds balance") || m.contains("exceeds balance") {
        x("tokenBalance", None)
    } else if m.contains("revert") || reason.is_some() {
        let why = reason.map(|r| tr!("err.revert.reason", reason = r)).unwrap_or_else(|| tr!("err.revert.noReason"));
        x("revert", Some(why))
    } else if m.contains("chain") && m.contains("id") {
        x("chain", None)
    } else if m.contains("failed to fetch") || m.contains("network") || m.contains("timeout") || m.contains("no rpc") {
        x("network", None)
    } else if m.contains("internal json-rpc error") {
        x("internal", None)
    } else {
        x("unknown", None)
    }
}

#[derive(Deserialize, Debug)]
pub struct Reading {
    pub source: String,
    pub block: Option<u64>,
    pub value: Option<U256>,
    pub error: Option<String>,
}

#[derive(Serialize, Debug)]
pub struct Verdict {
    /// consistent | single | partial | stale | divergent | unavailable
    pub status: &'static str,
    pub value: Option<String>,
    pub diagnosis: String,
}

pub fn verify_balance(readings: &[Reading], symbol: &str, decimals: u8) -> Verdict {
    let ok: Vec<_> = readings.iter().filter_map(|r| Some((r, r.value?, r.block.unwrap_or(0)))).collect();
    let failed = readings.len() - ok.len();
    let Some(&(_, _, top)) = ok.iter().max_by_key(|x| x.2) else {
        return Verdict { status: "unavailable", value: None,
            diagnosis: tr!("bal.unavailable") };
    };
    let newest: Vec<_> = ok.iter().filter(|x| x.2 == top).collect();
    let value = newest[0].1;
    let fmt = |v: U256| format!("{} {symbol}", fmt_units(v, decimals));
    if ok.iter().all(|x| x.1 == value) {
        let (status, diagnosis) = if ok.len() == 1 && failed == 0 {
            ("single", tr!("bal.single"))
        } else if failed > 0 {
            ("partial", tr!("bal.partial", ok = ok.len(), failed = failed))
        } else {
            ("consistent", tr!("bal.consistent", count = ok.len(), block = top))
        };
        return Verdict { status, value: Some(value.to_string()), diagnosis };
    }
    if newest.iter().all(|x| x.1 == value) {
        let stale: Vec<_> = ok.iter().filter(|x| x.1 != value).map(|x| tr!("bal.staleSource", source = x.0.source, behind = top - x.2, value = fmt(x.1))).collect();
        return Verdict { status: "stale", value: Some(value.to_string()),
            diagnosis: tr!("bal.stale", value = fmt(value), sources = stale.join(", ")) };
    }
    let all: Vec<_> = ok.iter().map(|x| format!("{}: {}", x.0.source, fmt(x.1))).collect();
    Verdict { status: "divergent", value: Some(value.to_string()),
        diagnosis: tr!("bal.divergent", sources = all.join("; ")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts() -> Facts {
        Facts {
            to: Some("0x70997970C51812dc3A010C7d01b50e0d17dc79C8".into()),
            value: U256::ZERO,
            data: crate::abi::encode_transfer(Address::ZERO, U256::from(1_000_000)),
            native_symbol: "ETH".into(),
            native_balance: U256::ZERO,
            expected_chain_id: 1,
            rpc_chain_id: 1,
            gas: Some(U256::from(50_000)),
            fee_per_gas: U256::from(4_200_000_000u64),
            estimate_error: None,
            nonce_latest: 3,
            nonce_pending: 3,
            token_balance: Some(U256::from(1_450_000_000u64)),
            token_symbol: Some("USDC".into()),
            token_decimals: Some(6),
        }
    }

    #[test]
    fn usdc_without_gas_is_explained() {
        let p = preflight(&facts());
        assert!(!p.ok);
        let fee = p.steps.iter().find(|s| s.label == "Network fee").unwrap();
        assert_eq!(fee.status, Status::Fail);
        assert!(fee.detail.contains("Tokens cannot pay the fee"));
        assert_eq!(p.steps.iter().find(|s| s.label == "USDC balance").unwrap().status, Status::Ok);
    }

    #[test]
    fn bad_checksum_wrong_chain_and_queue() {
        let mut f = facts();
        f.to = Some("0x70997970c51812dc3A010C7d01b50e0d17dc79C8".into());
        f.rpc_chain_id = 5;
        f.nonce_pending = 5;
        f.native_balance = U256::MAX;
        let p = preflight(&f);
        let st = |l: &str| p.steps.iter().find(|s| s.label == l).unwrap().status;
        assert_eq!((st("Recipient"), st("Network"), st("Queue")), (Status::Fail, Status::Fail, Status::Warn));
    }

    #[test]
    fn errors() {
        assert_eq!(explain_error("insufficient funds for gas * price + value").title, "Insufficient funds.");
        let e = explain_error("execution reverted: 0x08c379a0000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000044e4f504500000000000000000000000000000000000000000000000000000000");
        assert!(e.explanation.contains("\"NOPE\""), "{}", e.explanation);
        assert!(explain_error("VM Exception while processing transaction: revert Ownable: caller").explanation.contains("Ownable"));
    }

    #[test]
    fn balances() {
        let r = |s: &str, b, v: u64| Reading { source: s.into(), block: Some(b), value: Some(U256::from(v)), error: None };
        assert_eq!(verify_balance(&[r("a", 10, 5), r("b", 10, 5)], "ETH", 0).status, "consistent");
        assert_eq!(verify_balance(&[r("local", 10, 5)], "ETH", 0).status, "single");
        let v = verify_balance(&[r("a", 10, 5), r("idx", 7, 0)], "USDC", 0);
        assert_eq!((v.status, v.value.as_deref()), ("stale", Some("5")));
        assert_eq!(verify_balance(&[r("a", 10, 5), r("b", 10, 6)], "ETH", 0).status, "divergent");
        let none = Reading { source: "x".into(), block: None, value: None, error: Some("down".into()) };
        assert_eq!(verify_balance(&[none], "ETH", 18).status, "unavailable");
    }
}
