//! INTO A SANDBOX ON THIS COMPUTER: a picture or a recording written into its workspace, under `Screenshots`, as whoever its
//! files belong to; and the text on a picture, read by the sandbox's own `ocr`.

use std::io::Read;
use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::state::AppState;

/// A sandbox a picture can go to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Destination {
    pub id: String,
    #[serde(skip)]
    pub slug: String,
    pub name: String,
    pub image: Option<String>,
}

/// The sandboxes of the person's that are on this computer, `chosen` first, else the one the computer came with, else one
/// that is awake. `listed` is `ic sandbox list --json`. Pure.
fn ordered(
    listed: &Value,
    roster: &[(String, String, Option<String>)],
    chosen: Option<&str>,
    own: Option<&str>,
) -> Vec<Destination> {
    let mut all: Vec<(u8, Destination)> = listed
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| {
            let id = row["platformId"].as_str()?;
            // One that is somebody else's on this computer is not theirs to put anything in.
            let (_, name, image) = roster.iter().find(|(listed, ..)| listed == id)?;
            let rank = match id {
                id if Some(id) == chosen => 0,
                id if Some(id) == own => 1,
                _ if row["running"] == true => 2,
                _ => 3,
            };
            let there = Destination {
                id: id.to_string(),
                slug: row["slug"].as_str()?.to_string(),
                name: name.clone(),
                image: image.clone(),
            };
            Some((rank, there))
        })
        .collect();
    all.sort_by_key(|(rank, _)| *rank);
    all.into_iter().map(|(_, there)| there).collect()
}

/// Blocks, for as long as `ic` takes to answer.
pub fn destinations(app: &AppHandle, chosen: Option<&str>) -> Vec<Destination> {
    let sandboxes = app.state::<AppState>().roster().sandboxes;
    let roster: Vec<_> = sandboxes
        .into_iter()
        .map(|entry| (entry.id, entry.name, entry.image))
        .collect();
    let own = crate::own_sandbox::own(app).filter(|own| own.making.is_none());
    ordered(
        &super::super::places::local_sandboxes(),
        &roster,
        chosen,
        own.as_ref().map(|own| own.id.as_str()),
    )
}

/* WHAT IS RUN IN IT. */

/// Takes `$1` as a name and its input as the file: written beside its place and moved there whole, under the first name
/// that is free, which it says.
const TAKES: &str = r#"set -e
umask 022
mkdir -p /work/Screenshots
cd /work/Screenshots
stem=${1%.*} end=${1##*.} name=$1 nth=2
while [ -e "$name" ] || [ -L "$name" ]; do name="$stem-$nth.$end" nth=$((nth + 1)); done
cat > ".$name.part"
mv ".$name.part" "$name"
printf %s "$name""#;

/// Reads the text on the picture that is its input. 2 where the sandbox has nothing to read with.
const READS: &str = r#"command -v ocr > /dev/null && ocr --check > /dev/null 2>&1 || exit 2
held=$(mktemp -d) && trap 'rm -rf "$held"' EXIT
cat > "$held/picture.png" && ocr "$held/picture.png""#;

#[derive(Debug, PartialEq, Eq)]
enum Trouble {
    /// It is stopped, or put to sleep.
    Asleep,
    Said(i32, String),
}

/// How long a word with a running sandbox may take.
const ASKS: Duration = Duration::from_secs(20);
/// How long one may take to start.
const STARTS: Duration = Duration::from_secs(180);

fn trouble(code: Option<i32>, said: &str) -> Trouble {
    let is_still = ["is not running", "is paused"]
        .iter()
        .any(|word| said.contains(word));
    if is_still {
        return Trouble::Asleep;
    }
    let last = said.lines().rfind(|line| !line.trim().is_empty());
    Trouble::Said(
        code.unwrap_or(-1),
        last.unwrap_or("Docker did not say why.").trim().to_string(),
    )
}

/// `docker exec`, with `from` as its input. As `user`, where one is given.
fn exec(
    slug: &str,
    user: Option<&str>,
    script: &str,
    given: &str,
    from: impl Read,
) -> Result<String, Trouble> {
    let mut command = crate::scripts::docker_command();
    command.args(["exec", "-i"]);
    if let Some(user) = user {
        command.args(["-u", user]);
    }
    let container = format!("intentic-sandbox-{slug}");
    command
        .args([&container, "sh", "-c", script, "sh", given])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let not_started = |error: std::io::Error| Trouble::Said(-1, error.to_string());
    let mut child = command.spawn().map_err(not_started)?;
    let mut from = from;
    // A sandbox that is asleep hangs up at once: what it says of that is the answer, not the pipe that broke.
    let written = child
        .stdin
        .take()
        .map(|mut to| std::io::copy(&mut from, &mut to));
    let ended = child.wait_with_output().map_err(not_started)?;
    if ended.status.success() && written.is_some_and(|written| written.is_ok()) {
        return Ok(String::from_utf8_lossy(&ended.stdout).into_owned());
    }
    Err(trouble(
        ended.status.code(),
        &String::from_utf8_lossy(&ended.stderr),
    ))
}

/// Who the files of its workspace belong to, as `docker exec -u` takes it.
fn owner(slug: &str) -> Result<String, Trouble> {
    let mut command = crate::scripts::docker_command();
    let container = format!("intentic-sandbox-{slug}");
    command.args(["exec", &container, "stat", "-c", "%u:%g", "/work"]);
    let ran = crate::scripts::capture("docker exec", command, ASKS)
        .map_err(|silence| Trouble::Said(-1, format!("Docker didn't answer: {silence}")))?;
    if !ran.success {
        return Err(trouble(None, &ran.stderr));
    }
    Ok(ran.stdout.trim().to_string())
}

/// Runs `work` in `slug`, which is woken for it where it sleeps: `waking` hears so first.
fn awake<T>(
    slug: &str,
    waking: impl Fn(),
    mut work: impl FnMut() -> Result<T, Trouble>,
) -> Result<T, Trouble> {
    match work() {
        Err(Trouble::Asleep) => {
            waking();
            crate::scripts::ic_answer(&["sandbox", "start", slug], STARTS)
                .map_err(|why| Trouble::Said(-1, why))?;
            work()
        }
        done => done,
    }
}

fn why(trouble: Trouble) -> String {
    match trouble {
        Trouble::Asleep => "It did not start.".into(),
        Trouble::Said(_, why) => why,
    }
}

/// Writes what `opens` gives into the workspace of `slug`, called `name`. Where it is there, from its workspace's top.
/// Blocks.
pub fn put<R: Read>(
    slug: &str,
    name: &str,
    opens: impl Fn() -> std::io::Result<R>,
    waking: impl Fn(),
) -> Result<String, String> {
    let work = || {
        let owner = owner(slug)?;
        let from = opens().map_err(|error| Trouble::Said(-1, error.to_string()))?;
        exec(slug, Some(&owner), TAKES, name, from)
    };
    let called = awake(slug, waking, work).map_err(why)?;
    Ok(format!("Screenshots/{called}"))
}

/// The text on `png`; none where the sandbox cannot read any. Blocks.
pub fn read(slug: &str, png: &[u8], waking: impl Fn()) -> Result<Option<String>, String> {
    match awake(slug, waking, || exec(slug, None, READS, "", png)) {
        Ok(text) => Ok(Some(text.trim().to_string())),
        Err(Trouble::Said(2, _)) => Ok(None),
        Err(trouble) => Err(why(trouble)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ids(chosen: Option<&str>, own: Option<&str>) -> Vec<String> {
        let listed = json!([
            { "slug": "nap", "platformId": "a", "running": false },
            { "slug": "up", "platformId": "b", "running": true },
            { "slug": "own", "platformId": "c", "running": false },
            { "slug": "theirs", "platformId": "d", "running": true },
            { "slug": "nobodys", "platformId": null, "running": true },
        ]);
        let roster = ["a", "b", "c"].map(|id| (id.to_string(), id.to_uppercase(), None));
        let all = ordered(&listed, &roster, chosen, own);
        all.into_iter().map(|there| there.id).collect()
    }

    #[test]
    fn the_one_chosen_comes_first_then_the_computers_own_then_one_awake() {
        assert_eq!(ids(None, None), ["b", "a", "c"]);
        assert_eq!(ids(None, Some("c")), ["c", "b", "a"]);
        assert_eq!(ids(Some("a"), Some("c")), ["a", "c", "b"]);
        // Chosen once, and gone from this computer since.
        assert_eq!(ids(Some("z"), None), ["b", "a", "c"]);
    }

    #[test]
    fn a_sandbox_that_sleeps_is_told_from_one_that_failed() {
        let stopped = "Error response from daemon: container 3f is not running\n";
        assert_eq!(trouble(Some(1), stopped), Trouble::Asleep);
        assert_eq!(
            trouble(
                Some(1),
                "sh: 1: cannot create .a.png.part: No space left on device\n\n"
            ),
            Trouble::Said(
                1,
                "sh: 1: cannot create .a.png.part: No space left on device".into()
            )
        );
    }

    /// What the sandbox's own shell does with it, tried here with a folder in the workspace's place.
    #[test]
    fn a_file_is_put_whole_under_a_name_that_is_free() {
        let work = std::env::temp_dir().join(format!("capture-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&work).unwrap();
        let script = TAKES.replace("/work", &work.display().to_string());
        let put = |bytes: &'static [u8]| {
            let mut child = std::process::Command::new("sh")
                .args(["-c", &script, "sh", "a b.png"])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            std::io::copy(&mut &*bytes, &mut child.stdin.take().unwrap()).unwrap();
            String::from_utf8(child.wait_with_output().unwrap().stdout).unwrap()
        };
        assert_eq!(
            (put(b"one"), put(b"two")),
            ("a b.png".into(), "a b-2.png".into())
        );
        let there = |name: &str| std::fs::read(work.join("Screenshots").join(name)).unwrap();
        assert_eq!(
            (there("a b.png"), there("a b-2.png")),
            (b"one".to_vec(), b"two".to_vec())
        );
        assert_eq!(
            std::fs::read_dir(work.join("Screenshots")).unwrap().count(),
            2
        );
        std::fs::remove_dir_all(&work).unwrap();
    }
}
