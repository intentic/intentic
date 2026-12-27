//! A SITE'S SIGN-IN IN THIS BROWSER, as the cookies it is: read to go to a sandbox, or written as a sandbox lent it, each on
//! the person's own yes (send.rs). It is what the browser sends that site and never a neighbour's, the rule the browser
//! extension holds itself to (`_devices/webext`, tools/site-cookies.ts). Nothing here prints one, and a cookie has no way to
//! be printed.
//!
//! The engines keep them, and answer on the thread that draws, like everything asked of a page (pages.rs).

use super::view::View;
use serde::{Deserialize, Deserializer, Serialize};
use tauri::{Url, Webview};

/// One cookie, in the shape a sandbox takes it and gives it (the contract's schemas/webext.ts `WebExtCookieSchema`).
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cookie {
    name: String,
    pub(super) value: String,
    /// As the engine keeps it: with a leading dot where subdomains are sent it too.
    domain: String,
    path: String,
    http_only: bool,
    secure: bool,
    same_site: SameSite,
    /// Epoch seconds; none for one that ends with the browser.
    #[serde(
        default,
        deserialize_with = "seconds",
        skip_serializing_if = "Option::is_none"
    )]
    expires: Option<i64>,
}

/// A sandbox's browser counts parts of a second too.
fn seconds<'a, D: Deserializer<'a>>(from: D) -> Result<Option<i64>, D::Error> {
    Ok(Option::<f64>::deserialize(from)?.map(|at| at as i64))
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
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
pub(super) fn sent_to(url: &Url, cookie: &Cookie) -> bool {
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

const SAYS_NOTHING: &str = "The browser did not say what it keeps for that site.";

async fn everything(page: &View) -> Result<Vec<Cookie>, String> {
    let (said, heard) = tokio::sync::oneshot::channel();
    match page {
        View::Webview(page) => native::all(page, said),
        #[cfg(target_os = "linux")]
        View::Engine(sheet) => {
            let all = tokio::time::timeout(READS, engine::all(sheet)).await;
            return all.unwrap_or_else(|_| Err(SAYS_NOTHING.into()));
        }
    }
    tokio::time::timeout(READS, heard)
        .await
        .ok()
        .and_then(Result::ok)
        .ok_or_else(|| SAYS_NOTHING.to_string())
}

/// The sign-in for the site at `url`, from the store the page `of` is kept in.
pub async fn of(page: &View, url: &Url) -> Result<Vec<Cookie>, String> {
    let mut its: Vec<Cookie> = everything(page)
        .await?
        .into_iter()
        .filter(|cookie| sent_to(url, cookie))
        .collect();
    its.truncate(MOST);
    Ok(its)
}

/// Whether a cookie a sandbox sends back may be written here: for the host itself, or for a domain the site's own cookies
/// here (`jar`) use already, a sign-in kept on the parent domain. Any other would sign this browser in somewhere the person
/// never agreed to. Pure.
pub fn writable(host: &str, jar: &[Cookie], cookie: &Cookie) -> bool {
    let (host, domain) = (
        host.to_ascii_lowercase(),
        cookie.domain.to_ascii_lowercase(),
    );
    domain.strip_prefix('.').unwrap_or(&domain) == host
        || jar
            .iter()
            .any(|own| own.domain.eq_ignore_ascii_case(&domain))
}

/// Writes `cookies` to the store the page `to` is kept in, each in the place of one of its name there, and how many are in
/// it then: an engine may take one without a word and keep nothing.
pub async fn keep(to: &View, cookies: Vec<Cookie>) -> Result<usize, String> {
    match to {
        View::Webview(to) => {
            let (writing, mut written) = tokio::sync::mpsc::channel(1);
            native::keep(to, cookies.clone(), writing);
            // Closed once the engine is through with the last of them.
            let _ = tokio::time::timeout(READS, written.recv()).await;
        }
        #[cfg(target_os = "linux")]
        View::Engine(sheet) => {
            let _ = tokio::time::timeout(READS, engine::keep(sheet, &cookies)).await;
        }
    }
    let there = everything(to).await?;
    let is_there = |cookie: &&Cookie| {
        there.iter().any(|kept| {
            (&kept.name, &kept.value, &kept.path) == (&cookie.name, &cookie.value, &cookie.path)
                && kept.domain.eq_ignore_ascii_case(&cookie.domain)
        })
    };
    Ok(cookies.iter().filter(is_there).count())
}

/* THE APP'S OWN SIGN-IN (account.rs), which it calls the platform with. */

/// What the page is signed in by, for the layers under the browser.
#[cfg(target_os = "linux")]
pub struct Kept(pub View);

#[cfg(target_os = "linux")]
impl crate::seams::Jar for Kept {
    fn held(&self, url: Url) -> crate::seams::Later<Result<Vec<Told>, String>> {
        let page = self.0.clone();
        Box::pin(async move {
            let its = of(&page, &url).await?;
            Ok(its.into_iter().map(Cookie::told).collect())
        })
    }

    fn change(&self, kept: Vec<Told>, gone: Vec<Told>) -> crate::seams::Later<()> {
        let page = self.0.clone();
        Box::pin(async move {
            let View::Engine(sheet) = &page else {
                return;
            };
            for cookie in gone.iter().filter_map(Cookie::from_told) {
                let _ = engine::forget(sheet, &cookie).await;
            }
            let kept: Vec<Cookie> = kept.iter().filter_map(Cookie::from_told).collect();
            engine::keep(sheet, &kept).await;
        })
    }
}

/// A cookie as the layers under the browser say it.
#[cfg(target_os = "linux")]
type Told = tauri::webview::cookie::Cookie<'static>;

#[cfg(target_os = "linux")]
impl Cookie {
    /// Pure.
    fn told(self) -> Told {
        Told::build((self.name, self.value))
            .domain(self.domain)
            .path(self.path)
            .build()
    }

    /// One the platform's answer wrote, which names its host or, for its subdomains too, a domain with a dot before it
    /// (account.rs `cookie_change`). Pure.
    fn from_told(told: &Told) -> Option<Cookie> {
        use tauri::webview::cookie::SameSite as Sites;
        let ends = told.expires_datetime().map(|at| at.unix_timestamp());
        let lasts = told.max_age().map(|age| age.whole_seconds());
        Some(Cookie {
            name: told.name().into(),
            value: told.value().into(),
            domain: told.domain()?.into(),
            path: told.path().unwrap_or("/").into(),
            http_only: told.http_only().unwrap_or_default(),
            secure: told.secure().unwrap_or_default(),
            same_site: match told.same_site() {
                Some(Sites::Strict) => SameSite::Strict,
                Some(Sites::None) => SameSite::None,
                _ => SameSite::Lax,
            },
            expires: lasts
                .map(|lasts| crate::processes::now_ms() as i64 / 1000 + lasts)
                .or(ends),
        })
    }
}

/// All a site keeps but its cookies' keys: `all` would take the keys of every other site along, and so sign the person out
/// there.
#[cfg(target_os = "linux")]
const KEPT: &str =
    "cookies,file_systems,indexeddb,local_storage,shader_cache,service_workers,cache_storage";

/// Whether the sign-in `session` is tied to a key for (`Network.DeviceBoundSession`) is one the site at `url` uses: its
/// own, or the whole site's it is a part of. Left there, it would fetch the cookies again that were just forgotten. Pure.
#[cfg(target_os = "linux")]
fn binds(url: &Url, session: &serde_json::Value) -> bool {
    let its = |said: &serde_json::Value| said.as_str().and_then(|said| Url::parse(said).ok());
    let rules = &session["inclusionRules"];
    if its(&rules["origin"]).is_some_and(|origin| origin.origin() == url.origin()) {
        return true;
    }
    let whole = its(&session["key"]["site"]).filter(|_| rules["includeSite"] == true);
    whole.is_some_and(|whole| {
        let (Some(host), Some(over)) = (url.host_str(), whole.host_str()) else {
            return false;
        };
        let is_under = || {
            host.strip_suffix(over)
                .is_some_and(|rest| rest.ends_with('.'))
        };
        url.scheme() == whole.scheme() && (host == over || is_under())
    })
}

/// The cookies in a file of WebKitGTK's that hold at `now`: Netscape's lines, with one column more for the sites that may
/// have one sent. Pure.
#[cfg(target_os = "linux")]
pub fn of_webkit(jar: &str, now: u64) -> Vec<Cookie> {
    let read = |line: &str| {
        let (http_only, line) = match line.strip_prefix("#HttpOnly_") {
            Some(line) => (true, line),
            None => (false, line),
        };
        let mut fields = line.split('\t');
        let mut next = || fields.next();
        let domain = next()?.into();
        let _is_for_subdomains = next()?;
        let path = next()?.into();
        let secure = next()? == "TRUE";
        let expires = next()?.parse().ok()?;
        let cookie = Cookie {
            name: next()?.into(),
            value: next()?.into(),
            domain,
            path,
            http_only,
            secure,
            same_site: match next() {
                Some("Strict") => SameSite::Strict,
                Some("None") if secure => SameSite::None,
                _ => SameSite::Lax,
            },
            expires: Some(expires),
        };
        (expires > i64::try_from(now).ok()?).then_some(cookie)
    };
    jar.lines().filter_map(read).collect()
}

/// Forgets everything `site` keeps in the session `sheet` is in.
#[cfg(target_os = "linux")]
pub async fn clear(sheet: &super::engine::Sheet, site: &str) -> Result<(), String> {
    let url = Url::parse(site).map_err(|error| error.to_string())?;
    // The keys first: with one still there, the cookie it is for comes back.
    for mut session in sheet.bound_sessions().await? {
        if binds(&url, &session) {
            let given = serde_json::json!({ "key": session["key"].take() });
            sheet
                .call("Network.deleteDeviceBoundSession", given)
                .await?;
        }
    }
    let mut its = engine::all(sheet).await?;
    its.retain(|cookie| sent_to(&url, cookie));
    for cookie in &its {
        engine::forget(sheet, cookie).await?;
    }
    let given = serde_json::json!({ "origin": site, "storageTypes": KEPT });
    sheet.call("Storage.clearDataForOrigin", given).await?;
    Ok(())
}

/// In Chromium's own words, which are nearly these: what a cookie is to a page's `fetch` it is to the DevTools protocol.
/// `Network`'s calls and not `Storage`'s, which are the ones to use by its documents: those are answered of the engine's
/// first profile, whichever the page is in, and that is nobody's (2026-12-25).
#[cfg(target_os = "linux")]
mod engine {
    use super::super::engine::Sheet;
    use super::*;
    use serde_json::{json, Value};

    /// Pure.
    pub(super) fn read(mut said: Value) -> Option<Cookie> {
        let fields = said.as_object_mut()?;
        if fields.get("session") == Some(&Value::Bool(true)) {
            fields.remove("expires");
        }
        fields.entry("sameSite").or_insert_with(|| json!("Lax"));
        serde_json::from_value(said).ok()
    }

    /// One that is the host's alone is said by an address of the host's: named, its domain would share it with every host
    /// under it. Pure.
    pub(super) fn written(cookie: &Cookie) -> Value {
        let mut said = json!(cookie);
        if !cookie.domain.starts_with('.') {
            let scheme = if cookie.secure { "https" } else { "http" };
            said["url"] = format!("{scheme}://{}{}", cookie.domain, cookie.path).into();
            if let Some(fields) = said.as_object_mut() {
                fields.remove("domain");
            }
        }
        said
    }

    pub async fn all(sheet: &Sheet) -> Result<Vec<Cookie>, String> {
        let mut said = sheet.call("Network.getAllCookies", json!({})).await?;
        let Value::Array(all) = said["cookies"].take() else {
            return Err(SAYS_NOTHING.into());
        };
        Ok(all.into_iter().filter_map(read).collect())
    }

    /// One by one, since the engine takes none of a list with one in it that it refuses.
    pub async fn keep(sheet: &Sheet, cookies: &[Cookie]) {
        for cookie in cookies {
            let given = json!({ "cookies": [written(cookie)] });
            // Which are there is asked once all are written.
            let _ = sheet.call("Network.setCookies", given).await;
        }
    }

    pub async fn forget(sheet: &Sheet, cookie: &Cookie) -> Result<(), String> {
        let given = json!({ "name": cookie.name, "domain": cookie.domain, "path": cookie.path });
        sheet.call("Network.deleteCookies", given).await.map(drop)
    }
}

/// Held by every write that is not done yet.
type Writing = tokio::sync::mpsc::Sender<std::convert::Infallible>;

#[cfg(target_os = "linux")]
mod native {
    use super::*;
    use gtk::glib;
    use gtk::glib::translate::{FromGlibPtrContainer, ToGlibPtr};
    use webkit2gtk::{CookieManager, CookieManagerExt, WebViewExt, WebsiteDataManagerExt};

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

    fn manager(view: &tauri::webview::PlatformWebview) -> Option<CookieManager> {
        view.inner().website_data_manager()?.cookie_manager()
    }

    fn written(cookie: &Cookie) -> soup::Cookie {
        // -1: with the browser, until told otherwise below.
        let mut made = soup::Cookie::new(
            &cookie.name,
            &cookie.value,
            &cookie.domain,
            &cookie.path,
            -1,
        );
        made.set_http_only(cookie.http_only);
        made.set_secure(cookie.secure);
        made.set_same_site_policy(match cookie.same_site {
            SameSite::Strict => soup::SameSitePolicy::Strict,
            SameSite::Lax => soup::SameSitePolicy::Lax,
            SameSite::None => soup::SameSitePolicy::None,
        });
        if let Some(at) = cookie
            .expires
            .and_then(|at| glib::DateTime::from_unix_utc(at).ok())
        {
            made.set_expires(&at);
        }
        made
    }

    pub fn keep(page: &Webview, cookies: Vec<Cookie>, writing: Writing) {
        let _ = page.with_webview(move |view| {
            let Some(manager) = manager(&view) else {
                return;
            };
            for cookie in &cookies {
                let writing = writing.clone();
                manager.add_cookie(
                    &mut written(cookie),
                    None::<&gtk::gio::Cancellable>,
                    move |_| drop(writing),
                );
            }
        });
    }

    pub fn all(page: &Webview, said: Said) {
        let _ = page.with_webview(move |view| {
            let Some(manager) = manager(&view) else {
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
        ICoreWebView2Cookie, ICoreWebView2CookieManager, ICoreWebView2_2,
        COREWEBVIEW2_COOKIE_SAME_SITE_KIND_LAX, COREWEBVIEW2_COOKIE_SAME_SITE_KIND_NONE,
        COREWEBVIEW2_COOKIE_SAME_SITE_KIND_STRICT,
    };
    use webview2_com::{take_pwstr, GetCookiesCompletedHandler};
    use windows::core::{Interface, Result, BOOL, HSTRING, PCWSTR, PWSTR};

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

    unsafe fn manager(
        view: &tauri::webview::PlatformWebview,
    ) -> Result<ICoreWebView2CookieManager> {
        view.controller()
            .CoreWebView2()?
            .cast::<ICoreWebView2_2>()?
            .CookieManager()
    }

    unsafe fn write(manager: &ICoreWebView2CookieManager, cookie: &Cookie) -> Result<()> {
        let made = manager.CreateCookie(
            &HSTRING::from(&cookie.name),
            &HSTRING::from(&cookie.value),
            &HSTRING::from(&cookie.domain),
            &HSTRING::from(&cookie.path),
        )?;
        made.SetIsHttpOnly(cookie.http_only)?;
        made.SetIsSecure(cookie.secure)?;
        made.SetSameSite(match cookie.same_site {
            SameSite::Strict => COREWEBVIEW2_COOKIE_SAME_SITE_KIND_STRICT,
            SameSite::Lax => COREWEBVIEW2_COOKIE_SAME_SITE_KIND_LAX,
            SameSite::None => COREWEBVIEW2_COOKIE_SAME_SITE_KIND_NONE,
        })?;
        if let Some(at) = cookie.expires {
            made.SetExpires(at as f64)?;
        }
        manager.AddOrUpdateCookie(&made)
    }

    pub fn keep(page: &Webview, cookies: Vec<Cookie>, writing: Writing) {
        let _ = page.with_webview(move |view| unsafe {
            if let Ok(manager) = manager(&view) {
                for cookie in &cookies {
                    let _ = write(&manager, cookie);
                }
            }
            drop(writing);
        });
    }

    pub fn all(page: &Webview, said: Said) {
        let _ = page.with_webview(move |view| unsafe {
            let Ok(manager) = manager(&view) else {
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

    pub fn keep(_page: &Webview, _cookies: Vec<Cookie>, _writing: Writing) {}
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

    /// Never by `assert_eq!`: a cookie has no way to be printed.
    #[cfg(target_os = "linux")]
    #[test]
    fn the_apps_own_sign_in_goes_to_the_platform_and_comes_back_renewed_as_it_was() {
        let kept = cookie("api.app.test", "/", true);
        let told = kept.clone().told();
        assert_eq!((told.name(), told.value()), ("sid", "a value"));
        let renewed = "sid=new; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=60";
        let mut renewed = Told::parse(renewed).unwrap();
        renewed.set_domain("api.app.test");
        let back = Cookie::from_told(&renewed).unwrap();
        let ends = back.expires.unwrap() - crate::processes::now_ms() as i64 / 1000;
        assert!((55..=61).contains(&ends));
        let was = Cookie {
            value: "new".into(),
            expires: back.expires,
            ..kept
        };
        assert!(back == was);
        // One of no site is not to be kept anywhere.
        assert!(Cookie::from_told(&Told::new("sid", "new")).is_none());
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

    #[cfg(target_os = "linux")]
    #[test]
    fn a_key_goes_with_the_sites_whose_sign_in_it_is_for() {
        let session = |origin: &str, whole: bool| {
            serde_json::json!({
                "key": { "site": "https://example.co.uk", "id": "a session" },
                "inclusionRules": { "origin": origin, "includeSite": whole }
            })
        };
        for (site, origin, whole, bound) in [
            (
                "https://app.example.co.uk",
                "https://app.example.co.uk",
                false,
                true,
            ),
            (
                "https://app.example.co.uk",
                "https://example.co.uk",
                true,
                true,
            ),
            ("https://example.co.uk", "https://example.co.uk", true, true),
            // A neighbour's own, the parent's alone, another site's that only ends alike, and one over a plain connection.
            (
                "https://app.example.co.uk",
                "https://mail.example.co.uk",
                false,
                false,
            ),
            (
                "https://app.example.co.uk",
                "https://example.co.uk",
                false,
                false,
            ),
            (
                "https://anexample.co.uk",
                "https://example.co.uk",
                true,
                false,
            ),
            (
                "http://app.example.co.uk",
                "https://example.co.uk",
                true,
                false,
            ),
        ] {
            let url = Url::parse(site).unwrap();
            assert_eq!(
                binds(&url, &session(origin, whole)),
                bound,
                "{site} {origin} {whole}"
            );
        }
    }

    #[test]
    fn a_secure_cookie_goes_over_https_alone() {
        let url = Url::parse("http://a.test/").unwrap();
        assert!(!sent_to(&url, &cookie("a.test", "/", true)));
        assert!(sent_to(&url, &cookie("a.test", "/", false)));
    }

    /// The sandbox's answer is not trusted to say where a sign-in goes.
    #[test]
    fn a_lent_cookie_is_written_for_the_site_alone_or_where_its_own_are_kept() {
        let jar = [cookie(".example.co.uk", "/", true)];
        for (domain, fits) in [
            ("app.example.co.uk", true),
            (".APP.example.co.uk", true),
            (".example.co.uk", true),
            // The parent's own, which the site here keeps nothing on; a neighbour's; everybody's.
            ("example.co.uk", false),
            (".mail.example.co.uk", false),
            (".co.uk", false),
            ("bank.co.uk", false),
        ] {
            assert_eq!(
                writable("App.example.co.uk", &jar, &cookie(domain, "/", true)),
                fits,
                "{domain}"
            );
        }
        assert!(!writable("app.example.co.uk", &[], &jar[0]));
    }

    #[test]
    fn a_cookie_is_read_as_a_sandbox_says_it() {
        let read = |expires: serde_json::Value| {
            serde_json::from_value::<Cookie>(serde_json::json!({
                "name": "sid", "value": "a value", "domain": ".a.test", "path": "/",
                "httpOnly": true, "secure": true, "sameSite": "Strict", "expires": expires
            }))
            .ok()
            .map(|cookie| (cookie.expires, cookie.same_site == SameSite::Strict))
        };
        let at = 1_800_000_000;
        assert_eq!(
            read(serde_json::json!(1_800_000_000.5)),
            Some((Some(at), true))
        );
        assert_eq!(read(serde_json::Value::Null), Some((None, true)));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn webkits_own_file_is_read_for_what_still_holds() {
        let jar = "# HTTP Cookie File\n\
            #HttpOnly_.a.test\tTRUE\t/\tTRUE\t1800000000\tsid\ta value\tNone\n\
            a.test\tFALSE\t/api\tFALSE\t1800000000\tplain\t\tNone\n\
            b.test\tFALSE\t/\tTRUE\t1700000000\told\tx\tStrict\n\
            half\tTRUE\n";
        let its = of_webkit(jar, 1_750_000_000);
        let first = Cookie {
            same_site: SameSite::None,
            expires: Some(1_800_000_000),
            ..cookie(".a.test", "/", true)
        };
        assert!(its[0] == first);
        // Sent everywhere and over plain http is what no Chromium takes.
        assert!(its[1].same_site == SameSite::Lax && !its[1].http_only);
        assert_eq!((its[1].path.as_str(), its[1].value.as_str()), ("/api", ""));
        assert_eq!(its.len(), 2);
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
