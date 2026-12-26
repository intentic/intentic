//! Which addresses a tab may show, and where the rest go. Pure.

use std::path::PathBuf;
use tauri::Url;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Goes {
    /// The tab loads it.
    Here,
    /// An `intentic://` link a page raised: the app's, as one from any browser is.
    App,
    /// A mail draft or a call: the system's program for it.
    System,
    Refused,
}

/// The hosts Tauri serves the app's own bundle and commands at on Windows. No web page is ever at one, and a tab is a
/// page the app trusts with nothing, so none may stand on the app's own origin.
const OWN_HOSTS: [&str; 3] = ["tauri.localhost", "ipc.localhost", "asset.localhost"];

fn own(url: &Url) -> bool {
    url.host_str().is_some_and(|host| {
        let host = host.trim_end_matches('.');
        OWN_HOSTS.iter().any(|own| host.eq_ignore_ascii_case(own))
    })
}

/// An address the person or the system asks for: a web page, and nothing on the app's own hosts.
pub fn web(address: &str) -> Option<Url> {
    let url = Url::parse(address).ok()?;
    (matches!(url.scheme(), "http" | "https") && url.has_host() && !own(&url)).then_some(url)
}

/// The scheme an extension's own pages are at (extensions.rs). The engine lets no web page go to one it was not offered.
pub const EXTENSION: &str = "chrome-extension";

/// What the address of a tab begins with that a window stands in (tabs.rs `Program`), and no page.
pub const WINDOW: &str = "intentic-window:";

/// An address a tab may be on: a web page, or one of an extension's own, its settings most often.
pub fn page(address: &str) -> Option<Url> {
    web(address).or_else(|| {
        Url::parse(address)
            .ok()
            .filter(|url| url.scheme() == EXTENSION && url.has_host())
    })
}

/// The file or folder of this computer a tab shows (documents.rs): only what the person dropped, or typed, ever opens one.
pub fn file(address: &str) -> Option<PathBuf> {
    Url::parse(address)
        .ok()
        .filter(|url| url.scheme() == "file")?
        .to_file_path()
        .ok()
}

/// An address the person asks for by hand.
pub fn asked(address: &str) -> Option<Url> {
    page(address).or_else(|| Url::from_file_path(file(address)?).ok())
}

/// The site a web page is on, as its own `location.origin` says it: what a person allows things to. None for what is not a
/// web page.
pub fn origin(address: &str) -> Option<String> {
    web(address).map(|url| url.origin().ascii_serialization())
}

/// Where a navigation inside a tab goes. `about`, `blob` and `data` are what pages load in themselves and their frames.
pub fn goes(url: &Url) -> Goes {
    match url.scheme() {
        "http" | "https" if own(url) => Goes::Refused,
        "http" | "https" | "about" | "blob" | "data" | EXTENSION => Goes::Here,
        "intentic" => Goes::App,
        "mailto" | "tel" => Goes::System,
        _ => Goes::Refused,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_site_is_its_origin_and_only_a_web_page_has_one() {
        assert_eq!(
            origin("https://meet.test/room?id=1").as_deref(),
            Some("https://meet.test")
        );
        assert_eq!(
            origin("http://localhost:5173/a").as_deref(),
            Some("http://localhost:5173")
        );
        assert_eq!(origin("about:blank"), None);
    }

    #[test]
    fn only_web_pages_can_be_asked_for() {
        assert!(web("https://example.test/a?b#c").is_some());
        assert!(web("http://localhost:5173/").is_some());
        for address in [
            "",
            "example.test",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "intentic://shell",
            "data:text/html,x",
            "tauri://localhost/",
            "http://tauri.localhost/files/local",
            "https://IPC.localhost./x",
        ] {
            assert_eq!(web(address), None, "{address}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_file_is_opened_by_hand_and_by_no_page() {
        let scan = "file:///home/me/A%20scan%231.pdf";
        assert_eq!(file(scan), Some(PathBuf::from("/home/me/A scan#1.pdf")));
        assert_eq!(asked(scan).as_ref().map(Url::as_str), Some(scan));
        assert_eq!((page(scan), web(scan), origin(scan)), (None, None, None));
        assert_eq!(file("https://a.test/x.pdf"), None);
        assert_eq!(asked("ms-msdt:/id"), None);
    }

    #[test]
    fn a_page_never_lands_on_the_apps_own_origin_or_the_disk() {
        let to = |address: &str| goes(&Url::parse(address).unwrap());
        assert_eq!(to("https://example.test/"), Goes::Here);
        assert_eq!(to("about:srcdoc"), Goes::Here);
        assert_eq!(to("http://tauri.localhost/"), Goes::Refused);
        assert_eq!(to("tauri://localhost/"), Goes::Refused);
        assert_eq!(to("file:///home/me/.ssh/id_ed25519"), Goes::Refused);
        assert_eq!(to("ms-msdt:/id"), Goes::Refused);
        assert_eq!(to("intentic://home"), Goes::App);
        assert_eq!(to("mailto:a@example.test"), Goes::System);
    }
}
