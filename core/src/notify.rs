//! Which change in an account's native balance deserves an alert. The background polls balances;
//! the core decides.

use alloy_primitives::U256;
use serde::Serialize;

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Alert {
    /// The balance went up: something arrived.
    Received { amount: String },
    /// The balance went down while this wallet sent nothing: someone else holds the key, or a
    /// previously signed permission or delegation is being used.
    Unexpected { amount: String },
}

/// `sent_by_wallet`: this wallet sent or has pending a transaction from the account since `before` was read,
/// so a lower balance is explained. `can_sign`: watch-only accounts are not ours to defend.
pub fn balance_alert(before: U256, after: U256, sent_by_wallet: bool, can_sign: bool) -> Option<Alert> {
    if after > before {
        return Some(Alert::Received { amount: (after - before).to_string() });
    }
    if after < before && !sent_by_wallet && can_sign {
        return Some(Alert::Unexpected { amount: (before - after).to_string() });
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const ONE: u64 = 1_000_000_000_000_000_000;

    #[test]
    fn incoming_and_unexplained_outgoing_are_alerts() {
        let (a, b) = (U256::from(ONE), U256::from(3 * ONE));
        assert_eq!(balance_alert(a, b, false, true), Some(Alert::Received { amount: (2 * ONE).to_string() }));
        assert_eq!(balance_alert(b, a, false, true), Some(Alert::Unexpected { amount: (2 * ONE).to_string() }));
        // Received counts even for a watch-only account, or while this wallet is also sending.
        assert!(balance_alert(a, b, true, false).is_some());
    }

    #[test]
    fn explained_or_foreign_decreases_and_no_change_are_quiet() {
        let (a, b) = (U256::from(3 * ONE), U256::from(ONE));
        assert_eq!(balance_alert(a, b, true, true), None, "this wallet sent it");
        assert_eq!(balance_alert(a, b, false, false), None, "watch-only");
        assert_eq!(balance_alert(a, a, false, true), None);
    }
}
