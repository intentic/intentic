//! A PINNED TAB KEEPS TO WHAT IT WAS PINNED FOR (2026-12-29): a link in it that leads to another site opens beside it, and it
//! comes back on the address it was pinned at, wherever it was as the browser ended (`Tab::home`). Where a site sends it by
//! itself it goes, for that is how a site signs somebody in, and so does whatever is typed in the address bar.
//!
//! A site is all of what somebody can register a name for, `mail.example.com` and `example.com` alike, which the public
//! suffix list says.

use super::Browser;
use tauri::{AppHandle, Manager, Url};

/// The site `address` is of; none for what is no website. Pure.
fn site_of(address: &str) -> Option<String> {
    let url = Url::parse(address).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url.host_str()?;
    let is_name = url.domain().is_some();
    let name = is_name
        .then(|| addr::parse_domain_name(host).ok()?.root())
        .flatten();
    Some(name.unwrap_or(host).to_string())
}

/// Whether `one` and `other` are of one site. Pure.
pub(super) fn is_one(one: &str, other: &str) -> bool {
    site_of(one).is_some_and(|site| site_of(other) == Some(site))
}

/// Whether a link to `to` leads out of a tab pinned on `from`. One that says where to come back to, as a sign-in does, is
/// followed there. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
fn leads_out(from: &str, to: &str) -> bool {
    let (Some(from), Some(other)) = (site_of(from), site_of(to)) else {
        return false;
    };
    let comes_back = to
        .split_once('?')
        .is_some_and(|(_, asked)| asked.contains(&from));
    from != other && !comes_back
}

/// Whether tab `id` is pinned, and a link to `to` pressed in its page is to open beside it.
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn leaves(app: &AppHandle, id: u32, to: &str) -> bool {
    let from = app.state::<Browser>().with_host_of(id, |_, host| {
        let tab = host.tabs.get(id).filter(|tab| tab.pinned)?;
        Some(tab.url.clone())
    });
    from.flatten().is_some_and(|from| leads_out(&from, to))
}

/// Tells our engine what tab `id`'s page is held on as it stands, which hears of a pressed link before it is followed. The
/// system's engine on Windows asks ([`leaves`]).
#[cfg_attr(not(target_os = "linux"), allow(unused_variables))]
pub(super) fn hold(app: &AppHandle, id: u32) {
    #[cfg(target_os = "linux")]
    {
        let browser = app.state::<Browser>();
        let site = browser.with_host_of(id, |_, host| {
            let tab = host.tabs.get(id).filter(|tab| tab.is_site())?;
            Some(tab.pinned.then(|| site_of(&tab.url)).flatten())
        });
        if let Some(site) = site.flatten() {
            super::engine::hold(app, id, site);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_site_is_all_that_goes_by_one_registered_name() {
        let site = |address: &str| site_of(address);
        for of in [
            "https://mail.example.co.uk/inbox",
            "http://example.co.uk:8080/",
        ] {
            assert_eq!(site(of).as_deref(), Some("example.co.uk"));
        }
        // Each of these is somebody else's.
        assert_eq!(
            site("https://ada.github.io/").as_deref(),
            Some("ada.github.io")
        );
        assert_eq!(site("http://localhost:3000/").as_deref(), Some("localhost"));
        assert_eq!(
            site("http://192.168.1.20/").as_deref(),
            Some("192.168.1.20")
        );
        assert_eq!(site("http://[::1]:80/").as_deref(), Some("[::1]"));
        assert_eq!((site("file:///a.pdf"), site("about:blank")), (None, None));
    }

    #[test]
    fn a_link_to_another_site_leads_out_and_a_sign_in_does_not() {
        let from = "https://mail.example.com/inbox";
        assert!(leads_out(from, "https://news.test/today"));
        assert!(!leads_out(from, "https://calendar.example.com/"));
        assert!(!leads_out(
            from,
            "https://id.test/oauth?redirect_uri=https%3A%2F%2Fmail.example.com%2Fdone"
        ));
        assert!(!leads_out(from, "mailto:ada@news.test"));
        assert!(!leads_out("", "https://news.test/"));
    }
}
