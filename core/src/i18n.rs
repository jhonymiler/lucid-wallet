//! Translations. One catalog per language in `extension/i18n/<code>.json`, shared with the UI:
//! the core embeds them, the extension pages fetch them. English is the source and the fallback.

use serde_json::{Map, Value};
use std::cell::RefCell;
use std::collections::HashMap;

/// (code, native name, catalog). Order is the order shown in the language picker.
pub const LANGUAGES: &[(&str, &str, &str)] = &[
    ("en", "English", include_str!("../../extension/i18n/en.json")),
    ("pt-BR", "Português (Brasil)", include_str!("../../extension/i18n/pt-BR.json")),
    ("es", "Español", include_str!("../../extension/i18n/es.json")),
    ("fr", "Français", include_str!("../../extension/i18n/fr.json")),
    ("de", "Deutsch", include_str!("../../extension/i18n/de.json")),
    ("it", "Italiano", include_str!("../../extension/i18n/it.json")),
    ("ru", "Русский", include_str!("../../extension/i18n/ru.json")),
    ("tr", "Türkçe", include_str!("../../extension/i18n/tr.json")),
    ("zh-CN", "简体中文", include_str!("../../extension/i18n/zh-CN.json")),
    ("ja", "日本語", include_str!("../../extension/i18n/ja.json")),
    ("ko", "한국어", include_str!("../../extension/i18n/ko.json")),
];

type Catalog = HashMap<String, String>;

fn parse(src: &str) -> Catalog {
    let m: Map<String, Value> = serde_json::from_str(src).expect("i18n catalog is valid JSON");
    m.into_iter().filter_map(|(k, v)| Some((k, v.as_str()?.to_string()))).collect()
}

thread_local! {
    static EN: Catalog = parse(LANGUAGES[0].2);
    static CURRENT: RefCell<Option<Catalog>> = const { RefCell::new(None) };
}

/// Selects the language for every message the core produces. Unknown codes fall back to English.
pub fn set_locale(code: &str) -> bool {
    let found = LANGUAGES.iter().find(|l| l.0.eq_ignore_ascii_case(code));
    CURRENT.with(|c| *c.borrow_mut() = found.filter(|l| l.0 != "en").map(|l| parse(l.2)));
    found.is_some()
}

/// Looks up `key` and fills `{name}` placeholders. Missing keys fall back to English, then to the key.
pub fn t(key: &str, args: &[(&str, String)]) -> String {
    let template = CURRENT
        .with(|c| c.borrow().as_ref().and_then(|m| m.get(key).cloned()))
        .or_else(|| EN.with(|m| m.get(key).cloned()))
        .unwrap_or_else(|| key.to_string());
    fill(&template, args)
}

fn fill(template: &str, args: &[(&str, String)]) -> String {
    let mut out = template.to_string();
    for (name, value) in args {
        out = out.replace(&format!("{{{name}}}"), value);
    }
    out
}

/// `tr!("key", name = value, ...)`: translated message with named placeholders.
#[macro_export]
macro_rules! tr {
    ($key:expr $(, $name:ident = $val:expr)* $(,)?) => {
        $crate::i18n::t($key, &[$((stringify!($name), ($val).to_string())),*])
    };
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    fn placeholders(s: &str) -> BTreeSet<String> {
        s.split('{').skip(1).filter_map(|p| p.split_once('}')).map(|(n, _)| n.to_string()).collect()
    }

    #[test]
    fn every_catalog_matches_english_keys_and_placeholders() {
        let en = parse(LANGUAGES[0].2);
        for (code, _, src) in LANGUAGES {
            let cat = parse(src);
            let missing: Vec<_> = en.keys().filter(|k| !cat.contains_key(*k)).collect();
            let extra: Vec<_> = cat.keys().filter(|k| !en.contains_key(*k)).collect();
            assert!(missing.is_empty() && extra.is_empty(), "{code}: missing {missing:?}, extra {extra:?}");
            for (k, v) in &en {
                assert_eq!(placeholders(v), placeholders(&cat[k]), "{code}: placeholders differ in {k}");
            }
        }
    }

    #[test]
    fn switches_language_and_falls_back() {
        assert!(set_locale("pt-BR"));
        assert_eq!(t("check.recipient.ok", &[]), parse(LANGUAGES[1].2)["check.recipient.ok"]);
        assert!(!set_locale("xx"));
        assert_eq!(tr!("check.network.ok", chain = 5), "Connected to the right network (chain 5).");
        assert_eq!(t("no.such.key", &[]), "no.such.key");
    }
}
