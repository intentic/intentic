//! A sandbox reached at a domain of its own: the platform's list says whose it is, a browser is shown that domain's
//! certificate, and the sandbox's own listener hears the Host the browser asked for.

mod support;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use http::{Response, StatusCode, header};
use intentic_ingress::body;
use intentic_ingress::edge::EdgeOptions;
use intentic_ingress::own_domains::{self, Certificates, DOMAINS_PATH, OwnDomains, Source};
use intentic_ingress::serve::{self, Listening};
use intentic_ingress::tls::{self, CertificateSlot};
use rustls::pki_types::{CertificateDer, ServerName};
use tokio::net::{TcpListener, TcpStream};
use tokio_rustls::TlsConnector;

use support::{
    Keys, OTHER_ID, SANDBOX_ID, ZONE, daemon_host, dial, get, lone, serving, start, upgrade,
    wait_for,
};

const TOKEN: &str = "edge-platform-token";
const DOMAIN: &str = "dev.acme.test";

struct Issued {
    chain: String,
    key: String,
    der: CertificateDer<'static>,
}

fn issue(domain: &str) -> Issued {
    let issued =
        rcgen::generate_simple_self_signed(vec![domain.to_owned(), format!("*.{domain}")]).unwrap();
    Issued {
        chain: issued.cert.pem(),
        key: issued.signing_key.serialize_pem(),
        der: issued.cert.der().clone(),
    }
}

/// A platform listing own domains: what it lists now with its version, and the `If-None-Match` of every ask.
struct Platform {
    url: String,
    listing: Arc<Mutex<(String, String)>>,
    asked: Arc<Mutex<Vec<Option<String>>>>,
    _listening: Listening,
}

fn list(version: &str, domains: &[(&str, &str, &Issued)]) -> (String, String) {
    let domains: Vec<_> = domains
        .iter()
        .map(|(domain, id, issued)| {
            serde_json::json!({ "domain": domain, "sandboxId": id, "certificate": issued.chain, "privateKey": issued.key })
        })
        .collect();
    (
        format!("\"{version}\""),
        serde_json::json!({ "domains": domains }).to_string(),
    )
}

async fn platform(listing: (String, String)) -> Platform {
    let listing = Arc::new(Mutex::new(listing));
    let asked: Arc<Mutex<Vec<Option<String>>>> = Arc::default();
    let (answering, recording) = (listing.clone(), asked.clone());
    let listening = serve::listen("127.0.0.1:0", move |request, _| {
        let (version, body) = answering.lock().unwrap().clone();
        let header_of = |name| {
            request
                .headers()
                .get(name)
                .and_then(|value| value.to_str().ok())
                .map(str::to_owned)
        };
        assert_eq!(request.uri().path(), DOMAINS_PATH);
        assert_eq!(
            header_of(header::AUTHORIZATION).as_deref(),
            Some(format!("Bearer {TOKEN}").as_str())
        );
        let held = header_of(header::IF_NONE_MATCH);
        recording.lock().unwrap().push(held.clone());
        async move {
            let unchanged = held.as_deref() == Some(version.as_str());
            Response::builder()
                .status(if unchanged {
                    StatusCode::NOT_MODIFIED
                } else {
                    StatusCode::OK
                })
                .header(header::ETAG, version)
                .body(if unchanged {
                    body::empty()
                } else {
                    body::full(body)
                })
                .unwrap()
        }
    })
    .await
    .unwrap();
    Platform {
        url: format!("http://127.0.0.1:{}", listening.address.port()),
        listing,
        asked,
        _listening: listening,
    }
}

fn kept_from(platform: &Platform) -> Arc<OwnDomains> {
    let domains = Arc::new(OwnDomains::default());
    own_domains::keep(
        domains.clone(),
        Source {
            url: platform.url.clone(),
            token: TOKEN.to_owned(),
            cache: None,
            every: Duration::from_millis(20),
        },
    );
    domains
}

#[tokio::test]
async fn names_under_an_own_domain_reach_its_sandbox_with_the_host_they_were_asked_by() {
    let keys = Keys::default();
    let platform = platform(list("one", &[(DOMAIN, SANDBOX_ID, &issue(DOMAIN))])).await;
    let domains = kept_from(&platform);
    let running = start(EdgeOptions {
        own_domains: domains.clone(),
        ..lone(&keys)
    })
    .await;
    let _sandbox = dial(running.port, &keys.grant(SANDBOX_ID), serving("mine"))
        .await
        .unwrap();
    let _other = dial(running.port, &keys.grant(OTHER_ID), serving("other"))
        .await
        .unwrap();
    wait_for("both tunnels and the list", || {
        running.edge.registry().size() == 2 && domains.len() == 1
    })
    .await;

    for host in [
        DOMAIN,
        "web.dev.acme.test",
        "port-1a2b3c4d5e6f.dev.acme.test",
    ] {
        let answer = get(running.port, host, "/x").await;
        assert_eq!(answer.status, 200, "{host}");
        assert_eq!(answer.body, format!("mine {host}/x"));
    }
    // Another sandbox's id in a label under this domain is still this domain's sandbox.
    let host = format!("preview-web-{OTHER_ID}.{DOMAIN}");
    assert_eq!(
        get(running.port, &host, "/").await.body,
        format!("mine {host}/")
    );
    // The minted names go on working, and an upgrade is routed as a request is.
    let minted = daemon_host(SANDBOX_ID);
    assert_eq!(
        get(running.port, &minted, "/").await.body,
        format!("mine {minted}/")
    );
    let (head, _) = upgrade(running.port, "web.dev.acme.test", "/ws", "websocket").await;
    assert!(head.starts_with("HTTP/1.1 101"), "{head}");

    // Moved to the other sandbox, then gone: each reaches the edge on its next ask.
    *platform.listing.lock().unwrap() = list("two", &[(DOMAIN, OTHER_ID, &issue(DOMAIN))]);
    wait_for("the move to be heard", || {
        domains.canonical(DOMAIN).as_deref() == Some("sandbox-0123456789ab.dev.acme.test")
    })
    .await;
    assert_eq!(
        get(running.port, DOMAIN, "/").await.body,
        format!("other {DOMAIN}/")
    );
    *platform.listing.lock().unwrap() = list("three", &[]);
    wait_for("the removal to be heard", || domains.is_empty()).await;
    assert_eq!(get(running.port, DOMAIN, "/").await.status, 404);

    let asked = platform.asked.lock().unwrap().clone();
    assert_eq!(asked.first(), Some(&None));
    assert!(asked.contains(&Some("\"one\"".to_owned())), "{asked:?}");
}

// The certificate a handshake for `name` is answered with.
async fn shown(port: u16, name: &str, trusted: &[&Issued]) -> CertificateDer<'static> {
    let mut roots = rustls::RootCertStore::empty();
    for issued in trusted {
        roots.add(issued.der.clone()).unwrap();
    }
    let config = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::aws_lc_rs::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .unwrap()
    .with_root_certificates(roots)
    .with_no_client_auth();
    let stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let tls = TlsConnector::from(Arc::new(config))
        .connect(ServerName::try_from(name.to_owned()).unwrap(), stream)
        .await
        .unwrap();
    tls.get_ref().1.peer_certificates().unwrap()[0]
        .clone()
        .into_owned()
}

#[tokio::test]
async fn a_browser_is_shown_the_domains_own_certificate_and_the_wildcard_for_every_other_name() {
    let keys = Keys::default();
    let (wildcard, own) = (issue(ZONE), issue(DOMAIN));
    let trusted = [&wildcard, &own];
    let slot = Arc::new(CertificateSlot::default());
    slot.replace(&wildcard.chain, &wildcard.key).unwrap();
    let platform = platform(list("one", &[(DOMAIN, SANDBOX_ID, &own)])).await;
    let domains = kept_from(&platform);
    wait_for("the list", || domains.len() == 1).await;
    let running = start(lone(&keys)).await;
    let edge = running.edge.clone();
    let secure = serve::serve_tls_on(
        TcpListener::bind("127.0.0.1:0").await.unwrap(),
        tls::acceptor(Arc::new(Certificates {
            wildcard: slot,
            own: domains,
        })),
        false,
        move |request, remote| edge.clone().handle(request.map(body::incoming), remote),
    )
    .unwrap();
    let port = secure.address.port();

    assert_eq!(shown(port, DOMAIN, &trusted).await, own.der);
    assert_eq!(shown(port, "web.dev.acme.test", &trusted).await, own.der);
    assert_eq!(
        shown(port, &daemon_host(SANDBOX_ID), &trusted).await,
        wildcard.der
    );
}
