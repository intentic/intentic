//! WHY A HANDED-OVER SETUP FAILED, AS AN EVENT MAY CARRY IT: the run's last words as its reason, and its stop block read
//! into properties of its own (`problem`, `fix`, how many things were in the way), all of it scrubbed of the home folder,
//! the account, addresses, the setup code and any path. A headline alone says nothing: "1 thing is in the way:" reached
//! the funnel with the thing itself cut off (2026-11-21). The sandbox verbs of This device scrub theirs by the same rules
//! in the page (src/device/failure/failureDetail.ts). Pure.

use std::sync::LazyLock;

use regex::Regex;
use serde_json::{json, Map, Value};

/// What may never be sent of a run: the account's home folder and the code the setup ran on.
#[derive(Debug, Clone, Copy, Default)]
pub struct Hide<'a> {
    pub home: Option<&'a str>,
    pub code: Option<&'a str>,
}

/// What a failed run said: its last error line, its stop block whole, the requirement row that failed, and security
/// software's requirement where one was raised.
#[derive(Debug, Clone, Default)]
pub struct Said {
    pub line: Option<String>,
    pub block: Option<String>,
    pub row: Option<String>,
    pub blocked: Option<String>,
}

const REASON_CHARS: usize = 300;

fn pattern(text: &str) -> Regex {
    Regex::new(text).expect("a pattern written here compiles")
}

static EMAIL: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"[A-Za-z0-9_.%+-]+@[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+"));
/// Somebody's home folder where the run's own was not known: a Windows profile, or a Unix home, up to the next separator.
static ANY_HOME: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r#"(?i)\b[a-z]:[\\/]Users[\\/][^\\/\s"']+|/(?:home|Users)/[^/\s"']+"#)
});
/// A Windows profile folder the text names itself, up to the separator after it. Its name may have a space in it (the
/// reader of 2026-10-12 was "prf game"), where [`ANY_HOME`] stops and would send the rest of the name.
static PROFILE: LazyLock<Regex> =
    LazyLock::new(|| pattern(r#"(?i)(\b[a-z]:[\\/]Users[\\/][^\\/"'<>|:*?\r\n]+)[\\/]"#));
/// Any path left once the home folder is `~`: a drive path, a share, `~\…`, or an absolute Unix path of two parts or more.
static PATHS: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r#"\b[A-Za-z]:[\\/][^\s"'<>|]*|\\\\[^\s"'<>|\\]+\\[^\s"'<>|]*|~[\\/][^\s"'<>|]*|/(?:[A-Za-z0-9_.@+-]+/)+[A-Za-z0-9_.@+-]*"#,
    )
});
/// The scripts' sentence for a refused program (scripts-kit's Get-IntenticSecurityAdvice `Suspect`), naming the product
/// where Security Center names one, and the machine agent's own (agent_install.rs).
static SECURITY: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?i)Security software (?:on this PC(?: \(([^)\r\n]{1,80})\))? may be blocking|is blocking)",
    )
});
/// WSL unable to read the distro's account database (`CreateProcessParseCommon:…: getpwnam(root) failed 5`).
static USER_LOOKUP: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)getpwnam\([^)]*\) failed"));
/// A list's item (`  1. WSL`), and the two labelled lines under a headline or an item.
static ITEM: LazyLock<Regex> = LazyLock::new(|| pattern(r"^\d+\.\s+(.+)$"));
static LABELLED: LazyLock<Regex> = LazyLock::new(|| pattern(r"^(problem|fix):\s*(.*)$"));

/// Every match of `what` that `fits` (the match, and the characters on either side of it), as `with`.
fn replaced(
    text: &str,
    what: &Regex,
    with: &str,
    fits: impl Fn(&str, Option<char>, Option<char>) -> bool,
) -> String {
    let mut told = String::new();
    let (mut copied, mut from) = (0, 0);
    while let Some(found) = what.find_at(text, from) {
        let before = text[..found.start()].chars().next_back();
        let after = text[found.end()..].chars().next();
        if !found.is_empty() && fits(found.as_str(), before, after) {
            told.push_str(&text[copied..found.start()]);
            told.push_str(with);
            copied = found.end();
            from = found.end();
        } else {
            from = found.start()
                + text[found.start()..]
                    .chars()
                    .next()
                    .map_or(1, char::len_utf8);
        }
        if from > text.len() {
            break;
        }
    }
    told.push_str(&text[copied..]);
    told
}

fn word(c: Option<char>, more: &str) -> bool {
    c.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_' || more.contains(c))
}

/// This account's home folder, read off a path inside it (the run's transcript, `~/.intentic/logs/…`).
pub fn home_of(log: Option<&str>) -> Option<&str> {
    let log = log?;
    let at = [
        r"\.intentic\",
        "/.intentic/",
        r"\.intentic/",
        r"/.intentic\",
    ]
    .iter()
    .filter_map(|folder| log.find(folder))
    .min()?;
    Some(&log[..at]).filter(|home| !home.is_empty())
}

/// A reason as an event may carry it: the home folder said as `~` (either slash, any case, as Windows reads it), the
/// account it is named for as `<user>` (a requirement's sentences name the Windows account), no email address and no
/// setup code, on one line and at most 300 characters.
pub fn scrub_reason(text: &str, hide: Hide) -> String {
    let one_line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    // The address first: its local part is often the account's own name, which would leave the rest of it behind.
    let mut said = EMAIL.replace_all(&one_line, "<email>").into_owned();
    if let Some(home) = hide.home.filter(|home| home.chars().count() > 3) {
        let parts: Vec<String> = home.split(['\\', '/']).map(regex::escape).collect();
        let named = pattern(&format!("(?i){}", parts.join(r"[\\/]")));
        said = named.replace_all(&said, "~").into_owned();
        let account = home.rsplit(['\\', '/']).next().unwrap_or_default();
        if account.chars().count() >= 3 {
            let account = pattern(&format!("(?i){}", regex::escape(account)));
            said = replaced(&said, &account, "<user>", |_, before, after| {
                !word(before, ".-") && !word(after, "-")
            });
        }
    }
    said = replaced(&said, &ANY_HOME, "~", |found, before, _| {
        !found.starts_with('/') || !word(before, ".~")
    });
    if let Some(code) = hide.code.filter(|code| code.chars().count() >= 4) {
        said = said.replace(code, "<code>");
    }
    if said.chars().count() > REASON_CHARS {
        let kept: String = said.chars().take(REASON_CHARS - 1).collect();
        return format!("{kept}…");
    }
    said
}

/// Words a run said, fit to send: [`scrub_reason`], with the home given, else read off the text itself, and then any path
/// at all taken out. A URL's own slashes, `npipe:////./pipe/…` and `ghcr.io/intentic/sandbox` are no paths: each is
/// preceded by a word, a dot, a colon or a slash.
fn scrub_detail(text: &str, hide: Hide) -> String {
    let home = hide
        .home
        .or_else(|| Some(PROFILE.captures(text)?.get(1)?.as_str()));
    let said = scrub_reason(text, Hide { home, ..hide });
    replaced(&said, &PATHS, "<path>", |found, before, _| {
        !found.starts_with('/') || !word(before, ".~:/\\-")
    })
}

/// One item of a stop block: its numbered title where the block is a list, and what it says went wrong and to do.
#[derive(Debug, Default, PartialEq, Eq)]
struct Item {
    title: Option<String>,
    problem: Option<String>,
    fix: Option<String>,
}

/// The items of a stop block, in order: a block that is no list is one item. Lines that are neither are skipped.
fn stop_items(block: &str) -> Vec<Item> {
    let mut items: Vec<Item> = Vec::new();
    for line in block.lines().map(str::trim) {
        if let Some(item) = ITEM.captures(line) {
            items.push(Item {
                title: Some(item[1].trim().to_string()),
                ..Item::default()
            });
            continue;
        }
        let Some(labelled) = LABELLED.captures(line) else {
            continue;
        };
        let problem = &labelled[1] == "problem";
        let taken = |item: &Item| (if problem { &item.problem } else { &item.fix }).is_some();
        if items.last().is_none_or(taken) {
            items.push(Item::default());
        }
        if let Some(item) = items.last_mut() {
            let slot = if problem {
                &mut item.problem
            } else {
                &mut item.fix
            };
            *slot = Some(labelled[2].trim().to_string());
        }
    }
    items.retain(|item| item.problem.is_some() || item.fix.is_some());
    items
}

/// A failure's detail from everything it said: its problem and fix lines, scrubbed (`1. <title>: <problem> | 2. …` for a
/// list), how many items a list had, security software where a line names it, and its cause where it is one counted by
/// kind: Windows' sockets out of buffers under WSL (WSAENOBUFS, a VPN's or a network filter's driver), and WSL unable to
/// look up the account it runs as.
fn failure_detail(said: &str, hide: Hide) -> Map<String, Value> {
    let mut detail = Map::new();
    let items = stop_items(said);
    let list = items.iter().any(|item| item.title.is_some());
    let line = |index: usize, title: Option<&String>, text: Option<&String>| {
        let number = list.then(|| format!("{}.", index + 1));
        let title = title.map(|title| format!("{title}:"));
        let parts = [number, title, text.cloned()];
        parts
            .into_iter()
            .flatten()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    };
    let problems =
        items
            .iter()
            .enumerate()
            .map(|(index, item)| match (&item.problem, &item.title) {
                (None, None) => String::new(),
                _ => line(index, item.title.as_ref(), item.problem.as_ref()),
            });
    let fixes = items.iter().enumerate().map(|(index, item)| {
        item.fix
            .as_ref()
            .map_or(String::new(), |fix| line(index, None, Some(fix)))
    });
    for (key, parts) in [
        ("problem", problems.collect::<Vec<_>>()),
        ("fix", fixes.collect()),
    ] {
        let told: Vec<String> = parts.into_iter().filter(|part| !part.is_empty()).collect();
        let told = scrub_detail(&told.join(" | "), hide);
        if !told.is_empty() {
            detail.insert(key.into(), json!(told));
        }
    }
    if list {
        detail.insert("problemCount".into(), json!(items.len()));
    }
    if let Some(security) = SECURITY.captures(said) {
        detail.insert("blockedBy".into(), json!("security-software"));
        let product = security.get(1).map(|product| product.as_str().trim());
        if let Some(product) = product.filter(|product| !product.is_empty()) {
            detail.insert("securityProduct".into(), json!(product));
        }
    }
    if said.to_ascii_lowercase().contains("0x80072747") {
        detail.insert("cause".into(), json!("winsock-buffers"));
    } else if USER_LOOKUP.is_match(said) {
        detail.insert("cause".into(), json!("wsl-user-lookup"));
    }
    detail
}

/// A failed run's facts from what it said: the row that failed, else its last error line, is its reason; its stop block,
/// that row and security software's requirement are read for its detail.
pub fn failure_facts(said: &Said, hide: Hide) -> Map<String, Value> {
    let everything: Vec<&str> = [&said.block, &said.row, &said.blocked]
        .into_iter()
        .filter_map(Option::as_deref)
        .collect();
    let mut facts = failure_detail(&everything.join("\n"), hide);
    let headline = said.row.as_deref().or(said.line.as_deref());
    let reason = headline.map_or(String::new(), |headline| scrub_reason(headline, hide));
    if !reason.is_empty() {
        facts.insert("reason".into(), json!(reason));
    }
    facts
}

#[cfg(test)]
mod tests {
    use super::*;

    // The failures the funnel heard only the headline of (2026-11-21), as ic and the scripts print them whole.

    fn detail(said: &str) -> Value {
        Value::Object(failure_detail(said, Hide::default()))
    }

    #[test]
    fn a_problem_and_fix_are_read_apart_from_a_stop_block_that_is_no_list() {
        let block = [
            "ic was downloaded but not installed, and no copy is installed.",
            r"problem: the downloaded ic was removed from C:\Users\Ann Smith\.intentic\bin\ic.download.exe as soon as it arrived. Security software on this PC (Norton 360) may be blocking ic.download.exe.",
            r"fix:     ask whoever manages Norton 360 on this PC (at work, your IT) to allow the folder C:\Users\Ann Smith\.intentic\bin, then run the same command again.",
        ]
        .join("\n");
        assert_eq!(
            detail(&block),
            json!({
                "problem": "the downloaded ic was removed from <path> as soon as it arrived. Security software on this PC (Norton 360) may be blocking ic.download.exe.",
                "fix": "ask whoever manages Norton 360 on this PC (at work, your IT) to allow the folder <path> then run the same command again.",
                "blockedBy": "security-software",
                "securityProduct": "Norton 360",
            })
        );
    }

    #[test]
    fn every_item_of_a_list_is_carried_numbered_with_its_title() {
        let block = [
            "2 things are in the way:",
            "1. WSL",
            "problem: WSL is not installed.",
            "fix:     run wsl --install as administrator.",
            "2. Virtualization",
            "problem: virtualization is off in the firmware.",
            "fix:     turn it on in the BIOS.",
        ]
        .join("\n");
        assert_eq!(
            detail(&block),
            json!({
                "problem": "1. WSL: WSL is not installed. | 2. Virtualization: virtualization is off in the firmware.",
                "fix": "1. run wsl --install as administrator. | 2. turn it on in the BIOS.",
                "problemCount": 2,
            })
        );
        assert_eq!(
            stop_items("found 1 problem — fix them and re-run the same command:\n1. docker\nproblem: p\nfix: f"),
            [Item {
                title: Some("docker".into()),
                problem: Some("p".into()),
                fix: Some("f".into()),
            }]
        );
    }

    #[test]
    fn a_detail_is_scrubbed_of_the_account_a_code_and_any_path_and_capped() {
        let said = format!(
            "x\nproblem: ann@example.com on k7Q2xPz9 at /home/ann/.intentic/a.log for ann\nfix: {}",
            "y".repeat(400)
        );
        let hide = Hide {
            home: Some("/home/ann"),
            code: Some("k7Q2xPz9"),
        };
        let detail = failure_detail(&said, hide);
        assert_eq!(detail["problem"], "<email> on <code> at <path> for <user>");
        assert_eq!(detail["fix"].as_str().unwrap().chars().count(), 300);
    }

    #[test]
    fn security_software_is_named_only_where_security_center_named_one() {
        let unnamed = detail("problem: Windows refused to start it. Security software on this PC may be blocking ic.download.exe.");
        assert_eq!(unnamed["blockedBy"], "security-software");
        assert_eq!(unnamed.get("securityProduct"), None);
        assert_eq!(
            detail("Security software is blocking intentic-machine.exe")["blockedBy"],
            "security-software"
        );
    }

    #[test]
    fn wsls_out_of_buffers_and_its_failed_account_lookup_are_counted_by_kind() {
        assert_eq!(
            detail("the engine stopped as it started (exit -1): Kod błędu: Wsl/Service/0x80072747")
                ["cause"],
            "winsock-buffers"
        );
        assert_eq!(
            detail("<3>WSL (12) ERROR: CreateProcessParseCommon:1067: getpwnam(root) failed 5")
                ["cause"],
            "wsl-user-lookup"
        );
        assert_eq!(detail("anything else"), json!({}));
        assert_eq!(detail(""), json!({}));
    }

    #[test]
    fn the_failed_row_else_the_error_line_is_the_reason() {
        let said = Said {
            line: Some("error: 1 thing is in the way:".into()),
            block: Some("1 thing is in the way:\n1. WSL\nproblem: p\nfix: f".into()),
            ..Said::default()
        };
        assert_eq!(
            Value::Object(failure_facts(&said, Hide::default())),
            json!({ "reason": "error: 1 thing is in the way:", "problem": "1. WSL: p", "fix": "1. f", "problemCount": 1 })
        );
        let row = Said {
            row: Some("the row said so".into()),
            ..said
        };
        assert_eq!(
            failure_facts(&row, Hide::default())["reason"],
            "the row said so"
        );
        assert!(failure_facts(&Said::default(), Hide::default()).is_empty());
    }

    #[test]
    fn the_home_folder_is_known_by_the_runs_own_transcript() {
        assert_eq!(
            home_of(Some(
                r"C:\Users\Ann Smith\.intentic\logs\desktop-setup-20261008-101500.log"
            )),
            Some(r"C:\Users\Ann Smith")
        );
        assert_eq!(
            home_of(Some("/home/ann/.intentic/logs/desktop-setup.log")),
            Some("/home/ann")
        );
        assert_eq!(home_of(None), None);
        assert_eq!(home_of(Some("/tmp/intentic-desktop-setup.log")), None);
    }

    #[test]
    fn a_reason_is_sent_without_the_home_folder_the_account_an_address_or_the_code_and_short() {
        let home = Hide {
            home: Some(r"C:\Users\Ann Smith"),
            code: None,
        };
        assert_eq!(
            scrub_reason(
                r"intentic-launch.exe did not answer. Details: c:\users\ann smith\.intentic\machine\machine.log",
                home
            ),
            r"intentic-launch.exe did not answer. Details: ~\.intentic\machine\machine.log"
        );
        assert_eq!(
            scrub_reason(
                "Ann Smith does not have permission to use Docker on this PC yet.",
                home
            ),
            "<user> does not have permission to use Docker on this PC yet."
        );
        let code = Hide {
            home: None,
            code: Some("k7Q2xPz9"),
        };
        assert_eq!(
            scrub_reason("signed in as ann.smith@example.com on code k7Q2xPz9", code),
            "signed in as <email> on code <code>"
        );
        // A home the run's transcript did not name is still taken out, up to its next separator.
        assert_eq!(
            scrub_reason(
                r"could not read C:\Users\bob\x.json or /home/eve/.config",
                Hide::default()
            ),
            r"could not read ~\x.json or ~/.config"
        );
        let long = scrub_reason(
            &format!("error: {}\n\n  and more", "x".repeat(400)),
            Hide::default(),
        );
        assert_eq!(long.chars().count(), 300);
        assert!(long.ends_with('…'));
        assert_eq!(scrub_reason("one\n  two", Hide::default()), "one two");
    }

    #[test]
    fn an_address_and_an_image_are_not_paths() {
        assert_eq!(
            scrub_detail(
                "see https://intentic.dev/docs/docker for ghcr.io/intentic/sandbox:stable, not /etc/docker/daemon.json",
                Hide::default()
            ),
            "see https://intentic.dev/docs/docker for ghcr.io/intentic/sandbox:stable, not <path>"
        );
    }
}
