//! A stylesheet, picture or manifest a page names and may not read, fetched again for the script that looks at it (looks.rs). What it
//! gets a page can read in turn, so it is only ever what anybody could fetch: asked for with no cookie, answered as the kind
//! it was asked for as, and from the internet alone where the page is of the internet.

use super::super::address;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::redirect::{Attempt, Policy};
use serde::Deserialize;
use std::collections::VecDeque;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, ToSocketAddrs};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};
use tauri::Url;
use tokio::sync::Semaphore;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum What {
    Style,
    Picture,
    /// What a site says of itself as an app: its shortcuts, for the bar (bar.rs).
    Manifest,
    /// A page to be read as a document (reading.rs), which no page's script asks for.
    #[serde(skip)]
    Page,
}

impl What {
    fn limit(self) -> usize {
        match self {
            What::Style => 4 << 20,
            What::Picture => 8 << 20,
            What::Manifest => 256 << 10,
            What::Page => 4 << 20,
        }
    }

    fn accepts(self) -> &'static str {
        match self {
            What::Style => "text/css,*/*;q=0.1",
            What::Manifest => "application/manifest+json,application/json;q=0.9",
            What::Picture => "image/avif,image/webp,image/svg+xml,image/*,*/*;q=0.8",
            // Written for reading first, where its site has it so.
            What::Page => "text/markdown,text/html;q=0.9,application/xhtml+xml;q=0.8",
        }
    }

    fn is(self, kind: &str) -> bool {
        match self {
            What::Style => kind.starts_with("text/css"),
            What::Picture => kind.starts_with("image/"),
            What::Manifest => ["application/manifest+json", "application/json"]
                .iter()
                .any(|manifest| kind.starts_with(manifest)),
            What::Page => ["text/markdown", "text/html", "application/xhtml+xml"]
                .iter()
                .any(|page| kind.starts_with(page)),
        }
    }
}

/// A stylesheet's or a page's text, or a picture in base64, what its site calls it, and where it was in the end.
pub struct Found {
    pub url: Url,
    pub body: String,
    pub kind: String,
}

/// The stylesheets fetched last: a site's next page asks for the same ones.
static KEPT: Mutex<VecDeque<(Url, Instant, Arc<Found>)>> = Mutex::new(VecDeque::new());
const KEPT_BYTES: usize = 24 << 20;
const KEPT_FOR: Duration = Duration::from_secs(600);

static AT_ONCE: Semaphore = Semaphore::const_new(12);

/// `url` for the page at `page`; nothing where it is not what it was asked for as, or not for that page to have.
pub async fn fetched(what: What, url: &str, page: &str, private: bool) -> Option<Arc<Found>> {
    let (url, page) = (address::web(url)?, address::web(page)?);
    if let Some(kept) = (!private).then(|| kept(&url)).flatten() {
        return Some(kept);
    }
    let _turn = AT_ONCE.acquire().await.ok()?;
    let found = Arc::new(ask(what, url.clone(), &page).await?);
    if what == What::Style && !private {
        keep(url, found.clone());
    }
    Some(found)
}

fn kept(url: &Url) -> Option<Arc<Found>> {
    let kept = KEPT.lock().unwrap_or_else(PoisonError::into_inner);
    kept.iter()
        .find(|(of, at, _)| of == url && at.elapsed() < KEPT_FOR)
        .map(|(_, _, found)| found.clone())
}

fn keep(url: Url, found: Arc<Found>) {
    let mut kept = KEPT.lock().unwrap_or_else(PoisonError::into_inner);
    kept.retain(|(of, _, _)| *of != url);
    kept.push_back((url, Instant::now(), found));
    while kept
        .iter()
        .map(|(_, _, found)| found.body.len())
        .sum::<usize>()
        > KEPT_BYTES
    {
        kept.pop_front();
    }
}

async fn ask(what: What, url: Url, page: &Url) -> Option<Found> {
    // A page on this computer or its network (a site being made) may have what is beside it, on its own host.
    let own = page.host_str().map(str::to_ascii_lowercase);
    if !may_ask(&url, own.as_deref()) {
        return None;
    }
    crate::tls::install_provider();
    let on_way = own.clone();
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .redirect(Policy::custom(move |attempt: Attempt| {
            if attempt.previous().len() < 5 && may_ask(attempt.url(), on_way.as_deref()) {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .dns_resolver(Arc::new(Outside { own }))
        .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36")
        .build()
        .ok()?;
    let mut answer = client
        .get(url)
        .header(reqwest::header::ACCEPT, what.accepts())
        // Some answer only a page of theirs. Its site alone, as a browser tells another.
        .header(
            reqwest::header::REFERER,
            format!("{}/", page.origin().ascii_serialization()),
        )
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?;
    let kind = answer
        .headers()
        .get(reqwest::header::CONTENT_TYPE)?
        .to_str()
        .ok()?
        .to_ascii_lowercase();
    if !what.is(&kind) {
        return None;
    }
    let url = answer.url().clone();
    let mut bytes = Vec::new();
    while let Some(part) = answer.chunk().await.ok()? {
        bytes.extend_from_slice(&part);
        if bytes.len() > what.limit() {
            return None;
        }
    }
    let body = match what {
        What::Style | What::Manifest => String::from_utf8_lossy(&bytes).into_owned(),
        // One written another way is for the engine, which knows them all.
        What::Page => String::from_utf8(bytes).ok()?,
        What::Picture => {
            use base64::Engine;
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        }
    };
    Some(Found { url, body, kind })
}

/// Whether `url` may be asked at all: a web address that is not one of this computer's or its network's, but for the
/// page's `own` host. A name is looked at again once it is known what it stands for (`Outside`).
fn may_ask(url: &Url, own: Option<&str>) -> bool {
    if address::web(url.as_str()).is_none() {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    if own.is_some_and(|own| own.eq_ignore_ascii_case(host)) {
        return true;
    }
    match host
        .trim_matches(|c| c == '[' || c == ']')
        .parse::<IpAddr>()
    {
        Ok(ip) => is_outside(ip),
        Err(_) => true,
    }
}

/// An address of the internet's: not this computer's, and none of a network's own. Pure.
pub fn is_outside(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, ..] = ip.octets();
            !(ip.is_loopback()
                || ip.is_private()
                || ip.is_link_local()
                || ip.is_unspecified()
                || ip.is_broadcast()
                || ip.is_multicast()
                || a == 0
                // What a carrier, or a private network laid over the internet, gives its own.
                || (a == 100 && (64..128).contains(&b))
                || (a == 198 && (18..20).contains(&b))
                || a >= 240)
        }
        IpAddr::V6(ip) => {
            let [first, ..] = ip.segments();
            let within: Option<Ipv4Addr> = ip.to_ipv4_mapped();
            within.map_or(
                !(ip.is_loopback()
                    || ip.is_unspecified()
                    || ip.is_multicast()
                    || first & 0xfe00 == 0xfc00
                    || first & 0xffc0 == 0xfe80
                    // Other ways to write an IPv4 address.
                    || first == 0x2002
                    || (first == 0x64 && ip.segments()[1] == 0xff9b)),
                |ip| is_outside(IpAddr::V4(ip)),
            )
        }
    }
}

/// Finds what a name stands for, and nothing that is not the internet's: a name anybody can point at a router.
struct Outside {
    own: Option<String>,
}

impl Resolve for Outside {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        let any = self
            .own
            .as_deref()
            .is_some_and(|own| own.eq_ignore_ascii_case(&host));
        Box::pin(async move {
            let found = tauri::async_runtime::spawn_blocking(move || {
                (host.as_str(), 0)
                    .to_socket_addrs()
                    .map(|found| found.collect::<Vec<SocketAddr>>())
            })
            .await??;
            let kept: Vec<SocketAddr> = found
                .into_iter()
                .filter(|at| any || is_outside(at.ip()))
                .collect();
            if kept.is_empty() {
                return Err("Not an address of the internet's.".into());
            }
            Ok(Box::new(kept.into_iter()) as Addrs)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_of_this_computer_or_its_network_is_outside() {
        for inside in [
            "127.0.0.1",
            "10.1.2.3",
            "192.168.1.1",
            "172.16.0.9",
            "169.254.169.254",
            "100.100.1.1",
            "0.0.0.0",
            "224.0.0.1",
            "::1",
            "::ffff:192.168.1.1",
            "fd00::1",
            "fe80::1",
            "64:ff9b::7f00:1",
        ] {
            assert!(!is_outside(inside.parse().unwrap()), "{inside}");
        }
        for outside in ["1.1.1.1", "100.20.1.1", "2606:4700::1111"] {
            assert!(is_outside(outside.parse().unwrap()), "{outside}");
        }
    }

    #[test]
    fn a_page_of_the_internet_asks_the_internet_alone() {
        let may = |url: &str, own: Option<&str>| may_ask(&Url::parse(url).unwrap(), own);
        assert!(may("https://cdn.test/a.css", Some("site.test")));
        assert!(!may("http://192.168.1.1/a.css", Some("site.test")));
        assert!(!may("http://[::1]:8080/a.css", Some("site.test")));
        assert!(may("http://127.0.0.1:5173/a.css", Some("127.0.0.1")));
        assert!(!may("http://tauri.localhost/a.css", Some("site.test")));
    }

    #[test]
    fn only_what_was_asked_for_is_answered() {
        assert!(What::Style.is("text/css; charset=utf-8"));
        assert!(!What::Style.is("text/html"));
        assert!(!What::Style.is("application/json"));
        assert!(What::Page.is("text/markdown; charset=utf-8"));
        assert!(What::Page.is("text/html"));
        assert!(!What::Page.is("application/pdf"));
        assert!(serde_json::from_str::<What>(r#""page""#).is_err());
        assert!(What::Picture.is("image/svg+xml"));
        assert!(!What::Picture.is("text/css"));
    }
}
