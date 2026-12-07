//! Payment requests, Pix style: every request is paid into the same address and told apart by three
//! things, tried in this order (see `docs/PAYMENTS.md`):
//!
//! 1. **A reference** in the transaction's calldata: an ERC-8021 data suffix (schema 2, CBOR) whose
//!    metadata map carries `ref`. Wallets that read it from the payment link append it; tokens ignore
//!    trailing calldata. Exact and immune to fees, but exchanges never send it.
//! 2. **The exact amount** requested: unique among the open requests of a token and address.
//! 3. **A code in the amount**, for exchange withdrawals that take a fee from it. The price has at most
//!    two decimals, so the four digits after the cents are the code (`50.00|0042`). Real withdrawal fees
//!    are flat with at most four decimals, so they leave the last digits of the code alone: a request's
//!    *tier* is how many trailing digits it keeps unique, and so which fees it survives.
//!
//! | tier | unique trailing digits | survives fees with |
//! |------|------------------------|--------------------|
//! | 2    | 2 (99 per price band)  | up to 4 decimals   |
//! | 3    | 3                      | up to 3 decimals   |
//! | 4    | 4                      | whole cents        |
//!
//! A payment is matched by its code only when exactly one open request explains it with a fee of at most
//! `CAP` tokens at that tier's resolution; anything else is left unmatched for a person to link.

use alloy_primitives::{Address, U256};
use serde::{Deserialize, Serialize};

/// Largest fee (in whole tokens) a payment may lose and still be found by its code. Requests are in
/// stablecoins; the dearest withdrawal fee seen was $10 (Nov 2026).
const CAP: u64 = 10;
const TIERS: [u8; 3] = [2, 3, 4];

fn pow10(n: u8) -> U256 {
    U256::from(10).pow(U256::from(n))
}

/// 0.000001 token, the place of the code's last digit.
fn unit(decimals: u8) -> U256 {
    pow10(decimals - 6)
}

fn cap(decimals: u8) -> U256 {
    U256::from(CAP) * pow10(decimals)
}

/// The four digits after the cents.
pub fn code_of(amount: U256, decimals: u8) -> u16 {
    ((amount / unit(decimals)) % U256::from(10_000)).to::<u16>()
}

/// An open request of the same token and address, as the allocator needs it.
#[derive(Debug, Deserialize)]
pub struct Open {
    pub amount: U256,
    pub tier: u8,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Code {
    pub amount: U256,
    pub code: u16,
    pub tier: u8,
}

/// The amount for a new request of `price` (at most two decimals): the best tier whose code no open
/// request within reach of a fee shares. When every tier is taken in that price band, a code that only
/// keeps the exact amount unique (tier 4); a fee-deducted payment may then fit two requests and is left
/// for a person. `seed` picks where to start looking (randomness comes from the caller).
pub fn allocate(price: U256, decimals: u8, open: &[Open], seed: u64) -> Result<Code, String> {
    if price.is_zero() {
        return Err(crate::tr!("request.zero"));
    }
    if decimals < 6 {
        return Err(crate::tr!("request.decimals"));
    }
    if !(price % pow10(decimals - 2)).is_zero() {
        return Err(crate::tr!("request.cents"));
    }
    let reach = cap(decimals) + U256::from(10_000) * unit(decimals);
    let near: Vec<(u16, u8)> = open
        .iter()
        .filter(|o| o.amount.abs_diff(price) <= reach)
        .map(|o| (code_of(o.amount, decimals), o.tier))
        .collect();
    let free = |code: u16, tier: u8| {
        near.iter().all(|&(c, t)| {
            let m = 10u16.pow(tier.min(t) as u32);
            code % m != c % m
        })
    };
    let pick = |m: u16, ok: &dyn Fn(u16) -> bool| (0..m as u64 - 1).map(|i| ((seed + i) % (m as u64 - 1)) as u16 + 1).find(|&c| ok(c));
    let found = TIERS
        .iter()
        .find_map(|&k| pick(10u16.pow(k as u32), &|c| free(c, k)).map(|c| (c, k)))
        .or_else(|| pick(10_000, &|c| near.iter().all(|&(o, _)| o != c)).map(|c| (c, 4)));
    match found {
        Some((code, tier)) => Ok(Code { amount: price + U256::from(code) * unit(decimals), code, tier }),
        None => Err(crate::tr!("request.full")),
    }
}

/// EIP-681 payment link for an ERC-20 transfer: wallets that scan it open the transfer filled in.
/// `reference` asks the paying wallet to append it as an ERC-8021 suffix (`reference_suffix`).
pub fn uri(chain_id: u64, token: Address, to: Address, amount: U256, reference: &str) -> String {
    let mut s = format!("ethereum:{token}@{chain_id}/transfer?address={to}&uint256={amount}");
    if valid_reference(reference) {
        s += &format!("&reference={reference}");
    }
    s
}

/// A payment link as a paying wallet reads it: an EIP-681 ERC-20 transfer, like the ones `uri` writes.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub chain_id: Option<u64>,
    pub token: Address,
    pub to: Address,
    pub amount: U256,
    pub reference: Option<String>,
}

/// EIP-681 numbers: an integer, or scientific notation (`2.014e18`) that still gives an integer.
fn eip681_number(v: &str) -> Option<U256> {
    let (m, e) = v.split_once(['e', 'E']).unwrap_or((v, "0"));
    let (int, frac) = m.split_once('.').unwrap_or((m, ""));
    let exp = e.parse::<u8>().ok()?.checked_sub(frac.len().try_into().ok()?)?;
    let digits: U256 = format!("{int}{frac}").parse().ok()?;
    digits.checked_mul(pow10(exp))
}

pub fn parse_uri(s: &str) -> Option<Link> {
    let rest = s.trim().strip_prefix("ethereum:")?;
    let rest = rest.strip_prefix("pay-").unwrap_or(rest);
    let (target, query) = rest.split_once("/transfer?")?;
    let (token, chain_id) = match target.split_once('@') {
        Some((t, c)) => (t, Some(c.parse().ok()?)),
        None => (target, None),
    };
    let (mut to, mut amount, mut reference) = (None, None, None);
    for kv in query.split('&') {
        match kv.split_once('=')? {
            ("address", v) => to = v.parse().ok(),
            ("uint256", v) => amount = eip681_number(v),
            ("reference", v) => reference = Some(v.to_string()).filter(|r| valid_reference(r)),
            _ => {}
        }
    }
    Some(Link { chain_id, token: token.parse().ok()?, to: to?, amount: amount?, reference })
}

// ---- ERC-8021 data suffix (schema 2) ----

const MARKER: [u8; 16] = [0x80, 0x21, 0x80, 0x21, 0x80, 0x21, 0x80, 0x21, 0x80, 0x21, 0x80, 0x21, 0x80, 0x21, 0x80, 0x21];

/// References are short, URL-safe and printable: they travel in a link and end up in a UI.
pub fn valid_reference(r: &str) -> bool {
    (1..=64).contains(&r.len()) && r.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}

fn cbor_head(out: &mut Vec<u8>, major: u8, len: usize) {
    let m = major << 5;
    match len {
        0..=23 => out.push(m | len as u8),
        24..=255 => out.extend([m | 24, len as u8]),
        _ => out.extend([m | 25, (len >> 8) as u8, len as u8]),
    }
}

fn cbor_text(out: &mut Vec<u8>, s: &str) {
    cbor_head(out, 3, s.len());
    out.extend(s.as_bytes());
}

/// Calldata to append to a payment so the receiver finds its request: `{m: {ref}}` in CBOR, its 2-byte
/// length, schema id 2 and the ERC-8021 marker. Empty for an invalid reference.
pub fn reference_suffix(reference: &str) -> Vec<u8> {
    if !valid_reference(reference) {
        return vec![];
    }
    let mut cbor = vec![];
    cbor_head(&mut cbor, 5, 1);
    cbor_text(&mut cbor, "m");
    cbor_head(&mut cbor, 5, 1);
    cbor_text(&mut cbor, "ref");
    cbor_text(&mut cbor, reference);
    let len = cbor.len() as u16;
    cbor.extend(len.to_be_bytes());
    cbor.push(2);
    cbor.extend(MARKER);
    cbor
}

/// Just enough CBOR to walk another wallet's attribution map and skip what it does not need.
struct Cbor<'a> {
    d: &'a [u8],
    i: usize,
}

impl<'a> Cbor<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let s = self.d.get(self.i..self.i.checked_add(n)?)?;
        self.i += n;
        Some(s)
    }
    fn head(&mut self) -> Option<(u8, u64)> {
        let b = self.take(1)?[0];
        let n = match b & 31 {
            v @ 0..=23 => return Some((b >> 5, v as u64)),
            24 => 1,
            25 => 2,
            26 => 4,
            27 => 8,
            _ => return None, // indefinite lengths: not used by attribution suffixes
        };
        Some((b >> 5, self.take(n)?.iter().fold(0u64, |a, &x| a << 8 | x as u64)))
    }
    fn text(&mut self) -> Option<&'a str> {
        match self.head()? {
            (3, n) => std::str::from_utf8(self.take(usize::try_from(n).ok()?)?).ok(),
            _ => None,
        }
    }
    fn skip(&mut self, depth: u8) -> Option<()> {
        if depth > 8 {
            return None;
        }
        match self.head()? {
            (0 | 1 | 7, _) => {}
            (2 | 3, n) => {
                self.take(usize::try_from(n).ok()?)?;
            }
            (4, n) => (0..n).try_for_each(|_| self.skip(depth + 1))?,
            (5, n) => (0..n.checked_mul(2)?).try_for_each(|_| self.skip(depth + 1))?,
            _ => self.skip(depth + 1)?, // a tag: skip the tagged item
        }
        Some(())
    }
    /// Entries of a map, calling `f` on each key; `f` reads the value, or returns `false` to skip it.
    fn map(&mut self, mut f: impl FnMut(&str, &mut Self) -> Option<bool>) -> Option<()> {
        let (5, n) = self.head()? else { return None };
        for _ in 0..n {
            let key = self.text()?;
            if !f(key, self)? {
                self.skip(0)?;
            }
        }
        Some(())
    }
}

/// The payment reference in a transaction's calldata, if it ends with an ERC-8021 schema 2 suffix whose
/// metadata carries a valid `ref`.
pub fn reference_of(data: &[u8]) -> Option<String> {
    let rest = data.strip_suffix(&MARKER)?;
    let (&2, rest) = rest.split_last()? else { return None };
    let at = rest.len().checked_sub(2)?;
    let len = u16::from_be_bytes([rest[at], rest[at + 1]]) as usize;
    let rest = &rest[..at];
    let mut c = Cbor { d: &rest[rest.len().checked_sub(len)?..], i: 0 };
    let mut found = None;
    c.map(|k, c| {
        if k != "m" {
            return Some(false);
        }
        c.map(|k, c| {
            if k != "ref" {
                return Some(false);
            }
            found = c.text().map(str::to_string);
            Some(true)
        })?;
        Some(true)
    })?;
    found.filter(|r| valid_reference(r))
}

// ---- Reconciliation ----

fn tier_4() -> u8 {
    4
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    /// Also the reference a paying wallet writes into the calldata.
    pub id: String,
    pub chain_id: u64,
    pub token: Address,
    pub decimals: u8,
    pub to: Address,
    pub amount: U256,
    #[serde(default = "tier_4")]
    pub tier: u8,
    /// Milliseconds since the epoch.
    pub created: u64,
    pub expires: u64,
    /// Already paid, cancelled or linked by hand: it takes no payment, but a payment of its token to its
    /// address is still related (reported as unmatched instead of ignored).
    #[serde(default)]
    pub settled: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Payment {
    pub hash: String,
    pub chain_id: u64,
    pub token: Address,
    pub to: Address,
    pub value: U256,
    pub time: u64,
    /// From the transaction's calldata (`reference_of`), when the caller read it.
    #[serde(default)]
    pub reference: Option<String>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum By {
    Reference,
    Amount,
    Code,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Paid {
    pub id: String,
    pub hash: String,
    /// Paid after the request expired.
    pub late: bool,
    /// Exactly the amount requested.
    pub exact: bool,
    /// What the payment lacked against the request (a withdrawal fee, an underpayment); `None` when it
    /// was exact or more.
    pub fee: Option<U256>,
    pub by: By,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Reconciled {
    pub paid: Vec<Paid>,
    /// Payments of a requested token to a requesting address that nothing ties to one request: a rounded
    /// amount, a fee outside the model, two requests it could belong to, or money unrelated to any.
    pub unmatched: Vec<String>,
}

/// Settles requests with payments, oldest payment first; each request and each payment is used once.
/// A payment counts only if it arrived after the request was created (a minute of clock slack).
pub fn reconcile(requests: &[Request], payments: &[Payment]) -> Reconciled {
    const SLACK: u64 = 60_000;
    let mut order: Vec<&Payment> = payments.iter().collect();
    order.sort_by_key(|p| p.time);
    let same = |r: &Request, p: &Payment| r.chain_id == p.chain_id && r.token == p.token && r.to == p.to && p.time + SLACK >= r.created;
    let open = |used: &[bool], p: &Payment| -> Vec<usize> {
        (0..requests.len()).filter(|&i| !used[i] && !requests[i].settled && same(&requests[i], p)).collect()
    };
    let settle = |out: &mut Reconciled, used: &mut [bool], i: usize, p: &Payment, by: By| {
        let r = &requests[i];
        used[i] = true;
        let fee = (p.value < r.amount).then(|| r.amount - p.value);
        out.paid.push(Paid { id: r.id.clone(), hash: p.hash.clone(), late: p.time > r.expires, exact: p.value == r.amount, fee, by });
    };
    let mut used = vec![false; requests.len()];
    let mut out = Reconciled { paid: vec![], unmatched: vec![] };

    let mut rest = vec![];
    for p in order {
        let cands = open(&used, p);
        let by_ref = p.reference.as_ref().and_then(|x| cands.iter().copied().find(|&i| &requests[i].id == x));
        match (by_ref, cands.iter().copied().find(|&i| requests[i].amount == p.value)) {
            (Some(i), _) => settle(&mut out, &mut used, i, p, By::Reference),
            (None, Some(i)) => settle(&mut out, &mut used, i, p, By::Amount),
            (None, None) => rest.push(p),
        }
    }
    for p in rest {
        let fits: Vec<usize> = open(&used, p)
            .into_iter()
            .filter(|&i| {
                let r = &requests[i];
                let step = pow10(r.tier) * unit(r.decimals);
                p.value < r.amount && r.amount - p.value <= cap(r.decimals) && ((r.amount - p.value) % step).is_zero()
            })
            .collect();
        match fits[..] {
            [i] => settle(&mut out, &mut used, i, p, By::Code),
            _ if requests.iter().any(|r| same(r, p)) => out.unmatched.push(p.hash.clone()),
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloy_primitives::hex;

    const USDC: Address = Address::repeat_byte(0xaa);
    const SHOP: Address = Address::repeat_byte(0x11);
    const D: u8 = 6;

    /// Amounts written as in a wallet: "50.0042" -> base units of a 6-decimal token.
    fn usdc(s: &str) -> U256 {
        let (int, frac) = s.split_once('.').unwrap_or((s, ""));
        U256::from(format!("{int}{frac:0<6}").parse::<u64>().unwrap())
    }

    #[test]
    fn the_four_digits_after_the_cents_are_the_code() {
        let c = allocate(usdc("50"), D, &[], 41).unwrap();
        assert_eq!(c, Code { amount: usdc("50.000042"), code: 42, tier: 2 });
        assert_eq!(code_of(c.amount, D), 42);
        let dai = U256::from(50u64) * pow10(18);
        let c = allocate(dai, 18, &[], 41).unwrap();
        assert_eq!(c.amount, dai + U256::from(42) * pow10(12), "same digits, zeros after them");
    }

    #[test]
    fn prices_need_at_most_two_decimals_and_six_token_decimals() {
        assert!(allocate(usdc("49.905"), D, &[], 0).is_err(), "49.905 is not a price");
        assert!(allocate(usdc("49.90"), D, &[], 0).is_ok());
        assert!(allocate(U256::from(5000), 2, &[], 0).is_err(), "2-decimal token has no room");
        assert!(allocate(U256::ZERO, D, &[], 0).is_err());
    }

    fn fill(price: &str, n: usize) -> Vec<Open> {
        let mut open = vec![];
        for s in 0..n as u64 {
            let c = allocate(usdc(price), D, &open, s * 7919).unwrap();
            open.push(Open { amount: c.amount, tier: c.tier });
        }
        open
    }

    #[test]
    fn tiers_step_down_as_a_price_band_fills() {
        let open = fill("50", 99);
        assert!(open.iter().all(|o| o.tier == 2));
        let next = allocate(usdc("50"), D, &open, 5).unwrap();
        assert_eq!(next.tier, 3, "tier 2 codes are all in use");
        assert_eq!(next.code % 100, 0, "a tier 3 code must not share its last two digits with a tier 2 one");
        // Another price band (more than CAP away) starts over at tier 2.
        assert_eq!(allocate(usdc("80"), D, &open, 5).unwrap().tier, 2);
        // A full band still gives codes, keeping exact amounts unique.
        let open = fill("50", 300);
        let mut amounts: Vec<U256> = open.iter().map(|o| o.amount).collect();
        amounts.sort();
        amounts.dedup();
        assert_eq!(amounts.len(), 300);
    }

    #[test]
    fn link_is_an_eip681_token_transfer_with_a_reference() {
        assert_eq!(
            uri(137, USDC, SHOP, usdc("50.0042"), "a1b2c3"),
            format!("ethereum:{USDC}@137/transfer?address={SHOP}&uint256=50004200&reference=a1b2c3")
        );
        assert!(!uri(137, USDC, SHOP, usdc("1"), "bad ref&x=1").contains("reference"));
    }

    #[test]
    fn a_paying_wallet_reads_the_link_back() {
        let link = parse_uri(&uri(137, USDC, SHOP, usdc("50.0042"), "A1B2C3")).unwrap();
        assert_eq!(link, Link { chain_id: Some(137), token: USDC, to: SHOP, amount: usdc("50.0042"), reference: Some("A1B2C3".into()) });
        let other = parse_uri(&format!("ethereum:pay-{USDC}/transfer?address={SHOP}&uint256=2.5e6&gas=1")).unwrap();
        assert_eq!((other.chain_id, other.amount, other.reference), (None, usdc("2.5"), None));
        assert_eq!(parse_uri(&format!("ethereum:{SHOP}@1?value=1e18")), None, "native payments are not requests");
        assert_eq!(parse_uri(&format!("ethereum:{USDC}/transfer?address={SHOP}&uint256=1.5e0")), None, "not an integer");
        assert_eq!(parse_uri("0x1234"), None);
    }

    #[test]
    fn reference_suffix_is_erc8021_schema_2() {
        let s = reference_suffix("abc123");
        // {"m": {"ref": "abc123"}} as ox's Cbor.encode writes it, length, schema 2, marker.
        let cbor = hex::decode("a1616da16372656666616263313233").unwrap();
        assert_eq!(&s[..cbor.len()], &cbor[..]);
        assert_eq!(&s[cbor.len()..cbor.len() + 3], &[0, cbor.len() as u8, 2]);
        assert_eq!(&s[s.len() - 16..], &MARKER);
        // A transfer with the suffix appended still reads back.
        let mut data = hex::decode("a9059cbb0000000000000000000000001111111111111111111111111111111111111111000000000000000000000000000000000000000000000000000000000002faf080").unwrap();
        data.extend(&s);
        assert_eq!(reference_of(&data).as_deref(), Some("abc123"));
        assert_eq!(reference_of(&data[..data.len() - 1]), None);
        assert!(reference_suffix("no spaces").is_empty());
    }

    #[test]
    fn reference_is_read_among_other_attribution_keys() {
        // {"a": "app", "s": ["x", "y"], "m": {"utm": 1, "ref": "r-9"}} from another wallet.
        let cbor = hex::decode("a361616361707061738261786179616da26375746d016372656663722d39").unwrap();
        let mut data = cbor.clone();
        data.extend((cbor.len() as u16).to_be_bytes());
        data.push(2);
        data.extend(MARKER);
        assert_eq!(reference_of(&data).as_deref(), Some("r-9"));
        // Schema 0 (plain codes) carries no reference; neither does garbage before the marker.
        let mut s0 = b"baseapp".to_vec();
        s0.extend([7, 0]);
        s0.extend(MARKER);
        assert_eq!(reference_of(&s0), None);
        assert_eq!(reference_of(&MARKER), None);
        let mut bad = vec![0xff, 0xff, 0x00, 0x40, 2];
        bad.extend(MARKER);
        assert_eq!(reference_of(&bad), None);
    }

    fn request(id: &str, amount: U256, tier: u8) -> Request {
        Request { id: id.into(), chain_id: 137, token: USDC, decimals: D, to: SHOP, amount, tier, created: 1_000_000, expires: 2_000_000, settled: false }
    }
    fn payment(hash: &str, value: U256, time: u64) -> Payment {
        Payment { hash: hash.into(), chain_id: 137, token: USDC, to: SHOP, value, time, reference: None }
    }

    #[test]
    fn real_withdrawal_fees_are_found_with_the_fee_recorded() {
        // Flat fees seen at exchanges (Nov 2026): whole cents, and some with three or four decimals.
        for fee in ["0.01", "0.015", "0.0098", "1.0522", "4", "10"] {
            let a = request("a", usdc("50.000042"), 2);
            let b = request("b", usdc("50.000077"), 2);
            let r = reconcile(&[a, b], &[payment("0x1", usdc("50.000042") - usdc(fee), 1_500_000)]);
            assert_eq!(r.paid, vec![Paid { id: "a".into(), hash: "0x1".into(), late: false, exact: false, fee: Some(usdc(fee)), by: By::Code }], "fee {fee}");
        }
    }

    #[test]
    fn amounts_outside_the_model_stay_unmatched() {
        let req = || request("a", usdc("50.000042"), 2);
        for (why, value) in [
            ("six-decimal fee", usdc("50.000042") - usdc("0.000004")),
            ("rounded by the payer", usdc("50")),
            ("rounded to four decimals", usdc("50.0001")),
            ("fee above the cap", usdc("50.000042") - usdc("10.01")),
            ("overpaid", usdc("50.010042")),
        ] {
            let r = reconcile(&[req()], &[payment("0x1", value, 1_500_000)]);
            assert!(r.paid.is_empty(), "{why}");
            assert_eq!(r.unmatched, vec!["0x1".to_string()], "{why}");
        }
        // A tier 4 code only survives whole cents.
        let r = reconcile(&[request("a", usdc("50.004242"), 4)], &[payment("0x1", usdc("50.004242") - usdc("0.015"), 1_500_000)]);
        assert!(r.paid.is_empty());
    }

    #[test]
    fn a_payment_two_requests_could_explain_is_left_to_a_person() {
        // Loose tier 4 codes in a full band may share their last two digits with a tier 2 request.
        let a = request("a", usdc("50.000042"), 2);
        let b = request("b", usdc("49.991042"), 4);
        let r = reconcile(&[a, b], &[payment("0x1", usdc("48.991042"), 1_500_000)]);
        assert!(r.paid.is_empty());
        assert_eq!(r.unmatched, vec!["0x1".to_string()]);
    }

    #[test]
    fn reference_then_exact_amount_then_code() {
        let a = request("a", usdc("50.000042"), 2);
        let b = request("b", usdc("50.000077"), 2);
        let c = request("c", usdc("20.000013"), 2);
        let mut by_ref = payment("0x3", usdc("50.000042"), 1_600_000); // a's amount, but it says b
        by_ref.reference = Some("b".into());
        let payments = [
            payment("0x2", usdc("50.000042"), 1_500_000),
            by_ref,
            payment("0x4", usdc("19.000013"), 2_500_000), // fee of 1, after expiry
            payment("0x1", usdc("50.000042"), 500),       // before the requests existed: unrelated
        ];
        let r = reconcile(&[a, b, c], &payments);
        assert_eq!(r.paid, vec![
            Paid { id: "a".into(), hash: "0x2".into(), late: false, exact: true, fee: None, by: By::Amount },
            Paid { id: "b".into(), hash: "0x3".into(), late: false, exact: false, fee: Some(usdc("0.000035")), by: By::Reference },
            Paid { id: "c".into(), hash: "0x4".into(), late: true, exact: false, fee: Some(usdc("1")), by: By::Code },
        ]);
        assert!(r.unmatched.is_empty());
    }

    #[test]
    fn a_request_is_settled_once_and_other_tokens_are_ignored() {
        let a = request("a", usdc("50.000042"), 2);
        let mut other = payment("0x9", a.amount, 1_100_000);
        other.token = Address::repeat_byte(0xbb);
        let amount = a.amount;
        let r = reconcile(&[a], &[payment("0x1", amount, 1_100_000), payment("0x2", amount, 1_200_000), other]);
        assert_eq!(r.paid.len(), 1);
        assert_eq!(r.paid[0].hash, "0x1");
        assert_eq!(r.unmatched, vec!["0x2".to_string()]);
    }

    #[test]
    fn a_settled_request_takes_no_payment_but_keeps_it_related() {
        let mut done = request("a", usdc("50.000042"), 2);
        done.settled = true;
        let amount = done.amount;
        let r = reconcile(&[done], &[payment("0x5", amount, 1_100_000)]);
        assert!(r.paid.is_empty());
        assert_eq!(r.unmatched, vec!["0x5".to_string()]);
    }
}
