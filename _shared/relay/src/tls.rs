//! The TLS both ends terminate: one certificate in a slot swapped in place when a fresh one arrives, so a renewal never
//! restarts a listener or drops a connection. ALPN offers h2 first: a browser's many streams to one origin share a
//! connection, where six per origin would starve its long-lived ones. The key exchange offers the hybrid post-quantum
//! X25519MLKEM768 first ([`provider`]).

use std::sync::{Arc, RwLock};

use anyhow::{Context, anyhow};
use rustls::ServerConfig;
use rustls::crypto::{CryptoProvider, aws_lc_rs};
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use rustls::server::{ClientHello, ResolvesServerCert};
use rustls::sign::CertifiedKey;
use tokio_rustls::TlsAcceptor;

#[derive(Debug, Default)]
pub struct CertificateSlot(RwLock<Option<Arc<CertifiedKey>>>);

impl CertificateSlot {
    /// Takes a PEM chain and its key; a pair that does not load, including a key that is not the certificate's, leaves
    /// the slot as it was. Accepting a mismatched pair would fail every handshake instead of keeping the old one.
    pub fn replace(&self, chain: &str, key: &str) -> anyhow::Result<()> {
        let loaded = certified(chain, key)?;
        *self
            .0
            .write()
            .expect("the certificate slot is never poisoned") = Some(loaded);
        Ok(())
    }

    /// Empties the slot: handshakes fail until a certificate arrives again.
    pub fn clear(&self) {
        *self
            .0
            .write()
            .expect("the certificate slot is never poisoned") = None;
    }

    pub fn present(&self) -> bool {
        self.0
            .read()
            .expect("the certificate slot is never poisoned")
            .is_some()
    }
}

impl ResolvesServerCert for CertificateSlot {
    fn resolve(&self, _hello: ClientHello<'_>) -> Option<Arc<CertifiedKey>> {
        self.0
            .read()
            .expect("the certificate slot is never poisoned")
            .clone()
    }
}

/// A PEM chain and its key, loaded; a key that is not the certificate's is refused.
pub fn certified(chain: &str, key: &str) -> anyhow::Result<Arc<CertifiedKey>> {
    let chain = CertificateDer::pem_slice_iter(chain.as_bytes())
        .collect::<Result<Vec<_>, _>>()
        .context("reading the certificate chain")?;
    if chain.is_empty() {
        return Err(anyhow!("the certificate PEM holds no certificate"));
    }
    let key = PrivateKeyDer::from_pem_slice(key.as_bytes()).context("reading the private key")?;
    let signer = aws_lc_rs::sign::any_supported_type(&key).context("loading the private key")?;
    let certified = CertifiedKey::new(chain, signer);
    certified
        .keys_match()
        .context("the private key is not the certificate's")?;
    Ok(Arc::new(certified))
}

/// The crypto every TLS and QUIC end of the tunnel builds with: aws-lc-rs, whose key exchange offers X25519MLKEM768
/// first (rustls's `prefer-post-quantum`) and X25519, P-256 and P-384 after it for a peer without ML-KEM. A handshake
/// recorded today then stays sealed against a quantum computer that could later break the elliptic-curve half alone.
pub fn provider() -> Arc<CryptoProvider> {
    Arc::new(aws_lc_rs::default_provider())
}

/// Terminates TLS with whatever `certificates` answers a handshake: one slot, or the edge's choice by the name asked for.
pub fn acceptor(certificates: Arc<impl ResolvesServerCert + 'static>) -> TlsAcceptor {
    let mut config = ServerConfig::builder_with_provider(provider())
        .with_safe_default_protocol_versions()
        .expect("aws-lc-rs supports the default protocol versions")
        .with_no_client_auth()
        .with_cert_resolver(certificates);
    config.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    TlsAcceptor::from(Arc::new(config))
}

#[cfg(test)]
mod tests {
    use rustls::pki_types::ServerName;
    use rustls::{ClientConfig, NamedGroup, RootCertStore};
    use tokio_rustls::TlsConnector;

    use super::*;

    struct Issued {
        chain: String,
        key: String,
        der: CertificateDer<'static>,
    }

    fn issue() -> Issued {
        let issued = rcgen::generate_simple_self_signed(vec!["localhost".to_owned()]).unwrap();
        Issued {
            chain: issued.cert.pem(),
            key: issued.signing_key.serialize_pem(),
            der: issued.cert.der().clone(),
        }
    }

    /// One handshake over an in-memory pipe against [`acceptor`], answering the key-exchange group each side settled on.
    async fn handshake(client_provider: CryptoProvider) -> (NamedGroup, NamedGroup) {
        let issued = issue();
        let slot = Arc::new(CertificateSlot::default());
        slot.replace(&issued.chain, &issued.key).unwrap();
        let mut roots = RootCertStore::empty();
        roots.add(issued.der).unwrap();
        let client = ClientConfig::builder_with_provider(Arc::new(client_provider))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_root_certificates(roots)
            .with_no_client_auth();
        let (near, far) = tokio::io::duplex(64 * 1024);
        let server = tokio::spawn(async move { acceptor(slot).accept(far).await.unwrap() });
        let name = ServerName::try_from("localhost").unwrap();
        let client = TlsConnector::from(Arc::new(client))
            .connect(name, near)
            .await
            .unwrap();
        let server = server.await.unwrap();
        let group = |kx: Option<&'static dyn rustls::crypto::SupportedKxGroup>| kx.unwrap().name();
        (
            group(client.get_ref().1.negotiated_key_exchange_group()),
            group(server.get_ref().1.negotiated_key_exchange_group()),
        )
    }

    // Harvest-now-decrypt-later: a classical ECDHE handshake recorded today falls to a future quantum computer, so the
    // hybrid group must lead the list a client offers and the one a server prefers, not merely be present in it.
    #[test]
    fn the_provider_offers_the_hybrid_post_quantum_group_first() {
        let groups: Vec<NamedGroup> = provider().kx_groups.iter().map(|kx| kx.name()).collect();
        assert_eq!(groups.first(), Some(&NamedGroup::X25519MLKEM768));
        assert!(groups.contains(&NamedGroup::X25519), "{groups:?}");
    }

    #[tokio::test]
    async fn a_handshake_between_two_ends_settles_on_x25519mlkem768() {
        let (client, server) = handshake(aws_lc_rs::default_provider()).await;
        assert_eq!(client, NamedGroup::X25519MLKEM768);
        assert_eq!(server, NamedGroup::X25519MLKEM768);
    }

    // A client without ML-KEM (an older browser, a classical library) still connects, on plain X25519.
    #[tokio::test]
    async fn a_client_offering_only_x25519_still_connects() {
        let classical = CryptoProvider {
            kx_groups: vec![aws_lc_rs::kx_group::X25519],
            ..aws_lc_rs::default_provider()
        };
        let (client, server) = handshake(classical).await;
        assert_eq!(client, NamedGroup::X25519);
        assert_eq!(server, NamedGroup::X25519);
    }

    fn held(slot: &CertificateSlot) -> Option<Arc<CertifiedKey>> {
        slot.0.read().unwrap().clone()
    }

    // netd once accepted any pair that parsed, so a renewal whose key did not belong to its certificate replaced a
    // working certificate with one every handshake failed on.
    #[test]
    fn a_key_that_is_not_the_certificates_is_refused_and_the_held_one_kept() {
        let slot = CertificateSlot::default();
        let first = issue();
        let second = issue();
        slot.replace(&first.chain, &first.key).unwrap();
        let before = held(&slot).unwrap();

        let error = slot.replace(&second.chain, &first.key).unwrap_err();

        assert_eq!(
            error.to_string(),
            "the private key is not the certificate's"
        );
        assert!(Arc::ptr_eq(&before, &held(&slot).unwrap()));
    }

    #[test]
    fn a_matching_pair_replaces_the_held_one() {
        let slot = CertificateSlot::default();
        let first = issue();
        let second = issue();
        slot.replace(&first.chain, &first.key).unwrap();
        let before = held(&slot).unwrap();

        slot.replace(&second.chain, &second.key).unwrap();

        assert!(!Arc::ptr_eq(&before, &held(&slot).unwrap()));
    }

    #[test]
    fn an_empty_chain_is_refused_and_clear_empties_the_slot() {
        let slot = CertificateSlot::default();
        let issued = issue();
        assert_eq!(
            slot.replace("", &issued.key).unwrap_err().to_string(),
            "the certificate PEM holds no certificate"
        );
        assert!(!slot.present());
        slot.replace(&issued.chain, &issued.key).unwrap();
        assert!(slot.present());
        slot.clear();
        assert!(!slot.present());
    }
}
