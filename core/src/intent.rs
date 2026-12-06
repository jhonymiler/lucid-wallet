//! Translates signature requests into human intent.

use crate::abi::{self, fmt_units, is_unlimited};
use crate::tr;
use alloy_primitives::{Address, Bytes, U256, hex};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Risk {
    Low,
    Medium,
    High,
}

#[derive(Serialize, Debug)]
pub struct Intent {
    pub kind: &'static str,
    pub title: String,
    pub summary: String,
    pub details: Vec<[String; 2]>,
    pub risk: Risk,
    pub warnings: Vec<String>,
    /// Free text to sign (messages), shown as a block rather than a detail row.
    pub text: Option<String>,
    /// Amount moved by a transfer ("100 USDT"), so the activity list can show it to the recipient too.
    pub amount: Option<String>,
}

impl Intent {
    fn new(kind: &'static str, risk: Risk, title: impl Into<String>, summary: impl Into<String>) -> Self {
        Self { kind, title: title.into(), summary: summary.into(), details: vec![], risk, warnings: vec![], text: None, amount: None }
    }
    fn detail(mut self, k: &str, v: impl Into<String>) -> Self {
        self.details.push([tr!(k), v.into()]);
        self
    }
    fn finish(mut self) -> Self {
        if self.risk == Risk::High {
            self.warnings.push(tr!("intent.trust"));
        }
        self
    }
}

#[derive(Deserialize, Debug)]
pub struct TokenInfo {
    pub symbol: String,
    pub decimals: u8,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TxContext {
    pub to: Option<Address>,
    #[serde(default)]
    pub value: U256,
    #[serde(default)]
    pub data: Bytes,
    pub native_symbol: String,
    #[serde(default = "eighteen")]
    pub native_decimals: u8,
    pub token: Option<TokenInfo>,
    pub to_is_contract: Option<bool>,
}

fn eighteen() -> u8 {
    18
}

pub fn describe_transaction(c: &TxContext) -> Intent {
    let native = |v: U256| format!("{} {}", fmt_units(v, c.native_decimals), c.native_symbol);
    let Some(to) = c.to else {
        return Intent::new("deploy", Risk::Medium, tr!("intent.deploy.title"), tr!("intent.deploy.summary"))
            .detail("detail.code", tr!("unit.bytes", n = c.data.len()));
    };
    let d = &c.data;
    let tok = |v: U256| match &c.token {
        Some(t) => format!("{} {}", fmt_units(v, t.decimals), t.symbol),
        None => tr!("intent.tokenUnits", amount = v, token = to),
    };
    let sym = c.token.as_ref().map(|t| t.symbol.clone()).unwrap_or_else(|| tr!("word.tokens"));

    let mut it = match abi::selector(d) {
        None => {
            let mut it = Intent::new("send_native", Risk::Low, tr!("intent.send.title", amount = native(c.value)), tr!("intent.send.summary", amount = native(c.value), to = to))
                .detail("detail.recipient", to.to_string());
            it.amount = Some(native(c.value));
            if c.to_is_contract == Some(true) {
                it.risk = Risk::Medium;
                it.warnings.push(tr!("intent.toContract"));
            }
            it
        }
        Some(abi::TRANSFER) if d.len() >= 68 => {
            let (rcpt, amt) = (abi::word_address(d, 0).unwrap(), abi::word_u256(d, 1).unwrap());
            Intent {
                amount: Some(tok(amt)),
                ..Intent::new("send_token", Risk::Low, tr!("intent.send.title", amount = tok(amt)), tr!("intent.send.summary", amount = tok(amt), to = rcpt))
                    .detail("detail.recipient", rcpt.to_string())
                    .detail("detail.tokenContract", to.to_string())
            }
        }
        Some(sel @ (abi::APPROVE | abi::INCREASE_ALLOWANCE)) if d.len() >= 68 => {
            let (spender, amt) = (abi::word_address(d, 0).unwrap(), abi::word_u256(d, 1).unwrap());
            let it = if sel == abi::APPROVE && amt.is_zero() {
                Intent::new("revoke", Risk::Low, tr!("intent.revoke.title", sym = sym), tr!("intent.revoke.summary", spender = spender, sym = sym))
            } else if is_unlimited(amt) {
                Intent::new("approve_unlimited", Risk::High, tr!("intent.approveUnlimited.title", sym = sym), tr!("intent.approveUnlimited.summary", sym = sym))
            } else {
                Intent::new("approve", Risk::Medium, tr!("intent.approve.title", amount = tok(amt)), tr!("intent.approve.summary", spender = spender, amount = tok(amt)))
            };
            it.detail("detail.spender", spender.to_string()).detail("detail.tokenContract", to.to_string())
        }
        Some(abi::TRANSFER_FROM) if d.len() >= 100 => {
            let (from, rcpt, amt) = (abi::word_address(d, 0).unwrap(), abi::word_address(d, 1).unwrap(), abi::word_u256(d, 2).unwrap());
            Intent::new("transfer_from", Risk::Medium, tr!("intent.transferFrom.title", amount = tok(amt)), tr!("intent.transferFrom.summary", amount = tok(amt), from = from, to = rcpt))
        }
        Some(abi::SET_APPROVAL_FOR_ALL) if d.len() >= 68 => {
            let (op, on) = (abi::word_address(d, 0).unwrap(), !abi::word_u256(d, 1).unwrap().is_zero());
            if on {
                Intent::new("approval_for_all", Risk::High, tr!("intent.approvalForAll.title"), tr!("intent.approvalForAll.summary", operator = op))
                    .detail("detail.collection", to.to_string())
            } else {
                Intent::new("revoke", Risk::Low, tr!("intent.revokeCollection.title"), tr!("intent.revokeCollection.summary", operator = op, collection = to))
            }
        }
        Some(abi::PERMIT2_APPROVE) if d.len() >= 132 => {
            let (token, spender) = (abi::word_address(d, 0).unwrap(), abi::word_address(d, 1).unwrap());
            Intent::new("permit2_approve", Risk::High, tr!("intent.permit2Approve.title"), tr!("intent.permit2Approve.summary", spender = spender, token = token))
        }
        Some(sel) => Intent::new("contract_call", Risk::Medium, tr!("intent.contractCall.title"),
            tr!("intent.contractCall.summary", selector = format!("0x{}", hex::encode(sel)), contract = to))
            .detail("detail.contract", to.to_string()),
    };
    if !c.value.is_zero() && it.kind != "send_native" {
        it.details.push([tr!("detail.valueSent"), native(c.value)]);
        it.warnings.push(tr!("intent.valueAlong", amount = native(c.value)));
    }
    it.finish()
}

fn s(v: &Value) -> String {
    match v {
        Value::String(x) => x.clone(),
        Value::Null => "?".into(),
        x => x.to_string(),
    }
}

fn u(v: &Value) -> U256 {
    s(v).parse().unwrap_or(U256::ZERO)
}

pub fn describe_typed_data(json: &str) -> Result<Intent, String> {
    let v: Value = serde_json::from_str(json).map_err(|e| format!("invalid EIP-712: {e}"))?;
    let (pt, dom, msg) = (s(&v["primaryType"]), &v["domain"], &v["message"]);
    let app = s(&dom["name"]);
    let it = match pt.as_str() {
        "Permit" => {
            let amt = u(&msg["value"]);
            let (risk, amount) = if is_unlimited(amt) { (Risk::High, tr!("word.unlimitedCaps")) } else { (Risk::Medium, amt.to_string()) };
            let mut it = Intent::new("permit", risk, tr!("intent.permit.title", app = app), tr!("intent.permit.summary", spender = s(&msg["spender"]), app = app))
                .detail("detail.amountBase", amount)
                .detail("detail.validUntil", s(&msg["deadline"]));
            it.warnings.push(tr!("intent.permit.warning"));
            it
        }
        "PermitSingle" | "PermitBatch" | "PermitTransferFrom" | "PermitBatchTransferFrom" | "PermitWitnessTransferFrom" => {
            Intent::new("permit2", Risk::High, tr!("intent.permit2.title"), tr!("intent.permit2.summary", spender = s(&msg["spender"])))
        }
        "OrderComponents" | "Order" | "BulkOrder" => Intent::new("market_order", Risk::High, tr!("intent.order.title", app = app), tr!("intent.order.summary")),
        _ => Intent::new("typed_data", Risk::Medium, tr!("intent.typed.title", app = app), tr!("intent.typed.summary", kind = pt)),
    };
    Ok(it
        .detail("detail.app", app)
        .detail("detail.verifyingContract", s(&dom["verifyingContract"]))
        .detail("detail.chain", s(&dom["chainId"]))
        .finish())
}

pub fn describe_message(bytes: &[u8], origin_host: &str) -> Intent {
    let it = match std::str::from_utf8(bytes) {
        Ok(text) if !text.chars().any(|c| c.is_control() && !c.is_whitespace()) => {
            if let Some(first) = text.lines().next().filter(|l| l.contains("wants you to sign in with your Ethereum account")) {
                let domain = first.split_whitespace().next().unwrap_or("");
                let mut it = Intent::new("siwe", Risk::Low, tr!("intent.siwe.title", domain = domain), tr!("intent.siwe.summary"));
                it.text = Some(text.into());
                if !origin_host.is_empty() && domain != origin_host {
                    it.risk = Risk::High;
                    it.warnings.push(tr!("intent.siwe.mismatch", domain = domain, origin = origin_host));
                }
                it
            } else {
                Intent { text: Some(text.into()), ..Intent::new("message", Risk::Low, tr!("intent.message.title"), tr!("intent.message.summary")) }
            }
        }
        _ if bytes.len() == 32 => {
            let mut it = Intent::new("blind_hash", Risk::High, tr!("intent.hash.title"), tr!("intent.hash.summary"))
                .detail("detail.data", hex::encode_prefixed(bytes));
            it.warnings.push(tr!("intent.hash.warning"));
            it
        }
        _ => Intent::new("binary", Risk::Medium, tr!("intent.binary.title"), tr!("intent.binary.summary")).detail("detail.data", hex::encode_prefixed(bytes)),
    };
    it.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::abi::encode_approve;
    use alloy_primitives::address;

    fn ctx(data: Bytes) -> TxContext {
        TxContext {
            to: Some(address!("A0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48")),
            value: U256::ZERO,
            data,
            native_symbol: "ETH".into(),
            native_decimals: 18,
            token: Some(TokenInfo { symbol: "USDC".into(), decimals: 6 }),
            to_is_contract: Some(true),
        }
    }

    #[test]
    fn approvals() {
        let sp = address!("7a250d5630B4cF539739dF2C5dAcb4c659F2488D");
        let it = describe_transaction(&ctx(encode_approve(sp, U256::MAX)));
        assert_eq!((it.kind, it.risk), ("approve_unlimited", Risk::High));
        assert!(it.summary.contains("No USDC is transferred now"));
        let it = describe_transaction(&ctx(encode_approve(sp, U256::from(5_000_000))));
        assert_eq!(it.title, "Allow spending up to 5 USDC");
        assert_eq!(describe_transaction(&ctx(encode_approve(sp, U256::ZERO))).kind, "revoke");
    }

    #[test]
    fn native_to_contract_warns() {
        let mut c = ctx(Bytes::new());
        c.value = U256::from(10).pow(U256::from(18));
        let it = describe_transaction(&c);
        assert_eq!(it.title, "Send 1 ETH");
        assert_eq!(it.amount.as_deref(), Some("1 ETH"));
        assert_eq!(it.warnings.len(), 1);
    }

    #[test]
    fn token_transfer_amount() {
        let mut d = abi::TRANSFER.to_vec();
        d.extend([0u8; 32]);
        d.extend(U256::from(100_000_000).to_be_bytes::<32>());
        assert_eq!(describe_transaction(&ctx(d.into())).amount.as_deref(), Some("100 USDC"));
    }

    #[test]
    fn siwe_phishing() {
        let m = b"evil.xyz wants you to sign in with your Ethereum account:\n0xabc";
        assert_eq!(describe_message(m, "evil.xyz").risk, Risk::Low);
        assert_eq!(describe_message(m, "app.uniswap.org").risk, Risk::High);
        assert_eq!(describe_message(&[7u8; 32], "x").kind, "blind_hash");
    }

    #[test]
    fn permit_unlimited() {
        let j = r#"{"primaryType":"Permit","domain":{"name":"USD Coin","chainId":1,"verifyingContract":"0xA0b8"},
          "message":{"spender":"0xdead","value":"115792089237316195423570985008687907853269984665640564039457584007913129639935","deadline":"1"}}"#;
        let it = describe_typed_data(j).unwrap();
        assert_eq!((it.kind, it.risk), ("permit", Risk::High));
    }
}
