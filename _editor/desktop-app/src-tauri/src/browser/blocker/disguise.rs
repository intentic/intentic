//! WHAT A SITE LEARNS OF THIS COMPUTER (2026-12-25), which put together tells it from any other, with no cookie: how it
//! draws and sounds, its graphics card, its processors and memory. The script of `@intentic/page-looks` (src/disguise)
//! tells a page something close to it instead, and that its reader is not to be sold (`globalPrivacyControl`). It runs in
//! the page's own world before anything of the page's, in every frame, and in its workers where the engine lets it.
//!
//! What it tells comes of a secret and the site, so two sites cannot put side by side what they saw. The secret is new each
//! time the app starts, and another in a private window, gone with the last of them.

use super::super::by_site::site_of;
use super::super::Browser;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

#[derive(Debug)]
pub struct Secrets {
    kept: String,
    private: String,
    /// What the script knows itself by, where a tab is given it again.
    word: String,
}

fn random() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

impl Default for Secrets {
    fn default() -> Self {
        Secrets {
            kept: random(),
            private: random(),
            word: random(),
        }
    }
}

impl Secrets {
    fn of(&self, private: bool) -> &str {
        if private {
            &self.private
        } else {
            &self.kept
        }
    }

    /// The last private window closed.
    pub fn private_gone(&mut self) {
        self.private = random();
    }
}

/// The script with what it is `given`, under a name only it can read. None where the app is served by the dev server.
fn made(app: &AppHandle, given: &Value) -> Option<String> {
    let asset = app.asset_resolver().get("page/disguise.js".into())?;
    let script = std::str::from_utf8(asset.bytes()).ok()?;
    Some(format!(
        "(() => {{\nconst intenticGiven = {given};\n{script}\n}})();"
    ))
}

/// For every document a tab ever shows: it looks by itself whether it is on a site that is let through.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub fn for_every_page(app: &AppHandle, private: bool) -> Option<String> {
    let given = {
        let browser = app.state::<Browser>();
        let blocker = browser.blocker();
        let chosen = &blocker.chosen;
        json!({
            "on": chosen.strict && chosen.on,
            "sites": if chosen.strict { chosen.sites.all(private) } else { Default::default() },
            "secret": blocker.secrets.of(private),
            "word": blocker.secrets.word,
        })
    };
    made(app, &given)
}

/// For the page at `page`, its frames and its workers, which cannot tell whose they are; none where it is let through.
pub fn for_page(app: &AppHandle, page: &str, private: bool) -> Option<String> {
    let site = site_of(page)?;
    let given = {
        let browser = app.state::<Browser>();
        let blocker = browser.blocker();
        blocker.is_strict(page, private).then(|| {
            json!({
                "on": true,
                "sites": {},
                "secret": blocker.secrets.of(private),
                "word": blocker.secrets.word,
                "page": site,
            })
        })?
    };
    made(app, &given)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_private_window_has_a_secret_of_its_own_and_the_next_another() {
        let mut secrets = Secrets::default();
        let (kept, private) = (secrets.of(false).to_string(), secrets.of(true).to_string());
        assert_eq!(kept.len(), 64);
        assert_ne!(kept, private);
        secrets.private_gone();
        assert_eq!(secrets.of(false), kept);
        assert_ne!(secrets.of(true), private);
    }
}
