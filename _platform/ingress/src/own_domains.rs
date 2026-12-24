//! The domains sandboxes have of their own (2026-12-24): which sandbox `dev.acme.com` and the names under it reach, and
//! the certificate each is served with. A minted name carries its sandbox's id, so ownership there is a parse and never
//! a registry. An own domain carries none, so it is the one address this edge looks up. The platform, which checked the
//! domain and ordered its certificate, lists them all (`GET /api/ingress/domains` under the platform token). Each edge
//! machine asks every [`REFRESH`], answered 304 while nothing changed, and holds the list in memory.
//!
//! The list is also kept on disk beside the wildcard certificate, for the same reason: an edge that restarts while the
//! api is down still serves the domains it last knew. A failed ask keeps what is held, and a platform from before the
//! route (404) is asked again rarely and never warned about.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use anyhow::Context;
use http::{Request, StatusCode, header};
use http_body_util::{BodyExt, Empty, Limited};
use relay::tls::certified;
use rustls::server::{ClientHello, ResolvesServerCert};
use rustls::sign::CertifiedKey;
use serde::{Deserialize, Serialize};
use tokio::task::JoinHandle;
use tunnel::{OwnDomain, host_name};

use crate::certificate::write_privately;
use crate::platform::{self, PlatformClient};
use crate::tls::CertificateSlot;

/// The route the edge asks, as api-contract's `PLATFORM_INGRESS.edgeDomains` declares it.
pub const DOMAINS_PATH: &str = "/api/ingress/domains";

// How long a domain just attached, moved or removed may take to be known here.
pub const REFRESH: Duration = Duration::from_secs(30);

// A platform from before the route answers 404; it is not asked again for this long.
const UNSERVED_FOR: Duration = Duration::from_secs(600);

const PATIENCE: Duration = Duration::from_secs(20);

// A chain and a key are about 6 kB, so this is some ten thousand domains.
const MAX_ANSWER: usize = 64 * 1024 * 1024;

/// One domain as the platform lists it.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Listed {
    pub domain: String,
    pub sandbox_id: String,
    pub certificate: String,
    pub private_key: String,
}

#[derive(Deserialize)]
struct Answer {
    domains: Vec<Listed>,
}

struct Attached {
    own: OwnDomain,
    certificate: Arc<CertifiedKey>,
}

/// Every own domain this edge serves, by its name.
#[derive(Default)]
pub struct OwnDomains(RwLock<HashMap<String, Attached>>);

impl OwnDomains {
    /// Takes the platform's whole list in place of the one held. A domain whose certificate does not load is left out
    /// and said, and the rest still stand.
    pub fn replace(&self, listed: &[Listed]) {
        let mut domains = HashMap::with_capacity(listed.len());
        for one in listed {
            match certified(&one.certificate, &one.private_key) {
                Ok(certificate) => {
                    let own = OwnDomain {
                        domain: host_name(&one.domain),
                        sandbox_id: one.sandbox_id.clone(),
                    };
                    domains.insert(own.domain.clone(), Attached { own, certificate });
                }
                Err(error) => tracing::error!(
                    domain = %one.domain,
                    error = format!("{error:#}"),
                    "an own domain's certificate does not load; not serving it"
                ),
            }
        }
        *self.0.write().expect("the own domains are never poisoned") = domains;
    }

    pub fn len(&self) -> usize {
        self.0
            .read()
            .expect("the own domains are never poisoned")
            .len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// The minted name a host under an own domain stands for, whose id says which sandbox; `None` for any other host.
    pub fn canonical(&self, host: &str) -> Option<String> {
        self.find(&host_name(host), |attached| attached.own.canonical(host))
            .flatten()
    }

    fn certificate(&self, name: &str) -> Option<Arc<CertifiedKey>> {
        self.find(&host_name(name), |attached| attached.certificate.clone())
    }

    // The domain itself before the one it is a name under: `dev.acme.com` may be one sandbox's and `acme.com` another's.
    fn find<T>(&self, name: &str, read: impl Fn(&Attached) -> T) -> Option<T> {
        let domains = self.0.read().expect("the own domains are never poisoned");
        let attached = domains.get(name).or_else(|| {
            name.split_once('.')
                .and_then(|(_, parent)| domains.get(parent))
        })?;
        Some(read(attached))
    }
}

/// The certificate a handshake is answered with: an own domain's when it asks for a name under one, else the wildcard.
pub struct Certificates {
    pub wildcard: Arc<CertificateSlot>,
    pub own: Arc<OwnDomains>,
}

impl std::fmt::Debug for Certificates {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("Certificates")
            .field("wildcard", &self.wildcard)
            .field("own", &self.own.len())
            .finish()
    }
}

impl ResolvesServerCert for Certificates {
    fn resolve(&self, hello: ClientHello<'_>) -> Option<Arc<CertifiedKey>> {
        hello
            .server_name()
            .and_then(|name| self.own.certificate(name))
            .or_else(|| self.wildcard.resolve(hello))
    }
}

/// The platform the list comes from and the file it is kept in between restarts (`None` keeps it in memory only).
pub struct Source {
    pub url: String,
    pub token: String,
    pub cache: Option<PathBuf>,
    /// How often it is asked: [`REFRESH`], but for a suite.
    pub every: Duration,
}

/// Fills the list from disk before this returns, then asks the platform for it now and every `source.every`, for the
/// process's life.
pub fn keep(domains: Arc<OwnDomains>, source: Source) -> JoinHandle<()> {
    restore(&domains, &source);
    tokio::spawn(async move {
        let client = platform::client();
        let mut version = None;
        // allow(product-polling): the platform holds no connection to an edge to say it on; an unchanged list answers 304.
        loop {
            let wait = match ask(&source, &client, version.as_deref()).await {
                Ok(Heard::Unchanged) => source.every,
                Ok(Heard::Unserved) => {
                    tracing::debug!("the platform lists no own domains yet");
                    UNSERVED_FOR
                }
                Ok(Heard::Listed {
                    listed,
                    version: at,
                }) => {
                    domains.replace(&listed);
                    tracing::info!(domains = domains.len(), "the own domains changed");
                    version = at;
                    store(&source, listed).await;
                    source.every
                }
                Err(error) => {
                    tracing::warn!(
                        error = format!("{error:#}"),
                        "the own domains could not be read; keeping the ones held"
                    );
                    source.every
                }
            };
            tokio::time::sleep(wait).await;
        }
    })
}

enum Heard {
    Unchanged,
    Unserved,
    Listed {
        listed: Vec<Listed>,
        version: Option<String>,
    },
}

async fn ask(
    source: &Source,
    client: &PlatformClient,
    version: Option<&str>,
) -> anyhow::Result<Heard> {
    let mut request = Request::get(format!(
        "{}{DOMAINS_PATH}",
        source.url.trim_end_matches('/')
    ))
    .header(header::AUTHORIZATION, format!("Bearer {}", source.token));
    if let Some(version) = version {
        request = request.header(header::IF_NONE_MATCH, version);
    }
    let answer =
        tokio::time::timeout(PATIENCE, client.request(request.body(Empty::new())?)).await??;
    match answer.status() {
        StatusCode::NOT_MODIFIED => return Ok(Heard::Unchanged),
        StatusCode::NOT_FOUND => return Ok(Heard::Unserved),
        status if !status.is_success() => anyhow::bail!("the platform answered {status}"),
        _ => {}
    }
    let version = answer
        .headers()
        .get(header::ETAG)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let body = tokio::time::timeout(
        PATIENCE,
        Limited::new(answer.into_body(), MAX_ANSWER).collect(),
    )
    .await?
    .map_err(|error| anyhow::anyhow!("reading the own domains: {error}"))?
    .to_bytes();
    let answer: Answer = serde_json::from_slice(&body)?;
    Ok(Heard::Listed {
        listed: answer.domains,
        version,
    })
}

/// The format a kept list is written in; a file in any other is passed over.
const KEPT_VERSION: u32 = 1;

// The list and the api it came from: a file another platform's edge left is not this edge's.
#[derive(Serialize, Deserialize)]
struct Kept {
    version: u32,
    source: String,
    domains: Vec<Listed>,
}

fn restore(domains: &OwnDomains, source: &Source) {
    let Some(path) = &source.cache else {
        return;
    };
    let read = || -> anyhow::Result<Option<Kept>> {
        let bytes = match std::fs::read(path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error).context("reading the file"),
        };
        let kept: Kept = serde_json::from_slice(&bytes).context("the file is no kept list")?;
        Ok((kept.version == KEPT_VERSION && kept.source == source.url).then_some(kept))
    };
    match read() {
        Ok(Some(kept)) => {
            domains.replace(&kept.domains);
            tracing::info!(
                domains = domains.len(),
                "serving the own domains kept on disk until the platform answers"
            );
        }
        Ok(None) => {}
        Err(error) => tracing::warn!(
            file = %path.display(),
            error = format!("{error:#}"),
            "passing over the own domains kept on disk"
        ),
    }
}

// Written off the runtime's threads, whole or not at all, and readable by this process's user alone: it holds keys.
async fn store(source: &Source, domains: Vec<Listed>) {
    let Some(path) = source.cache.clone() else {
        return;
    };
    let kept = Kept {
        version: KEPT_VERSION,
        source: source.url.clone(),
        domains,
    };
    let written =
        tokio::task::spawn_blocking(move || write_privately(&path, &serde_json::to_vec(&kept)?))
            .await;
    if let Err(error) = written.map_err(anyhow::Error::from).and_then(|done| done) {
        tracing::warn!(
            error = format!("{error:#}"),
            "the own domains could not be kept on disk; a restart while the platform is down will serve none"
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listed(domain: &str, id: &str) -> Listed {
        let issued =
            rcgen::generate_simple_self_signed(vec![domain.to_owned(), format!("*.{domain}")])
                .unwrap();
        Listed {
            domain: domain.to_owned(),
            sandbox_id: id.to_owned(),
            certificate: issued.cert.pem(),
            private_key: issued.signing_key.serialize_pem(),
        }
    }

    #[test]
    fn a_domain_and_the_names_under_it_are_its_sandboxs_and_the_exact_domain_wins() {
        let domains = OwnDomains::default();
        domains.replace(&[
            listed("acme.test", "aaaaaaaaaaaa"),
            listed("dev.acme.test", "bbbbbbbbbbbb"),
        ]);
        let canonical = |host: &str| domains.canonical(host);
        assert_eq!(
            canonical("acme.test").as_deref(),
            Some("sandbox-aaaaaaaaaaaa.acme.test")
        );
        assert_eq!(
            canonical("shop.acme.test:443").as_deref(),
            Some("preview-shop-aaaaaaaaaaaa.acme.test")
        );
        assert_eq!(
            canonical("Dev.Acme.test").as_deref(),
            Some("sandbox-bbbbbbbbbbbb.dev.acme.test")
        );
        assert_eq!(
            canonical("web.dev.acme.test").as_deref(),
            Some("preview-web-bbbbbbbbbbbb.dev.acme.test")
        );
        assert_eq!(canonical("a.web.dev.acme.test"), None);
        assert_eq!(canonical("sandbox-aaaaaaaaaaaa.sbx.example.test"), None);
        assert_eq!(canonical("test"), None);
    }

    #[test]
    fn a_new_list_replaces_the_old_and_a_certificate_that_does_not_load_costs_only_its_own_domain()
    {
        let domains = OwnDomains::default();
        domains.replace(&[listed("acme.test", "aaaaaaaaaaaa")]);
        let broken = Listed {
            private_key: listed("else.test", "cccccccccccc").private_key,
            ..listed("broken.test", "cccccccccccc")
        };
        domains.replace(&[broken, listed("other.test", "bbbbbbbbbbbb")]);
        assert_eq!(domains.len(), 1);
        assert_eq!(domains.canonical("acme.test"), None);
        assert_eq!(domains.canonical("broken.test"), None);
        assert!(domains.canonical("other.test").is_some());
        assert!(domains.certificate("web.other.test").is_some());
        assert!(domains.certificate("acme.test").is_none());
    }

    #[tokio::test]
    async fn a_kept_list_is_served_after_a_restart_and_only_for_its_own_platform() {
        let directory =
            std::env::temp_dir().join(format!("intentic-own-domains-{}", std::process::id()));
        let source = |url: &str| Source {
            url: url.to_owned(),
            token: "token".to_owned(),
            cache: Some(directory.join("own-domains.json")),
            every: REFRESH,
        };
        store(
            &source("https://api.example.test"),
            vec![listed("acme.test", "aaaaaaaaaaaa")],
        )
        .await;

        let restarted = OwnDomains::default();
        restore(&restarted, &source("https://api.example.test"));
        assert!(restarted.canonical("web.acme.test").is_some());

        let other = OwnDomains::default();
        restore(&other, &source("https://other.example.test"));
        assert!(other.is_empty());
        std::fs::remove_dir_all(&directory).unwrap();
    }
}
