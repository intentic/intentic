//! Which addresses a tab may show, and where the rest go. Pure.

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

/// Where a navigation inside a tab goes. `about`, `blob` and `data` are what pages load in themselves and their frames.
pub fn goes(url: &Url) -> Goes {
    match url.scheme() {
        "http" | "https" if own(url) => Goes::Refused,
        "http" | "https" | "about" | "blob" | "data" => Goes::Here,
        "intentic" => Goes::App,
        "mailto" | "tel" => Goes::System,
        _ => Goes::Refused,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
