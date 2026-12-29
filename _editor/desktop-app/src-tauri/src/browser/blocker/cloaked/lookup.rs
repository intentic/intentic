//! WHAT A NAME REALLY IS (cloaked.rs), asked of the system as every program asks it (`getaddrinfo`), and only where the
//! engine asks the same ones the same way:
//!
//! - not where it may go through a proxy, which is asked for a page by name and finds the name itself. What the engine reads
//!   of one is read here: the surroundings, GNOME's settings and KDE's. Any of them is enough, whichever desktop this is;
//! - not where a name server is one of the internet's. The engine knows many of those and asks them over HTTPS by itself,
//!   and this would say the same names in the open.
//!
//! It is read again for each name, since either changes while the app runs. On Intentic OS the engine is in a container
//! (engine/container.rs) with the network, `resolv.conf` and `hosts` of the system, which are the app's own.

use crate::browser::looks::fetched::is_outside;
use gtk::{gio, glib};
use std::ffi::{CStr, CString};
use std::path::Path;

/// What `host` is called by the name servers, at the end of whatever they say on the way; none where nobody says, or is to be
/// asked. Takes as long as they do.
pub fn really(host: &str) -> Option<String> {
    let is_asked = !has_proxy() && is_near(&std::fs::read_to_string(NAME_SERVERS).ok()?);
    is_asked.then(|| canonical(host)).flatten()
}

const NAME_SERVERS: &str = "/etc/resolv.conf";

/// Whether every name server of `conf` is this computer's or its network's. Pure.
fn is_near(conf: &str) -> bool {
    conf.lines()
        .filter_map(|line| line.strip_prefix("nameserver"))
        .all(|at| {
            // `fe80::1%eth0`: by which way out.
            let at = at.trim().split('%').next().unwrap_or_default();
            at.parse().is_ok_and(|ip| !is_outside(ip))
        })
}

/* A PROXY. */

fn has_proxy() -> bool {
    std::env::vars_os()
        .any(|(name, value)| !value.is_empty() && name.to_str().is_some_and(names_a_proxy))
        || gnome_has_one()
        || kde_has_one()
}

/// Whether what `name` holds in a program's surroundings is a proxy. Pure.
fn names_a_proxy(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    ["http", "https", "all", "auto", "socks"]
        .iter()
        .any(|of| name.strip_prefix(of) == Some("_proxy"))
        || name == "socks_server"
}

fn gnome_has_one() -> bool {
    let found = gio::SettingsSchemaSource::default()
        .and_then(|all| all.lookup("org.gnome.system.proxy", true))
        .filter(|schema| schema.has_key("mode"));
    found.is_some_and(|schema| {
        use gio::prelude::SettingsExt;
        let settings = gio::Settings::new_full(&schema, None::<&gio::SettingsBackend>, None);
        settings.string("mode") != "none"
    })
}

fn kde_has_one() -> bool {
    let mut folders = glib::system_config_dirs();
    folders.push(glib::user_config_dir());
    folders.iter().any(|folder| {
        let said = std::fs::read_to_string(Path::new(folder).join("kioslaverc"));
        said.is_ok_and(|said| is_kdes_on(&said))
    })
}

/// Whether KDE's `kioslaverc` says to use one, of whatever kind. Pure.
fn is_kdes_on(said: &str) -> bool {
    said.lines().any(|line| {
        let kind = line
            .split_once('=')
            .filter(|(key, _)| key.trim() == "ProxyType");
        kind.is_some_and(|(_, kind)| kind.trim() != "0")
    })
}

/* THE SYSTEM. */

fn canonical(host: &str) -> Option<String> {
    let host = CString::new(host).ok()?;
    // SAFETY: numbers and null pointers, for which all zeroes is what "nothing said" is.
    let mut hints: libc::addrinfo = unsafe { std::mem::zeroed() };
    hints.ai_flags = libc::AI_CANONNAME;
    // One of each address, not one for each way to talk to it.
    hints.ai_socktype = libc::SOCK_STREAM;
    let mut found = std::ptr::null_mut();
    // SAFETY: the name ends in a zero, the hints live through the call, and `found` is written only where it answers 0.
    let failed = unsafe { libc::getaddrinfo(host.as_ptr(), std::ptr::null(), &hints, &mut found) };
    if failed != 0 {
        return None;
    }
    // SAFETY: it answered 0, so `found` is its first entry, which holds the name or null, and is let go of once, after the
    // name was copied out of it.
    unsafe {
        let name = (*found).ai_canonname;
        let name = (!name.is_null()).then(|| CStr::from_ptr(name).to_string_lossy().into_owned());
        libc::freeaddrinfo(found);
        name
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_asked_of_this_network_alone() {
        assert!(is_near("nameserver 127.0.0.53\noptions edns0 trust-ad\n"));
        assert!(is_near(
            "search lan\nnameserver 192.168.1.1\nnameserver fe80::1%eth0\n"
        ));
        assert!(is_near("# nothing: this computer's own\n"));
        assert!(!is_near("nameserver 192.168.1.1\nnameserver 8.8.8.8\n"));
        assert!(!is_near("nameserver\t2606:4700:4700::1111\n"));
        assert!(!is_near("nameserver what\n"));
    }

    #[test]
    fn a_proxy_is_known_by_what_programs_are_told_of_it() {
        for one in [
            "http_proxy",
            "HTTPS_PROXY",
            "all_proxy",
            "auto_proxy",
            "SOCKS_SERVER",
        ] {
            assert!(names_a_proxy(one), "{one}");
        }
        for other in ["no_proxy", "PATH", "MY_HTTP_PROXY"] {
            assert!(!names_a_proxy(other), "{other}");
        }
        assert!(is_kdes_on("[Proxy Settings]\nProxyType=2\n"));
        assert!(!is_kdes_on("[Proxy Settings]\nProxyType=0\nReversed=1\n"));
        assert!(!is_kdes_on("[$Version]\nupdate_info=1\n"));
    }

    #[test]
    fn the_system_is_asked_and_says_the_name_it_has() {
        assert_eq!(canonical("localhost").as_deref(), Some("localhost"));
        assert_eq!(canonical("no\0name"), None);
    }
}
