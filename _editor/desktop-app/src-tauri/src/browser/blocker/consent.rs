//! A SITE THAT ASKS ABOUT COOKIES IS TOLD NO (2026-12-27), as long as that is chosen and the site is one it blocks on. The
//! page's own script (looks.rs) finds the notice and presses what refuses, by the rules DuckDuckGo's browsers go by; here
//! is picked which of those a document gets, since there are two thousand and half of them are for one site each. They are
//! in the app's bundle (`page/consent.json`, made by the package's `consent/bundle.ts`) and asked of nobody.
//!
//! What only hides a notice is a filter list's (lists.rs), and is hidden for as long as the notice has yet to be answered.

use regex::bytes::{RegexSet, RegexSetBuilder};
use serde::Deserialize;
use std::sync::OnceLock;
use tauri::AppHandle;

/// The package's `Refusals`. A rule is in it as the text a page takes.
#[derive(Debug, Deserialize)]
struct Bundled {
    page: String,
    frame: String,
    sites: Vec<Site>,
}

#[derive(Debug, Deserialize)]
struct Site {
    /// The addresses it is for.
    at: String,
    page: bool,
    frame: bool,
    rule: String,
}

pub struct Refusals {
    bundled: Bundled,
    /// `at` of each of the sites, in their order.
    at: RegexSet,
}

/// What the addresses may weigh once read: a thousand of them pass what the crate allows by itself.
const LIMIT: usize = 64 << 20;

impl Refusals {
    fn read(bytes: &[u8]) -> Result<Self, String> {
        let bundled: Bundled = serde_json::from_slice(bytes).map_err(|error| error.to_string())?;
        // Addresses are plain ASCII, which is read far faster than all there is to write.
        let at = RegexSetBuilder::new(bundled.sites.iter().map(|site| &site.at))
            .unicode(false)
            .size_limit(LIMIT)
            .build()
            .map_err(|error| error.to_string())?;
        Ok(Refusals { bundled, at })
    }

    /// The rules for the document at `url`, the page itself or a frame of it, as the library's `RuleBundle`. Pure.
    fn rules(&self, url: &str, is_page: bool) -> String {
        let own: Vec<&str> = self
            .at
            .matches(url.as_bytes())
            .into_iter()
            .map(|at| &self.bundled.sites[at])
            .filter(|site| if is_page { site.page } else { site.frame })
            .map(|site| site.rule.as_str())
            .collect();
        let every = if is_page {
            &self.bundled.page
        } else {
            &self.bundled.frame
        };
        format!(r#"{{"autoconsent":[{}],"compact":{every}}}"#, own.join(","))
    }
}

/// Read as the first page asks, which takes a moment; none where the app is served by the dev server, which its bundle is
/// not in.
fn refusals(app: &AppHandle) -> Option<&'static Refusals> {
    static READ: OnceLock<Option<Refusals>> = OnceLock::new();
    READ.get_or_init(|| {
        let asset = app.asset_resolver().get("page/consent.json".into())?;
        Refusals::read(asset.bytes())
            .inspect_err(|error| {
                eprintln!("browser: the rules of cookie notices could not be read: {error}");
            })
            .ok()
    })
    .as_ref()
}

/// How the document at `url`, tab's page itself or a frame of the one at `page`, is told no; none where it is not to be.
pub fn rules(
    app: &AppHandle,
    page: &str,
    private: bool,
    url: &str,
    is_page: bool,
) -> Option<String> {
    super::refuses(app, page, private)
        .then(|| refusals(app))
        .flatten()
        .map(|refusals| refusals.rules(url, is_page))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn site(at: &str, page: bool, frame: bool, rule: &str) -> serde_json::Value {
        serde_json::json!({ "at": at, "page": page, "frame": frame, "rule": rule })
    }

    #[test]
    fn a_document_gets_the_rules_for_every_one_and_those_for_its_address() {
        let bundled = serde_json::json!({
            "page": r#"{"v":1}"#,
            "frame": r#"{"v":2}"#,
            "sites": [
                site(r"^https?://(www\.)?a\.test/", true, false, r#"{"name":"a"}"#),
                site(r"^https://cmp\.test/", false, true, r#"{"name":"cmp"}"#),
                site(r"^https://[\w-]+\.test/", true, true, r#"{"name":"any"}"#),
            ],
        });
        let refusals = Refusals::read(bundled.to_string().as_bytes()).unwrap();
        assert_eq!(
            refusals.rules("https://a.test/x", true),
            r#"{"autoconsent":[{"name":"a"},{"name":"any"}],"compact":{"v":1}}"#
        );
        assert_eq!(
            refusals.rules("https://cmp.test/x", false),
            r#"{"autoconsent":[{"name":"cmp"},{"name":"any"}],"compact":{"v":2}}"#
        );
        assert_eq!(
            refusals.rules("https://b.other/", true),
            r#"{"autoconsent":[],"compact":{"v":1}}"#
        );
    }

    /// The bundle itself, where it is built (`vite.looks.config.ts`): that this engine reads each of its expressions.
    #[test]
    fn every_address_the_rules_are_for_can_be_read() {
        let file = concat!(env!("CARGO_MANIFEST_DIR"), "/../dist/page/consent.json");
        let Ok(bytes) = std::fs::read(file) else {
            return;
        };
        let refusals = Refusals::read(&bytes).unwrap();
        let answer = refusals.rules("https://auctionet.com/en", true);
        let answer: serde_json::Value = serde_json::from_str(&answer).unwrap();
        assert_eq!(answer["autoconsent"].as_array().map(Vec::len), Some(1));
        assert!(answer["compact"]["r"].as_array().unwrap().len() > 900);
    }
}
