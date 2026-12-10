//! Lucid wallet core. Pure logic: no network, no storage.
//! The extension background collects facts (RPC); the core decides and signs.

pub mod abi;
pub mod diagnose;
pub mod fees;
pub mod i18n;
pub mod intent;
pub mod notify;
pub mod payment;
pub mod phishing;
pub mod portfolio;
pub mod qr;
pub mod sign;
pub mod simulate;
pub mod vault;

#[cfg(target_arch = "wasm32")]
mod wasm;
