//! Is a site a known phishing domain, or a look-alike of a well-known one? Lists come from MetaMask's public
//! eth-phishing-detect (bundled by scripts/fetch-phishing.mjs). Same rules: an allowed domain (or its parent)
//! wins; a blocked domain blocks its subdomains; a registrable domain within `tolerance` edits of a
//! look-alike target is suspicious.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Deserialize, Default)]
pub struct Config {
    pub tolerance: usize,
    pub fuzzy: Vec<String>,
    pub allow: Vec<String>,
}

#[derive(Default)]
pub struct Lists {
    blocked: HashSet<String>,
    config: Config,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Verdict {
    /// "ok", "blocked" or "lookalike".
    pub status: &'static str,
    /// The listed domain that matched, or the well-known domain imitated.
    pub matched: Option<String>,
}

impl Lists {
    pub fn new(blocked_lines: &str, config: Config) -> Self {
        Lists { blocked: blocked_lines.lines().map(|l| l.trim().to_lowercase()).filter(|l| !l.is_empty()).collect(), config }
    }

    pub fn check(&self, host: &str) -> Verdict {
        let host = host.trim_end_matches('.').to_lowercase();
        let labels: Vec<&str> = host.split('.').collect();
        // The host itself and every parent domain: a.b.example.com, b.example.com, example.com.
        let parents: Vec<String> = (0..labels.len().saturating_sub(1)).map(|i| labels[i..].join(".")).collect();
        if parents.iter().any(|d| self.config.allow.contains(d)) {
            return Verdict { status: "ok", matched: None };
        }
        if let Some(d) = parents.iter().find(|d| self.blocked.contains(*d)) {
            return Verdict { status: "blocked", matched: Some(d.clone()) };
        }
        let root = parents.last().cloned().unwrap_or(host.clone());
        for target in &self.config.fuzzy {
            let d = levenshtein(&root, target);
            if d > 0 && d <= self.config.tolerance {
                return Verdict { status: "lookalike", matched: Some(target.clone()) };
            }
        }
        Verdict { status: "ok", matched: None }
    }
}

/// Address poisoning: scammers send dust from an address whose first and last characters match one you use,
/// hoping you copy it from your history. Returns the known address that `addr` imitates, if any.
pub fn similar_address(addr: &str, known: &[String]) -> Option<String> {
    let norm = |a: &str| a.trim().trim_start_matches("0x").to_lowercase();
    let a = norm(addr);
    if a.len() != 40 || known.iter().any(|k| norm(k) == a) {
        return None;
    }
    known.iter().find(|k| {
        let k = norm(k);
        k.len() == 40 && k[..4] == a[..4] && k[36..] == a[36..]
    }).cloned()
}

fn levenshtein(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.chars().enumerate() {
        let mut prev = row[0];
        row[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let cur = row[j + 1];
            row[j + 1] = (prev + usize::from(ca != *cb)).min(row[j] + 1).min(cur + 1);
            prev = cur;
        }
    }
    row[b.len()]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lists() -> Lists {
        Lists::new("evil-drainer.xyz\nopensea.support\n", Config {
            tolerance: 1,
            fuzzy: vec!["metamask.io".into(), "opensea.io".into()],
            allow: vec!["opensea.io".into(), "metamask.io".into()],
        })
    }

    #[test]
    fn poisoned_address() {
        let known = vec!["0x1234aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa5678".to_string()];
        assert_eq!(similar_address("0x1234bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb5678", &known), Some(known[0].clone()));
        assert_eq!(similar_address("0x1234AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA5678", &known), None); // the same, other case
        assert_eq!(similar_address("0x9999bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb5678", &known), None);
    }

    #[test]
    fn blocked_domain_and_its_subdomains() {
        let l = lists();
        assert_eq!(l.check("evil-drainer.xyz").status, "blocked");
        assert_eq!(l.check("claim.evil-drainer.xyz"), Verdict { status: "blocked", matched: Some("evil-drainer.xyz".into()) });
    }

    #[test]
    fn lookalike_but_not_the_real_one() {
        let l = lists();
        assert_eq!(l.check("app.metamsk.io"), Verdict { status: "lookalike", matched: Some("metamask.io".into()) });
        assert_eq!(l.check("portfolio.metamask.io").status, "ok");
        assert_eq!(l.check("opensea.io").status, "ok");
        assert_eq!(l.check("uniswap.org").status, "ok");
    }
}
