//! The one crypto provider every HTTPS call this app makes goes through: aws-lc-rs, whose key exchange offers the hybrid
//! post-quantum X25519MLKEM768 first, so a recording of the session a request carries stays sealed against a future
//! quantum computer (`_shared/relay`'s README has the decision).
//!
//! reqwest is built without a provider of its own (Cargo.toml), and the updater plugin installs ring as the process's
//! provider if it finds none when it first checks. [`install_provider`] runs at the top of `run`, before any plugin,
//! so the updater finds this one and uses it too; ring stays compiled only because the plugin names it.

/// Installs aws-lc-rs as the process's provider unless one is already there. Called first thing in `run`, and again
/// before each client is built, so no path that builds one can reach the updater's ring first.
pub(crate) fn install_provider() {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_installed_provider_offers_x25519mlkem768_first() {
        install_provider();
        let installed = rustls::crypto::CryptoProvider::get_default().unwrap();
        assert_eq!(
            installed.kx_groups[0].name(),
            rustls::NamedGroup::X25519MLKEM768
        );
    }
}
