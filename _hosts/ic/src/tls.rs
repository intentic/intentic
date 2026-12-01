//! The one crypto provider every TLS connection ic makes goes through: aws-lc-rs, whose key exchange offers the hybrid
//! post-quantum X25519MLKEM768 first and X25519, P-256 and P-384 after it for a server without ML-KEM. A recording of a
//! session today then stays sealed against a quantum computer that could later break the elliptic-curve half alone
//! (`_shared/relay`'s README has the decision).
//!
//! ureq is built without a provider of its own (its `rustls` feature would name ring) and takes the process's, which
//! `main` installs before anything else runs; the engine's named-pipe relay (engine/relay.rs) names aws-lc-rs itself.

use rustls::crypto::{aws_lc_rs, CryptoProvider};

/// Makes aws-lc-rs the process's provider, unless one is already there. Without it, ureq's first HTTPS request panics.
pub fn install_provider() {
    if CryptoProvider::get_default().is_none() {
        let _ = aws_lc_rs::default_provider().install_default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rustls::NamedGroup;

    #[test]
    fn the_installed_provider_offers_x25519mlkem768_first() {
        install_provider();
        let installed = CryptoProvider::get_default().unwrap();
        let groups: Vec<NamedGroup> = installed.kx_groups.iter().map(|kx| kx.name()).collect();
        assert_eq!(groups.first(), Some(&NamedGroup::X25519MLKEM768));
        assert!(groups.contains(&NamedGroup::X25519), "{groups:?}");
    }
}
