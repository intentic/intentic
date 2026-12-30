//! The icons of the sites the person has been to, for the places that name a site no open tab shows: the new tab's tiles,
//! the history and the address bar's rows. One file on this computer, forgotten with the history it belongs to.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

/// Sites whose icon is kept; past it the ones seen longest ago go.
const KEPT: usize = 600;
/// The longest icon kept, as the data address a page draws: a site that sends a poster for an icon keeps its letter.
const LONGEST: usize = 48 * 1024;

#[derive(Debug, Default)]
pub struct Icons {
    file: Option<PathBuf>,
    /// Oldest first.
    sites: Vec<(String, String)>,
    changed: bool,
}

/// A site as the editor's rows group it (bookmarks/bookmarkTree.ts `siteOf`): lower-cased, with its port, without its
/// scheme, `www.` or path. Pure.
pub fn site_of(address: &str) -> Option<String> {
    let url = tauri::Url::parse(address).ok()?;
    let host = url.host_str()?.to_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    Some(match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    })
}

impl Icons {
    pub fn load(file: PathBuf) -> Self {
        let sites = super::history::read(&file).unwrap_or_default();
        Icons {
            file: Some(file),
            sites,
            changed: false,
        }
    }

    pub fn seen(&mut self, address: &str, icon: &str) {
        let Some(site) = site_of(address).filter(|_| icon.len() <= LONGEST) else {
            return;
        };
        // The newest already, as each page of a site says it again.
        if self
            .sites
            .last()
            .is_some_and(|(last, held)| *last == site && held == icon)
        {
            return;
        }
        self.sites.retain(|(held, _)| *held != site);
        self.sites.push((site, icon.to_string()));
        let over = self.sites.len().saturating_sub(KEPT);
        self.sites.drain(..over);
        self.changed = true;
    }

    /// Only the sites still in the history keep theirs.
    pub fn keep(&mut self, sites: &HashSet<String>) {
        let before = self.sites.len();
        self.sites.retain(|(site, _)| sites.contains(site));
        self.changed |= self.sites.len() != before;
    }

    pub fn all(&self) -> HashMap<String, String> {
        self.sites.iter().cloned().collect()
    }

    /// As the history's own (history.rs `unsaved`).
    pub fn unsaved(&mut self) -> Option<(PathBuf, Vec<u8>)> {
        if !std::mem::take(&mut self.changed) {
            return None;
        }
        Some((self.file.clone()?, serde_json::to_vec(&self.sites).ok()?))
    }

    /// The file does not hold it after all.
    pub fn not_saved(&mut self) {
        self.changed = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_site_is_its_host_however_its_page_is_addressed() {
        for (address, site) in [
            ("https://www.Example.com/a?b=c", Some("example.com")),
            ("http://127.0.0.1:8791/page", Some("127.0.0.1:8791")),
            ("https://news.example.com", Some("news.example.com")),
            ("about:blank", None),
        ] {
            assert_eq!(site_of(address).as_deref(), site, "{address}");
        }
    }

    #[test]
    fn the_newest_icon_of_a_site_is_the_one_kept_and_the_oldest_sites_go_first() {
        let mut icons = Icons::default();
        icons.seen("https://a.test/", "one");
        icons.seen("https://a.test/again", "two");
        assert_eq!(
            icons.all(),
            HashMap::from([("a.test".into(), "two".into())])
        );
        for at in 0..KEPT {
            icons.seen(&format!("https://s{at}.test/"), "icon");
        }
        assert_eq!(icons.sites.len(), KEPT);
        assert!(!icons.all().contains_key("a.test"));
        icons.seen("https://poster.test/", &"x".repeat(LONGEST + 1));
        assert!(!icons.all().contains_key("poster.test"));
    }

    #[test]
    fn it_goes_with_the_history_and_is_there_after_a_restart() {
        let dir = std::env::temp_dir().join(format!("intentic-icons-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("icons.json");
        let mut icons = Icons::load(file.clone());
        icons.seen("https://kept.test/", "a");
        icons.seen("https://gone.test/", "b");
        icons.keep(&HashSet::from(["kept.test".to_string()]));
        let (at, bytes) = icons.unsaved().unwrap();
        super::super::history::save(&at, &bytes).unwrap();
        assert_eq!(icons.unsaved(), None);
        assert_eq!(
            Icons::load(file).all(),
            HashMap::from([("kept.test".into(), "a".into())])
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}
