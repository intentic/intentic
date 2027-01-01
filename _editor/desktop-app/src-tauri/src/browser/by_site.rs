//! What was chosen for one site apart from the others: dark or not (looks.rs), its adverts let through or not (blocker.rs).
//! A site is its host without `www.`, as the page's own script has it (`@intentic/page-looks`, settings.ts `siteOf`).

use super::address;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Sites {
    kept: BTreeMap<String, bool>,
    /// What was chosen in a private window, over what is kept: written nowhere, and gone with the last of them.
    #[serde(skip)]
    private: BTreeMap<String, bool>,
}

impl Sites {
    /// What was said of `site`, in a window of this kind.
    pub fn of(&self, site: &str, private: bool) -> Option<bool> {
        let own = private.then(|| self.private.get(site)).flatten();
        own.or_else(|| self.kept.get(site)).copied()
    }

    pub fn all(&self, private: bool) -> BTreeMap<String, bool> {
        let mut sites = self.kept.clone();
        if private {
            sites.extend(self.private.clone());
        }
        sites
    }

    /// Says `is` of `site`, and answers whether there is something new to save. What `others` are is nothing to keep of one.
    pub fn tell(&mut self, site: &str, is: bool, others: bool, private: bool) -> bool {
        if private {
            self.private.insert(site.to_string(), is);
            return false;
        }
        if is == others {
            self.kept.remove(site);
        } else {
            self.kept.insert(site.to_string(), is);
        }
        true
    }

    fn said(&mut self, private: bool) -> &mut BTreeMap<String, bool> {
        if private {
            &mut self.private
        } else {
            &mut self.kept
        }
    }

    /// What was chosen of `site` in windows of this kind alone, for [`Sites::put_back`].
    pub fn own(&mut self, site: &str, private: bool) -> Option<bool> {
        self.said(private).get(site).copied()
    }

    /// Of `site` is chosen again what `was`, or nothing.
    pub fn put_back(&mut self, site: &str, was: Option<bool>, private: bool) {
        let said = self.said(private);
        match was {
            Some(is) => said.insert(site.to_string(), is),
            None => said.remove(site),
        };
    }

    /// The last private window closed.
    pub fn private_gone(&mut self) {
        self.private.clear();
    }
}

/// The site a page at `address` is of; none for one that is no site's.
pub fn site_of(address: &str) -> Option<String> {
    let url = address::web(address)?;
    let host = url.host_str()?.to_ascii_lowercase();
    Some(host.strip_prefix("www.").unwrap_or(&host).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_all_sites_are_is_not_kept_of_one() {
        let mut sites = Sites::default();
        sites.tell("a.test", true, false, false);
        assert_eq!(sites.of("a.test", false), Some(true));
        sites.tell("a.test", false, false, false);
        assert_eq!(sites.of("a.test", false), None);
        sites.tell("a.test", false, true, false);
        assert_eq!(sites.of("a.test", false), Some(false));
    }

    #[test]
    fn a_private_choice_is_over_the_kept_one_and_never_saved() {
        let mut sites = Sites::default();
        assert!(sites.tell("a.test", true, false, false));
        assert!(!sites.tell("a.test", false, false, true));
        assert!(!sites.tell("b.test", true, false, true));
        assert_eq!(sites.of("a.test", true), Some(false));
        assert_eq!(sites.of("a.test", false), Some(true));
        assert_eq!(serde_json::to_string(&sites).unwrap(), r#"{"a.test":true}"#);
        sites.private_gone();
        assert_eq!(sites.of("b.test", true), None);
    }

    #[test]
    fn a_site_is_its_host_without_www() {
        let site = |address: &str| site_of(address);
        assert_eq!(
            site("https://www.Example.test/a?b").as_deref(),
            Some("example.test")
        );
        assert_eq!(site("http://localhost:5173/").as_deref(), Some("localhost"));
        assert_eq!(site("chrome-extension://abc/options.html"), None);
    }
}
