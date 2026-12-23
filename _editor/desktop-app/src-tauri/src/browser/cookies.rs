//! A SITE'S SIGN-IN IN THIS BROWSER, as the cookies it is: read for one reason, to go to a sandbox on the person's own yes
//! (send.rs). It is what the browser sends that site and never a neighbour's, the rule the browser extension holds itself
//! to (`_devices/webext`, tools/site-cookies.ts). Nothing here prints one, and a cookie has no way to be printed.
//!
//! The engines keep them, and answer on the thread that draws, like everything asked of a page (pages.rs).

use serde::Serialize;
use tauri::{Url, Webview};

/// One cookie, in the shape a sandbox takes it (the contract's schemas/webext.ts `WebExtCookieSchema`).
#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cookie {
    name: String,
    value: String,
    /// As the engine keeps it: with a leading dot where subdomains are sent it too.
    domain: String,
    path: String,
    http_only: bool,
    secure: bool,
    same_site: SameSite,
    /// Epoch seconds; none for one that ends with the browser.
    #[serde(skip_serializing_if = "Option::is_none")]
    expires: Option<i64>,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
enum SameSite {
    Strict,
    Lax,
    None,
}

/// The most a sandbox takes for one site (`WebExtSessionImportSchema`).
const MOST: usize = 300;

/// How long the engine may take to answer.
const READS: std::time::Duration = std::time::Duration::from_secs(10);

type Said = tokio::sync::oneshot::Sender<Vec<Cookie>>;

/// Whether the browser sends `cookie` to `url`'s host: the host's own, on whatever path, and those its parent domains share
/// with their subdomains. Never a subdomain's, never a sibling's, and a secure one over https alone. Pure.
fn sent_to(url: &Url, cookie: &Cookie) -> bool {
    let Some(host) = url.host_str().map(str::to_ascii_lowercase) else {
        return false;
    };
    let domain = cookie.domain.to_ascii_lowercase();
    let there = match domain.strip_prefix('.') {
        Some(shared) => {
            host == shared
                || host
                    .strip_suffix(shared)
                    .is_some_and(|rest| rest.ends_with('.'))
        }
        None => host == domain,
    };
    there && (url.scheme() == "https" || !cookie.secure)
}

/// The sign-in for the site at `url`, from the store the page `of` is kept in.
pub async fn of(page: &Webview, url: &Url) -> Result<Vec<Cookie>, String> {
    let (said, heard) = tokio::sync::oneshot::channel();
    native::all(page, said);
    let all = tokio::time::timeout(READS, heard)
        .await
        .ok()
        .and_then(Result::ok)
        .ok_or("The browser did not say what it keeps for that site.")?;
    let mut its: Vec<Cookie> = all
        .into_iter()
        .filter(|cookie| sent_to(url, cookie))
        .collect();
    its.truncate(MOST);
    Ok(its)
}

#[cfg(target_os = "linux")]
mod native {
    use super::*;
    use gtk::glib;
    use gtk::glib::translate::{FromGlibPtrContainer, ToGlibPtr};
    use webkit2gtk::{WebViewExt, WebsiteDataManagerExt};

    // The binding stops at WebKitGTK 2.40, and the call that lists every cookie came with 2.42. `cookies(uri)`, which it
    // does have, leaves out the site's cookies for its other paths (`/api`), and a sign-in may be one of those.
    unsafe extern "C" {
        fn webkit_cookie_manager_get_all_cookies(
            manager: *mut webkit2gtk::ffi::WebKitCookieManager,
            cancellable: *mut gtk::gio::ffi::GCancellable,
            then: gtk::gio::ffi::GAsyncReadyCallback,
            given: glib::ffi::gpointer,
        );
        fn webkit_cookie_manager_get_all_cookies_finish(
            manager: *mut webkit2gtk::ffi::WebKitCookieManager,
            result: *mut gtk::gio::ffi::GAsyncResult,
            error: *mut *mut glib::ffi::GError,
        ) -> *mut glib::ffi::GList;
    }

    unsafe extern "C" fn answered(
        manager: *mut glib::gobject_ffi::GObject,
        result: *mut gtk::gio::ffi::GAsyncResult,
        given: glib::ffi::gpointer,
    ) {
        let said = unsafe { Box::from_raw(given.cast::<Said>()) };
        let mut error = std::ptr::null_mut();
        let list = unsafe {
            webkit_cookie_manager_get_all_cookies_finish(manager.cast(), result, &mut error)
        };
        if !error.is_null() {
            unsafe { glib::ffi::g_error_free(error) };
            return;
        }
        let kept: Vec<soup::Cookie> = unsafe { FromGlibPtrContainer::from_glib_full(list) };
        let _ = said.send(kept.into_iter().filter_map(read).collect());
    }

    fn read(mut cookie: soup::Cookie) -> Option<Cookie> {
        Some(Cookie {
            name: cookie.name()?.into(),
            value: cookie.value()?.into(),
            domain: cookie.domain()?.into(),
            path: cookie.path()?.into(),
            http_only: cookie.is_http_only(),
            secure: cookie.is_secure(),
            same_site: match cookie.same_site_policy() {
                soup::SameSitePolicy::Strict => SameSite::Strict,
                soup::SameSitePolicy::None if cookie.is_secure() => SameSite::None,
                // Not said is Lax to a Chromium, which is where it goes.
                _ => SameSite::Lax,
            },
            expires: cookie.expires().map(|at| at.to_unix()),
        })
    }

    pub fn all(page: &Webview, said: Said) {
        let _ = page.with_webview(move |view| {
            let manager = view
                .inner()
                .website_data_manager()
                .and_then(|data| data.cookie_manager());
            let Some(manager) = manager else {
                return;
            };
            unsafe {
                webkit_cookie_manager_get_all_cookies(
                    manager.to_glib_none().0,
                    std::ptr::null_mut(),
                    Some(answered),
                    Box::into_raw(Box::new(said)).cast(),
                );
            }
        });
    }
}

#[cfg(windows)]
mod native {
    use super::*;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Cookie, ICoreWebView2_2, COREWEBVIEW2_COOKIE_SAME_SITE_KIND_LAX,
        COREWEBVIEW2_COOKIE_SAME_SITE_KIND_NONE, COREWEBVIEW2_COOKIE_SAME_SITE_KIND_STRICT,
    };
    use webview2_com::{take_pwstr, GetCookiesCompletedHandler};
    use windows::core::{Interface, Result, BOOL, PCWSTR, PWSTR};

    unsafe fn text(read: impl FnOnce(*mut PWSTR) -> Result<()>) -> Result<String> {
        let mut text = PWSTR::null();
        read(&mut text)?;
        Ok(take_pwstr(text))
    }

    unsafe fn flag(read: impl FnOnce(*mut BOOL) -> Result<()>) -> Result<bool> {
        let mut flag = BOOL::default();
        read(&mut flag)?;
        Ok(flag.as_bool())
    }

    unsafe fn read(cookie: &ICoreWebView2Cookie) -> Result<Cookie> {
        let mut same_site = COREWEBVIEW2_COOKIE_SAME_SITE_KIND_LAX;
        cookie.SameSite(&mut same_site)?;
        let mut expires = 0.0;
        cookie.Expires(&mut expires)?;
        Ok(Cookie {
            name: text(|to| cookie.Name(to))?,
            value: text(|to| cookie.Value(to))?,
            domain: text(|to| cookie.Domain(to))?,
            path: text(|to| cookie.Path(to))?,
            http_only: flag(|to| cookie.IsHttpOnly(to))?,
            secure: flag(|to| cookie.IsSecure(to))?,
            same_site: match same_site {
                COREWEBVIEW2_COOKIE_SAME_SITE_KIND_STRICT => SameSite::Strict,
                COREWEBVIEW2_COOKIE_SAME_SITE_KIND_NONE => SameSite::None,
                _ => SameSite::Lax,
            },
            // Seconds, and a day in the past for one that ends with the browser.
            expires: (!flag(|to| cookie.IsSession(to))?).then_some(expires as i64),
        })
    }

    pub fn all(page: &Webview, said: Said) {
        let _ = page.with_webview(move |view| unsafe {
            let manager = view
                .controller()
                .CoreWebView2()
                .and_then(|core| core.cast::<ICoreWebView2_2>())
                .and_then(|core| core.CookieManager());
            let Ok(manager) = manager else {
                return;
            };
            // Every address: the engine's own filter by one leaves out the site's cookies for its other paths.
            let _ = manager.GetCookies(
                PCWSTR::null(),
                &GetCookiesCompletedHandler::create(Box::new(move |done, list| {
                    let Some(list) = done.ok().and(list) else {
                        return Ok(());
                    };
                    let mut count = 0;
                    list.Count(&mut count)?;
                    let kept = (0..count)
                        .filter_map(|at| read(&list.GetValueAtIndex(at).ok()?).ok())
                        .collect();
                    let _ = said.send(kept);
                    Ok(())
                })),
            );
        });
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod native {
    use super::*;

    pub fn all(_page: &Webview, _said: Said) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cookie(domain: &str, path: &str, secure: bool) -> Cookie {
        Cookie {
            name: "sid".into(),
            value: "a value".into(),
            domain: domain.into(),
            path: path.into(),
            http_only: true,
            secure,
            same_site: SameSite::Lax,
            expires: None,
        }
    }

    #[test]
    fn a_sites_sign_in_is_what_the_browser_sends_it_and_never_a_neighbours() {
        let url = Url::parse("https://app.example.co.uk/inbox").unwrap();
        for (domain, path, sent) in [
            ("app.example.co.uk", "/", true),
            // Kept for another path of its own, and still its sign-in.
            ("app.example.co.uk", "/api", true),
            (".app.example.co.uk", "/", true),
            (".example.co.uk", "/", true),
            (".Example.co.uk", "/", true),
            // The parent's alone, a sibling's, a subdomain's, another site that only ends alike.
            ("example.co.uk", "/", false),
            ("mail.example.co.uk", "/", false),
            (".mail.example.co.uk", "/", false),
            ("x.app.example.co.uk", "/", false),
            (".ample.co.uk", "/", false),
            (".bank.co.uk", "/", false),
        ] {
            assert_eq!(
                sent_to(&url, &cookie(domain, path, true)),
                sent,
                "{domain}{path}"
            );
        }
    }

    #[test]
    fn a_secure_cookie_goes_over_https_alone() {
        let url = Url::parse("http://a.test/").unwrap();
        assert!(!sent_to(&url, &cookie("a.test", "/", true)));
        assert!(sent_to(&url, &cookie("a.test", "/", false)));
    }

    #[test]
    fn a_cookie_is_said_as_a_sandbox_reads_it() {
        let said = |cookie: &Cookie| serde_json::to_value(cookie).unwrap();
        let mut kept = cookie(".a.test", "/", true);
        assert_eq!(
            said(&kept),
            serde_json::json!({
                "name": "sid", "value": "a value", "domain": ".a.test", "path": "/",
                "httpOnly": true, "secure": true, "sameSite": "Lax"
            })
        );
        (kept.expires, kept.same_site) = (Some(1_800_000_000), SameSite::None);
        assert_eq!(said(&kept)["expires"], 1_800_000_000_i64);
        assert_eq!(said(&kept)["sameSite"], "None");
    }
}
