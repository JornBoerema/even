//! Even inloggen's cryptography, in Rust. The same keys, seals and items as
//! packages/vault-core (TypeScript), byte for byte: a vault made on the web
//! opens here and the other way round. `tests/web.rs` holds both to that with
//! values each side made.
//!
//! Everything is encrypted and decrypted on the device; the API only ever
//! holds ciphertext. Nothing in this crate talks to the network or the disk.

pub mod browser;
pub mod bytes;
pub mod generator;
pub mod groups;
pub mod items;
pub mod keys;
pub mod passkey;
pub mod passphrase;
pub mod recovery;
pub mod seal;
pub mod secret;
pub mod share;
pub mod strength;
pub mod totp;
pub mod wire;
