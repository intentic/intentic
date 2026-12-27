use std::time::Duration;

use serde_json::{json, Value};

use super::policy::{self, Policy};
use super::{base, screen, Paths};
use crate::util::{bail, Fail, Result};

/* THE MACHINE'S OWN SANDBOX. An installed Intentic OS brings one sandbox: the first person to sign in at the machine owns
it. The desktop app makes it, through the platform and `ic sandbox connect` like any other; what is the machine's to know
is here: that one is still to come, whose it is once somebody has it, and that there was one.

`own-sandbox.json` says it. An install writes `{"due":true}` (the base's `stick.blood`), `claim` puts whose it is in its
place, and `settle` that this is over: it runs, or the person removed it. A machine without that file has had its own, or
never was due one, and gets none. So a second person is not given one, a removed one does not come back, and what a power
cut left half made is the same person's to finish.

Nobody gets one where the policy says `ownSandbox: false`, in the image's file or the owner's, where the install stick
puts it. */

/// How long the base may take to say which computer this is.
const LIMIT: Duration = Duration::from_secs(10);

/// What the file says.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Standing {
    /// One is still to come, for whoever signs in first.
    Due,
    /// Somebody has it.
    Of(Whose),
    /// This machine gets none.
    Over,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
struct Whose {
    account: String,
    sandbox: String,
    slug: String,
    /// Nothing of it is left to do.
    #[serde(default)]
    settled: bool,
}

impl Standing {
    /// Whether anything is left to do.
    fn open(&self) -> bool {
        match self {
            Standing::Due => true,
            Standing::Of(whose) => !whose.settled,
            Standing::Over => false,
        }
    }
}

/// A file nobody can read is over with: a machine is rather left without one than given a second.
fn standing(paths: &Paths) -> Standing {
    match super::read_json(&paths.own_sandbox()) {
        Some(held) if held["due"] == true => Standing::Due,
        Some(held) => serde_json::from_value(held).map_or(Standing::Over, Standing::Of),
        None => Standing::Over,
    }
}

fn keep(paths: &Paths, whose: &Whose) -> Result<()> {
    super::write_atomic(
        &paths.own_sandbox(),
        format!("{}\n", json!(whose)).as_bytes(),
    )
}

/// The platform's `requestId` for the sandbox of the computer `id`: the same after every install, so the same person gets
/// the same sandbox back. A UUID, version 8. Pure.
fn request_of(id: &str) -> String {
    let hex = crate::util::sha256_hex(format!("intentic-os own sandbox {id}").as_bytes());
    format!(
        "{}-{}-8{}-a{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[13..16],
        &hex[17..20],
        &hex[20..32]
    )
}

/// What its sandbox is asked for by, and what it is called to begin with, out of the base's answer. Pure.
fn computer(said: &Value) -> Result<Value> {
    let Some(id) = said["Computer"]["id"].as_str().filter(|id| id.len() == 64) else {
        bail!("the system did not say which computer this is");
    };
    let name = said["Computer"]["model"]
        .as_str()
        .filter(|model| !model.is_empty())
        .unwrap_or("PC");
    Ok(json!({ "request": request_of(id), "name": name }))
}

/// `{"wanted", "computer", "of"}`. `wanted` while one is still to be made; `computer`, only then, is what it is asked for
/// and named by; `of` is whose it is.
fn body(
    standing: &Standing,
    allowed: bool,
    computer: impl FnOnce() -> Result<Value>,
) -> Result<Value> {
    let wanted = allowed && standing.open();
    Ok(json!({
        "wanted": wanted,
        "computer": if wanted { computer()? } else { Value::Null },
        "of": match standing {
            Standing::Of(whose) => json!(whose),
            _ => Value::Null,
        },
    }))
}

/// `ic os own-sandbox status --json`.
pub fn status(json: bool) -> Result<()> {
    if json {
        crate::ui::send_human_to_stderr();
    }
    let standing = standing(&Paths::here());
    let allowed = policy::current().own_sandbox;
    if json {
        super::emit_json(&body(&standing, allowed, || {
            computer(&base::told(&json!("Computer"), LIMIT)?)
        })?);
        return Ok(());
    }
    crate::ui::done(&match standing {
        Standing::Of(whose) if whose.settled => {
            format!("This machine's own sandbox is {}.", whose.slug)
        }
        Standing::Of(whose) if allowed => {
            format!(
                "This machine's own sandbox, {}, is being set up.",
                whose.slug
            )
        }
        Standing::Due if allowed => {
            "The first person to sign in on this machine gets a sandbox on it.".to_string()
        }
        _ => "This machine sets up no sandbox of its own.".to_string(),
    });
    Ok(())
}

/// `ic os own-sandbox claim <slug> --sandbox <id> --account <who>`: it is this person's from here on. The platform has its
/// row and no container is made yet, so its first windows are already the owner's own apps, on this machine's kernel, which
/// windows need. What the owner changes of that later stands: claiming it again changes nothing.
pub fn claim(slug: &str, sandbox: &str, account: &str) -> Result<()> {
    if screen::from_an_agent() {
        bail!("This machine's own sandbox is for whoever signs in at it.");
    }
    if !crate::sandbox::is_slug(slug) {
        bail!("{slug:?} is not a sandbox slug.");
    }
    if claimed(&Paths::here(), &policy::current(), slug, sandbox, account)? {
        crate::ui::done(&format!("{slug} is this machine's own sandbox."));
    }
    Ok(())
}

/// Whether it was anybody's only now.
fn claimed(
    paths: &Paths,
    policy: &Policy,
    slug: &str,
    sandbox: &str,
    account: &str,
) -> Result<bool> {
    match standing(paths) {
        Standing::Due if policy.own_sandbox => {}
        Standing::Of(whose) if whose.account == account && whose.sandbox == sandbox => {
            return Ok(false)
        }
        _ => {
            return Err(Fail(
                "This machine sets up no sandbox of its own any more.".to_string(),
            ))
        }
    }
    // Trust first: a power cut in between leaves it to be claimed again, and not a sandbox without its trust.
    policy::keep_trust(paths, slug, true)?;
    screen::keep(paths, slug, screen::Leave::Trusted)?;
    keep(
        paths,
        &Whose {
            account: account.to_string(),
            sandbox: sandbox.to_string(),
            slug: slug.to_string(),
            settled: false,
        },
    )?;
    Ok(true)
}

/// The machine's own, made or not.
pub(super) fn slug_of(paths: &Paths) -> Option<String> {
    match standing(paths) {
        Standing::Of(whose) => Some(whose.slug),
        _ => None,
    }
}

/// Whether `slug` is this machine's own and was not made yet, for all anybody can tell.
pub fn is_unfinished(slug: &str) -> bool {
    unfinished(&Paths::here(), slug)
}

fn unfinished(paths: &Paths, slug: &str) -> bool {
    matches!(standing(paths), Standing::Of(whose) if whose.slug == slug && !whose.settled)
}

/// `ic os own-sandbox settle`: nothing of it is left to do here.
pub fn settle() -> Result<()> {
    settled(&Paths::here())
}

fn settled(paths: &Paths) -> Result<()> {
    match standing(paths) {
        Standing::Of(whose) if !whose.settled => keep(
            paths,
            &Whose {
                settled: true,
                ..whose
            },
        ),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const COMPUTER: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    /// What the platform is asked for it, by the Blood ic too.
    const REQUEST: &str = "1a528153-c0dd-8ee8-ae14-b442661d3117";

    /// A desktop just installed.
    fn installed() -> (tempfile::TempDir, Paths) {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        std::fs::create_dir_all(paths.own_sandbox().parent().unwrap()).unwrap();
        std::fs::write(paths.own_sandbox(), r#"{ "due": true }"#).unwrap();
        (dir, paths)
    }

    fn wanted(paths: &Paths, allowed: bool) -> bool {
        body(&standing(paths), allowed, || Ok(Value::Null)).unwrap()["wanted"] == true
    }

    #[test]
    fn a_computer_asks_for_the_same_sandbox_after_every_install() {
        let named = computer(&json!({ "Computer": { "id": COMPUTER, "model": "" } })).unwrap();
        assert_eq!(named, json!({ "request": REQUEST, "name": "PC" }));
        assert_ne!(request_of("b"), REQUEST);
        assert!(computer(&json!("Done")).is_err());
    }

    #[test]
    fn the_first_to_sign_in_has_it_trusted_before_it_is_made_and_nobody_after() {
        let (_dir, paths) = installed();
        let policy = Policy::default();
        assert!(wanted(&paths, true) && !wanted(&paths, false));
        assert!(claimed(&paths, &policy, "box", "s1", "ann").unwrap());
        assert!(screen::grants(&paths).trusted.contains("box"));
        let owner = super::super::read_json(&paths.policy_owner()).unwrap();
        assert_eq!(owner, json!({ "trusted": ["box"] }));
        // Hers to finish, and what she changed meanwhile stands.
        policy::keep_trust(&paths, "box", false).unwrap();
        assert!(!claimed(&paths, &policy, "box", "s1", "ann").unwrap());
        let owner = super::super::read_json(&paths.policy_owner()).unwrap();
        assert_eq!(owner, json!({ "trusted": [] }));
        assert!(wanted(&paths, true));
        assert!(claimed(&paths, &policy, "other", "s2", "bob").is_err());
        assert!(claimed(&paths, &policy, "other", "s2", "ann").is_err());
        assert!(unfinished(&paths, "box") && !unfinished(&paths, "other"));
        settled(&paths).unwrap();
        settled(&paths).unwrap();
        assert!(!wanted(&paths, true) && !unfinished(&paths, "box"));
        assert!(claimed(&paths, &policy, "other", "s2", "bob").is_err());
    }

    #[test]
    fn none_is_made_where_the_policy_says_so_or_nothing_was_promised() {
        let (_dir, paths) = installed();
        let without = Policy {
            own_sandbox: false,
            ..Policy::default()
        };
        assert!(claimed(&paths, &without, "box", "s1", "ann").is_err());
        for held in ["{}", "nonsense", r#"{"account":"ann"}"#] {
            std::fs::write(paths.own_sandbox(), held).unwrap();
            assert!(!wanted(&paths, true), "{held}");
        }
        settled(&paths).unwrap();
        assert_eq!(standing(&paths), Standing::Over);
    }
}
