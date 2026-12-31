//! What happened around the agent's words, as the web's phone transcript draws it (`transcript/notices`,
//! `models/conversations/transcript/sandboxNotice.ts`): a sandbox notice in the reader's language, said from its code
//! and facts where this build knows the code (its English text otherwise); a turn's receipt, the notices it counts
//! behind one line; what arrived for the agent (a report, a message, a watch that fired), alone or as the block a
//! fleet's back-to-back reports make; news of a subagent; an answered need; a message the sandbox composed; and the
//! smaller things an agent's row ends on (a background job, a review's findings, the documents it made).

use super::failures::{self, Failure};
use super::layout::{Context, Receipt, notice_code};
use super::row::{
    HANG, PART_ARRIVAL, PART_DETAILS, PART_MEMBERS, PART_PROMPT, PART_RECEIPT, chevron, clock, cut,
    elapsed, folds, glyph, mono,
};
use crate::render::catalog as w;
use crate::render::words::{Arg, Word};
use crate::render::{
    ACT_FOLD, ACT_TARGET, Builder, META, SPAN_BOLD, SPAN_END, SPAN_INDENT, SPAN_OUTPUT, SPAN_PRESS,
    SPAN_SIZE, SPAN_TONE, TONE_CONTENT, TONE_DANGER, TONE_LINK, TONE_MUTED, TONE_SUBTLE,
    TONE_SUCCESS, TONE_WARNING, press,
};
use crate::wire::providers::NATIVE_PROVIDERS;
use crate::wire::transcript::{
    AgentWords, ChildBlocker, ChildNews, NoticeAction, Role, SandboxSender, Speaker, TranscriptRow,
};
use serde_json::{Map, Value};

const SUBJECT_CHARS: usize = 120;
const GIST_CHARS: usize = 72;
const NAME_CHARS: usize = 48;
// How much of the sandbox's own words a line says before its words are opened.
const OPENING_CHARS: usize = 120;

type Params = Map<String, Value>;

pub(super) fn params(row: &TranscriptRow) -> Option<&Params> {
    row.notice_code.as_ref()?.get("params")?.as_object()
}

pub(super) fn text<'a>(params: Option<&'a Params>, name: &str) -> Option<&'a str> {
    params?.get(name)?.as_str()
}

pub(super) fn number(params: Option<&Params>, name: &str) -> Option<i64> {
    params?.get(name)?.as_f64().map(|value| value as i64)
}

fn flag(params: Option<&Params>, name: &str) -> bool {
    params
        .and_then(|params| params.get(name))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

/// The notice's line in the reader's language, said from its code; `false`, with nothing written, where only its
/// own text can say it (a code this build does not know, a provider it has no name for). In git's words, or the web's
/// `plain` ones for a hands-off sandbox (`LAND_WORDS`).
pub fn said(builder: &mut Builder, row: &TranscriptRow, plain: bool) -> bool {
    let Some(code) = notice_code(row) else {
        return false;
    };
    let params = params(row);
    let fixed: Option<&Word> = match code {
        "compacted" => Some(&w::CHAT_SANDBOX_NOTICE_COMPACTED),
        "stopped" => Some(&w::CHAT_SANDBOX_NOTICE_STOPPED),
        "questionDismissed" => Some(&w::CHAT_SANDBOX_NOTICE_QUESTION_DISMISSED),
        "planApproved" => Some(&w::CHAT_SANDBOX_NOTICE_PLAN_APPROVED),
        "keptPlanning" => Some(&w::CHAT_SANDBOX_NOTICE_KEPT_PLANNING),
        "restartInterrupted" => Some(&w::CHAT_SANDBOX_NOTICE_RESTART_INTERRUPTED),
        "landHeld" => Some(if plain {
            &w::CHAT_SANDBOX_NOTICE_MAKER_LAND_HELD
        } else {
            &w::CHAT_SANDBOX_NOTICE_DEVELOPER_LAND_HELD
        }),
        "intoParent" => Some(if plain {
            &w::CHAT_SANDBOX_NOTICE_MAKER_INTO_PARENT
        } else {
            &w::CHAT_SANDBOX_NOTICE_DEVELOPER_INTO_PARENT
        }),
        _ => None,
    };
    if let Some(word) = fixed {
        builder.say(word, &[]);
        return true;
    }
    let s = |name| Arg::S(text(params, name).unwrap_or(""));
    match code {
        "landed" => {
            let land = params.is_some_and(|params| params.contains_key("land"));
            builder.say(
                match (plain, land) {
                    (false, false) => &w::CHAT_SANDBOX_NOTICE_DEVELOPER_LANDED,
                    (false, true) => &w::CHAT_SANDBOX_NOTICE_DEVELOPER_HOME_LANDED,
                    (true, false) => &w::CHAT_SANDBOX_NOTICE_MAKER_LANDED,
                    (true, true) => &w::CHAT_SANDBOX_NOTICE_MAKER_HOME_LANDED,
                },
                &[],
            );
            if let Some(deps) = number(params, "deps").filter(|deps| *deps > 0) {
                builder.push(" ");
                let word = if flag(params, "queued") {
                    &w::CHAT_SANDBOX_NOTICE_DEPS_QUEUED
                } else {
                    &w::CHAT_SANDBOX_NOTICE_DEPS_INSTALLING
                };
                builder.count(word, deps, &[]);
            }
        }
        "landConflict" => {
            let files = number(params, "files").unwrap_or(0);
            builder.count(
                if plain {
                    &w::CHAT_SANDBOX_NOTICE_MAKER_LAND_CONFLICT
                } else {
                    &w::CHAT_SANDBOX_NOTICE_DEVELOPER_LAND_CONFLICT
                },
                files,
                &[("count", Arg::N(files)), ("repos", s("repos"))],
            );
        }
        "intoParentClash" => {
            builder.count(
                if plain {
                    &w::CHAT_SANDBOX_NOTICE_MAKER_INTO_PARENT_CLASH
                } else {
                    &w::CHAT_SANDBOX_NOTICE_DEVELOPER_INTO_PARENT_CLASH
                },
                number(params, "files").unwrap_or(0),
                &[],
            );
        }
        "synced" => {
            let commits = number(params, "commits").unwrap_or(0);
            let blocked = text(params, "blocked");
            if commits == 0 && blocked.is_none() {
                return false;
            }
            if commits > 0 {
                if text(params, "cause") == Some("between-tools") {
                    match text(params, "base") {
                        _ if plain => builder.count(
                            &w::CHAT_SANDBOX_NOTICE_MAKER_REBASED_BETWEEN_TOOLS,
                            commits,
                            &[],
                        ),
                        Some(base) => builder.count(
                            &w::CHAT_SANDBOX_NOTICE_DEVELOPER_REBASED_BETWEEN_TOOLS_ON,
                            commits,
                            &[("count", Arg::N(commits)), ("base", Arg::S(base))],
                        ),
                        None => builder.count(
                            &w::CHAT_SANDBOX_NOTICE_DEVELOPER_REBASED_BETWEEN_TOOLS,
                            commits,
                            &[],
                        ),
                    }
                } else {
                    builder.count(
                        if plain {
                            &w::CHAT_SANDBOX_NOTICE_MAKER_REBASED
                        } else {
                            &w::CHAT_SANDBOX_NOTICE_DEVELOPER_REBASED
                        },
                        commits,
                        &[],
                    );
                }
            }
            if let Some(repos) = blocked {
                if commits > 0 {
                    builder.push(" ");
                }
                builder.say(
                    if plain {
                        &w::CHAT_SANDBOX_NOTICE_MAKER_REBASE_BLOCKED
                    } else {
                        &w::CHAT_SANDBOX_NOTICE_DEVELOPER_REBASE_BLOCKED
                    },
                    &[("repos", Arg::S(repos))],
                );
            }
        }
        "watching" => builder.say(
            &w::CHAT_SANDBOX_NOTICE_WATCHING,
            &[("note", s("note")), ("every", s("every"))],
        ),
        "timeSet" => builder.say(
            &w::CHAT_SANDBOX_NOTICE_TIME_SET,
            &[("note", s("note")), ("after", s("after"))],
        ),
        "resumed" => {
            let word = match text(params, "reason").unwrap_or("") {
                "auth" => &w::CHAT_SANDBOX_NOTICE_RESUMED_AUTH,
                "outage" => &w::CHAT_SANDBOX_NOTICE_RESUMED_OUTAGE,
                "offline" => &w::CHAT_SANDBOX_NOTICE_RESUMED_OFFLINE,
                "restart" => &w::CHAT_SANDBOX_NOTICE_RESUMED_RESTART,
                "stopped" => &w::CHAT_SANDBOX_NOTICE_RESUMED_STOPPED,
                "memory" => &w::CHAT_SANDBOX_NOTICE_RESUMED_MEMORY,
                "limit" => &w::CHAT_SANDBOX_NOTICE_RESUMED_LIMIT,
                "switched" => &w::CHAT_SANDBOX_NOTICE_RESUMED_SWITCHED,
                "carried" => &w::CHAT_SANDBOX_NOTICE_RESUMED_CARRIED,
                "trimmed" => &w::CHAT_SANDBOX_NOTICE_RESUMED_TRIMMED,
                "summarized" => &w::CHAT_SANDBOX_NOTICE_RESUMED_SUMMARIZED,
                "refused" => &w::CHAT_SANDBOX_NOTICE_RESUMED_REFUSED,
                "door" => &w::CHAT_SANDBOX_NOTICE_RESUMED_DOOR,
                "overflow" => &w::CHAT_SANDBOX_NOTICE_RESUMED_OVERFLOW,
                "inputRefused" => &w::CHAT_SANDBOX_NOTICE_RESUMED_INPUT_REFUSED,
                "flagged" => &w::CHAT_SANDBOX_NOTICE_RESUMED_FLAGGED,
                "continued" => &w::CHAT_SANDBOX_NOTICE_RESUMED_CONTINUED,
                _ => return false,
            };
            builder.say(word, &[]);
        }
        "scheduledContinue" => builder.say(
            &w::CHAT_SANDBOX_NOTICE_SCHEDULED_CONTINUE,
            &[("waited", s("waited"))],
        ),
        "keptWarm" | "keptCold" => {
            let refreshes = number(params, "refreshes").unwrap_or(0);
            let args = [
                ("tokens", s("tokens")),
                ("span", s("span")),
                ("refreshes", Arg::N(refreshes)),
            ];
            if code == "keptWarm" {
                builder.count(&w::CHAT_SANDBOX_NOTICE_KEPT_WARM, refreshes, &args);
            } else {
                builder.say(&w::CHAT_SANDBOX_NOTICE_KEPT_COLD, &args);
            }
        }
        "installing" => installing(builder, params),
        "workspaceRepaired" => match number(params, "layers").unwrap_or(0) {
            0 => builder.say(&w::CHAT_SANDBOX_NOTICE_WORKSPACE_REPAIRED, &[]),
            layers => builder.count(
                &w::CHAT_SANDBOX_NOTICE_WORKSPACE_REPAIRED_LAYERS,
                layers,
                &[],
            ),
        },
        "handedOff" => handed_off(builder, params),
        // A new topic opened on neither a summary nor the latest messages: whether it kept the person's standing preferences.
        "freshStart" if text(params, "why") == Some("topic") => builder.say(
            if flag(params, "summarized") {
                &w::CHAT_SANDBOX_NOTICE_FRESH_START_TOPIC_KEPT
            } else {
                &w::CHAT_SANDBOX_NOTICE_FRESH_START_TOPIC
            },
            &[],
        ),
        // Deleted messages leave neither to open on either.
        "freshStart" if text(params, "why") == Some("cleared") => {
            builder.say(&w::CHAT_SANDBOX_NOTICE_FRESH_START_CLEARED, &[])
        }
        // Neither a token count nor a model's name, which say nothing to who reads plain words.
        "freshStart" if plain => {
            let why = match text(params, "why").unwrap_or("") {
                "budget" => &w::CHAT_SANDBOX_NOTICE_FRESH_START_PLAIN_BUDGET,
                "cold" => &w::CHAT_SANDBOX_NOTICE_FRESH_START_PLAIN_COLD,
                "asked" => &w::CHAT_SANDBOX_NOTICE_FRESH_START_ASKED,
                _ => return false,
            };
            builder.say(why, &[]);
            builder.say(
                if flag(params, "summarized") {
                    &w::CHAT_SANDBOX_NOTICE_FRESH_START_PLAIN_SUMMARY
                } else {
                    &w::CHAT_SANDBOX_NOTICE_FRESH_START_PLAIN_RECENT
                },
                &[],
            );
        }
        "freshStart" => {
            let from = text(params, "from");
            match (text(params, "why").unwrap_or(""), from) {
                ("budget", None) => builder.say(&w::CHAT_SANDBOX_NOTICE_FRESH_START_BUDGET, &[]),
                ("budget", Some(from)) => builder.say(
                    &w::CHAT_SANDBOX_NOTICE_FRESH_START_BUDGET_FROM,
                    &[("from", Arg::S(from))],
                ),
                ("cold", None) => builder.say(&w::CHAT_SANDBOX_NOTICE_FRESH_START_COLD, &[]),
                ("cold", Some(from)) => builder.say(
                    &w::CHAT_SANDBOX_NOTICE_FRESH_START_COLD_FROM,
                    &[("from", Arg::S(from))],
                ),
                ("asked", _) => builder.say(&w::CHAT_SANDBOX_NOTICE_FRESH_START_ASKED, &[]),
                _ => return false,
            }
            match (flag(params, "summarized"), text(params, "model")) {
                (false, _) => builder.say(&w::CHAT_SANDBOX_NOTICE_FRESH_START_RECENT, &[]),
                (true, None) => builder.say(&w::CHAT_SANDBOX_NOTICE_FRESH_START_SUMMARY, &[]),
                (true, Some(model)) => builder.say(
                    &w::CHAT_SANDBOX_NOTICE_FRESH_START_SUMMARY_BY,
                    &[("model", Arg::S(model))],
                ),
            }
        }
        "accountMoved" => {
            let word = match text(params, "why").unwrap_or("") {
                "refused" => &w::CHAT_SANDBOX_NOTICE_ACCOUNT_MOVED_REFUSED,
                "spent" => &w::CHAT_SANDBOX_NOTICE_ACCOUNT_MOVED_SPENT,
                "reach" => &w::CHAT_SANDBOX_NOTICE_ACCOUNT_MOVED_REACH,
                "avoided" => &w::CHAT_SANDBOX_NOTICE_ACCOUNT_MOVED_AVOIDED,
                "cold" => &w::CHAT_SANDBOX_NOTICE_ACCOUNT_MOVED_COLD,
                _ => return false,
            };
            builder.say(word, &[("from", s("from")), ("to", s("to"))]);
        }
        "contextTrim" => return sent_thin(builder, params),
        "switched" => return switched(builder, params),
        "timeSpent" => time_spent(builder, params),
        _ => {
            let Some(failure) = failure(row) else {
                return false;
            };
            failed(builder, code, params, &failure.line);
        }
    }
    true
}

/// The failure a notice reports; none for every other notice. One from before failures were coded is known by the marks a
/// provider's words carry.
fn failure(row: &TranscriptRow) -> Option<Failure> {
    let params = params(row);
    match notice_code(row) {
        None => failures::unmarked(&row.text),
        Some(code) if super::layout::FAILURE_CODES.contains(&code) => Some(failures::failure_of(
            text(params, "message")?,
            text(params, "error"),
            flag(params, "own"),
        )),
        Some(_) => None,
    }
}

/// A failure's own line, then what the sandbox did or will do about it (sandboxNotice.ts `failureLine`).
fn failed(builder: &mut Builder, code: &str, params: Option<&Params>, line: &str) {
    if failures::trial_spent(text(params, "error")) {
        builder.push(line);
        return;
    }
    let of = |name| Arg::N(number(params, name).unwrap_or(0));
    let clause = match code {
        "retrying" => {
            let args = [
                ("message", Arg::S(line)),
                ("attempt", of("attempt")),
                ("of", of("of")),
            ];
            return builder.say(&w::CHAT_SANDBOX_NOTICE_RETRYING, &args);
        }
        "retried" => {
            let args = [
                ("message", Arg::S(line)),
                ("made", of("made")),
                ("of", of("of")),
            ];
            return builder.say(&w::CHAT_SANDBOX_NOTICE_RETRIED, &args);
        }
        // Coded as its provider's outage, for what may be done about it; the line is the connection's.
        "offlineWaiting" => {
            let lost = |builder: &mut Builder| builder.say(&w::CHAT_FAILURE_OFFLINE, &[]);
            let word = if flag(params, "press") {
                &w::CHAT_SANDBOX_NOTICE_OUTAGE_WAITING
            } else {
                &w::CHAT_SANDBOX_NOTICE_OFFLINE_WAITING
            };
            return builder.say(word, &[("message", Arg::W(&lost))]);
        }
        "outageWaiting" => &w::CHAT_SANDBOX_NOTICE_OUTAGE_WAITING,
        "renewing" => &w::CHAT_SANDBOX_NOTICE_RENEWING,
        "renewalWithdrawn" => &w::CHAT_SANDBOX_NOTICE_RENEWAL_WITHDRAWN,
        "reconnect" => &w::CHAT_SANDBOX_NOTICE_RECONNECT,
        "undelivered" if flag(params, "unattended") => {
            &w::CHAT_SANDBOX_NOTICE_UNDELIVERED_UNATTENDED
        }
        "undelivered" => &w::CHAT_SANDBOX_NOTICE_UNDELIVERED,
        "stoppedPartway" if flag(params, "switchModel") => {
            &w::CHAT_SANDBOX_NOTICE_STOPPED_PARTWAY_SWITCH
        }
        "stoppedPartway" => &w::CHAT_SANDBOX_NOTICE_STOPPED_PARTWAY,
        "kept" if flag(params, "memory") => &w::CHAT_SANDBOX_NOTICE_KEPT_MEMORY,
        "kept" => &w::CHAT_SANDBOX_NOTICE_KEPT,
        "memoryHeld" => &w::CHAT_SANDBOX_NOTICE_MEMORY_HELD,
        _ => return builder.push(line),
    };
    builder.say(clause, &[("message", Arg::S(line))]);
}

/// What a turn went without: on a thin harness profile, how it differs from a full one; else what its small window left
/// out (sandboxNotice.ts `startingLine`, `harnessLine`).
fn sent_thin(builder: &mut Builder, params: Option<&Params>) -> bool {
    let window = text(params, "window").map(Arg::S);
    let omitted = text(params, "omitted").map(Arg::S);
    let lean = match text(params, "profile") {
        Some("lean") => true,
        Some("standard") => false,
        _ => {
            let Some(window) = window else { return false };
            match omitted {
                None => builder.say(&w::CHAT_SANDBOX_NOTICE_CONTEXT_TRIM, &[("window", window)]),
                Some(omitted) => builder.say(
                    &w::CHAT_SANDBOX_NOTICE_CONTEXT_TRIM_OMITTED,
                    &[("window", window), ("omitted", omitted)],
                ),
            }
            if flag(params, "base") {
                builder.say(&w::CHAT_SANDBOX_NOTICE_CONTEXT_TRIM_BASE, &[]);
            }
            builder.say(&w::CHAT_SANDBOX_NOTICE_CONTEXT_TRIM_KEPT, &[]);
            return true;
        }
    };
    match (lean, window) {
        (true, None) => builder.say(&w::CHAT_SANDBOX_NOTICE_HARNESS_LEAN, &[]),
        (true, Some(window)) => builder.say(
            &w::CHAT_SANDBOX_NOTICE_HARNESS_LEAN_WINDOW,
            &[("window", window)],
        ),
        (false, None) => builder.say(&w::CHAT_SANDBOX_NOTICE_HARNESS_STANDARD, &[]),
        (false, Some(window)) => builder.say(
            &w::CHAT_SANDBOX_NOTICE_HARNESS_STANDARD_WINDOW,
            &[("window", window)],
        ),
    }
    builder.push(".");
    // What each profile's turns lack (the contract's `HARNESS_PROFILE_SETTINGS`).
    let lacks: &[&Word] = if lean {
        &[
            &w::CHAT_SANDBOX_NOTICE_HARNESS_PIECES_ORCHESTRATION,
            &w::CHAT_SANDBOX_NOTICE_HARNESS_PIECES_REACH,
            &w::CHAT_SANDBOX_NOTICE_HARNESS_PIECES_TOOLS,
        ]
    } else {
        &[&w::CHAT_SANDBOX_NOTICE_HARNESS_PIECES_TOOL_SEARCH]
    };
    for piece in lacks {
        builder.push(" ");
        builder.say(piece, &[]);
    }
    if let Some(omitted) = omitted {
        builder.push(" ");
        builder.say(
            &w::CHAT_SANDBOX_NOTICE_HARNESS_NOT_SENT,
            &[("omitted", omitted)],
        );
    }
    if flag(params, "base") && !lean {
        builder.push(" ");
        builder.say(&w::CHAT_SANDBOX_NOTICE_HARNESS_BASE, &[]);
    }
    builder.push(" ");
    builder.say(&w::CHAT_SANDBOX_NOTICE_HARNESS_KEPT, &[]);
    true
}

/// What a turn switched to since the one before it, and whether its session went with it (sandboxNotice.ts
/// `switchedLine`). Nothing for a provider this build has no name for.
fn switched(builder: &mut Builder, params: Option<&Params>) -> bool {
    let provider = text(params, "provider").unwrap_or("");
    let named = NATIVE_PROVIDERS
        .iter()
        .find(|(id, _)| *id == provider)
        .map(|(_, name)| *name);
    let part = |name| text(params, name);
    match text(params, "segment").unwrap_or("") {
        "provider" => {
            let Some(name) = named else { return false };
            builder.say(
                &w::CHAT_SANDBOX_NOTICE_SWITCHED_PROVIDER,
                &[("provider", Arg::S(name))],
            );
        }
        "account" => match (part("account"), named) {
            (Some(account), _) => builder.say(
                &w::CHAT_SANDBOX_NOTICE_SWITCHED_ACCOUNT,
                &[("account", Arg::S(account))],
            ),
            (None, Some(name)) => {
                // What the provider's accounts are filed under (`provider-specs.ts` `accountLabel`).
                let name = match provider {
                    "claude" => "Claude",
                    "codex" => "ChatGPT",
                    _ => name,
                };
                builder.say(
                    &w::CHAT_SANDBOX_NOTICE_SWITCHED_ANOTHER_ACCOUNT,
                    &[("provider", Arg::S(name))],
                );
            }
            (None, None) => return false,
        },
        "loop" => match part("loop") {
            Some(name) => builder.say(
                &w::CHAT_SANDBOX_NOTICE_SWITCHED_LOOP,
                &[("loop", Arg::S(name))],
            ),
            None => builder.say(&w::CHAT_SANDBOX_NOTICE_SWITCHED_ANOTHER_LOOP, &[]),
        },
        "model" => match part("model") {
            Some(id) => builder.say(
                &w::CHAT_SANDBOX_NOTICE_SWITCHED_MODEL,
                &[("model", Arg::S(&crate::client::humanize_model_id(id)))],
            ),
            None => builder.say(&w::CHAT_SANDBOX_NOTICE_SWITCHED_ANOTHER_MODEL, &[]),
        },
        _ => return false,
    }
    builder.say(
        if flag(params, "fresh") {
            &w::CHAT_SANDBOX_NOTICE_SWITCHED_FRESH
        } else {
            &w::CHAT_SANDBOX_NOTICE_SWITCHED_SAME
        },
        &[],
    );
    true
}

/// What can hold a turn (`turn-time.ts` `TURN_TIME_PARTS`), and the word for each.
const TIME_PARTS: [(&str, &Word); 8] = [
    ("model", &w::CHAT_SANDBOX_NOTICE_TIME_SPENT_PARTS_MODEL),
    (
        "provider",
        &w::CHAT_SANDBOX_NOTICE_TIME_SPENT_PARTS_PROVIDER,
    ),
    (
        "commands",
        &w::CHAT_SANDBOX_NOTICE_TIME_SPENT_PARTS_COMMANDS,
    ),
    ("memory", &w::CHAT_SANDBOX_NOTICE_TIME_SPENT_PARTS_MEMORY),
    (
        "delegated",
        &w::CHAT_SANDBOX_NOTICE_TIME_SPENT_PARTS_DELEGATED,
    ),
    ("person", &w::CHAT_SANDBOX_NOTICE_TIME_SPENT_PARTS_PERSON),
    ("tools", &w::CHAT_SANDBOX_NOTICE_TIME_SPENT_PARTS_TOOLS),
    ("sandbox", &w::CHAT_SANDBOX_NOTICE_TIME_SPENT_PARTS_SANDBOX),
];

/// How long a turn took, and each part that took a twentieth of it or more, the largest first (`turnTimeShares`).
fn time_spent(builder: &mut Builder, params: Option<&Params>) {
    let wall = number(params, "wallMs").unwrap_or(0);
    let took = |builder: &mut Builder| spoken_duration(builder, wall);
    let mut shares: Vec<(i64, &Word)> = TIME_PARTS
        .iter()
        .map(|(name, word)| (number(params, name).unwrap_or(0), *word))
        .filter(|(ms, _)| wall > 0 && ms * 20 >= wall)
        .collect();
    if shares.is_empty() {
        return builder.say(
            &w::CHAT_SANDBOX_NOTICE_TIME_SPENT_TOOK,
            &[("elapsed", Arg::W(&took))],
        );
    }
    shares.sort_by_key(|(ms, _)| std::cmp::Reverse(*ms));
    let parts = |builder: &mut Builder| {
        for (at, (ms, word)) in shares.iter().enumerate() {
            if at > 0 {
                builder.push(", ");
            }
            let part = |builder: &mut Builder| builder.say(word, &[]);
            let share = (*ms as f64 / wall as f64 * 100.0).round() as i64;
            builder.say(
                &w::CHAT_SANDBOX_NOTICE_TIME_SPENT_SHARE,
                &[("part", Arg::W(&part)), ("share", Arg::N(share))],
            );
        }
    };
    builder.say(
        &w::CHAT_SANDBOX_NOTICE_TIME_SPENT_TOOK_SPLIT,
        &[("elapsed", Arg::W(&took)), ("parts", Arg::W(&parts))],
    );
}

/// A turn's length in one unit, or hours and minutes (`turn-time.ts` `spokenDuration`).
fn spoken_duration(builder: &mut Builder, ms: i64) {
    let seconds = (ms as f64 / 1000.0).round() as i64;
    let minutes = (seconds as f64 / 60.0).round() as i64;
    if seconds < 60 {
        builder.push(&format!("{seconds}s"));
    } else if minutes < 60 {
        builder.push(&format!("{minutes}m"));
    } else {
        builder.push(&format!("{}h {}m", minutes / 60, minutes % 60));
    }
}

/// An agent's own install starting: into its own copy or the main tree, in the projects it names.
fn installing(builder: &mut Builder, params: Option<&Params>) {
    let root = flag(params, "root");
    let projects = text(params, "projects");
    let more = number(params, "more").filter(|more| *more > 0);
    let own = flag(params, "ownCopy");
    if !root && projects.is_none() {
        builder.say(
            if own {
                &w::CHAT_SANDBOX_NOTICE_INSTALLING_OWN
            } else {
                &w::CHAT_SANDBOX_NOTICE_INSTALLING_MAIN
            },
            &[],
        );
        return;
    }
    let named = |builder: &mut Builder| {
        if root {
            builder.say(&w::CHAT_SANDBOX_NOTICE_INSTALL_ROOT, &[]);
        }
        if let Some(projects) = projects {
            if root {
                builder.push(", ");
            }
            builder.push(projects);
        }
    };
    let place = |builder: &mut Builder| match more {
        Some(more) => builder.say(
            &w::CHAT_SANDBOX_NOTICE_INSTALL_MORE,
            &[("named", Arg::W(&named)), ("more", Arg::N(more))],
        ),
        None => named(builder),
    };
    builder.say(
        if own {
            &w::CHAT_SANDBOX_NOTICE_INSTALLING_OWN_IN
        } else {
            &w::CHAT_SANDBOX_NOTICE_INSTALLING_MAIN_IN
        },
        &[("where", Arg::W(&place))],
    );
}

/// How a held turn continued after a spent allowance (sandboxNotice.ts `handedOffLine`).
fn handed_off(builder: &mut Builder, params: Option<&Params>) {
    let mode = text(params, "mode").unwrap_or("");
    let tokens = text(params, "tokens");
    if flag(params, "fellBack") {
        builder.say(
            if mode == "trim" {
                &w::CHAT_SANDBOX_NOTICE_HANDED_OFF_TRIM_FELL_BACK
            } else {
                &w::CHAT_SANDBOX_NOTICE_HANDED_OFF_SUMMARY_FELL_BACK
            },
            &[],
        );
        if let Some(reason) = text(params, "reason") {
            builder.push(" ");
            builder.say(
                &w::CHAT_SANDBOX_NOTICE_HANDED_OFF_REASON,
                &[("reason", Arg::S(reason))],
            );
        }
        return;
    }
    match mode {
        "carry" => match tokens {
            None => builder.say(&w::CHAT_SANDBOX_NOTICE_HANDED_OFF_CARRY, &[]),
            Some(tokens) => builder.say(
                &w::CHAT_SANDBOX_NOTICE_HANDED_OFF_CARRY_SIZED,
                &[("tokens", Arg::S(tokens))],
            ),
        },
        "summary" => match text(params, "model") {
            None => builder.say(&w::CHAT_SANDBOX_NOTICE_HANDED_OFF_SUMMARY, &[]),
            Some(model) => builder.say(
                &w::CHAT_SANDBOX_NOTICE_HANDED_OFF_SUMMARY_BY,
                &[("model", Arg::S(model))],
            ),
        },
        _ => {
            let cleared = number(params, "cleared").unwrap_or(0);
            match (tokens, text(params, "from")) {
                (None, _) => builder.count(
                    &w::CHAT_SANDBOX_NOTICE_HANDED_OFF_TRIM,
                    cleared,
                    &[("cleared", Arg::N(cleared))],
                ),
                (Some(tokens), None) => builder.count(
                    &w::CHAT_SANDBOX_NOTICE_HANDED_OFF_TRIM_SIZED,
                    cleared,
                    &[("tokens", Arg::S(tokens)), ("cleared", Arg::N(cleared))],
                ),
                (Some(tokens), Some(from)) => builder.count(
                    &w::CHAT_SANDBOX_NOTICE_HANDED_OFF_TRIM_FROM,
                    cleared,
                    &[
                        ("tokens", Arg::S(tokens)),
                        ("from", Arg::S(from)),
                        ("cleared", Arg::N(cleared)),
                    ],
                ),
            }
        }
    }
}

const FAILURE_WORKING: [&str; 2] = ["retrying", "renewing"];

/// A notice's glyph and tone (noticeLook.ts, noticeParts.ts): a runtime's own notice by its level, a failure as a
/// warning (or as the sandbox still at it), where the work went in its outcome's colour, the rest quiet.
fn look(row: &TranscriptRow) -> (i32, i32) {
    if let Some(notice) = &row.agent_notice {
        if notice.source.as_deref() == Some("turn checks") {
            return (
                glyph::LIST_CHECK,
                match notice.level.as_str() {
                    "error" => TONE_DANGER,
                    "warning" => TONE_WARNING,
                    _ => TONE_LINK,
                },
            );
        }
        return match notice.level.as_str() {
            "error" => (glyph::EXCLAMATION_CIRCLE, TONE_DANGER),
            "warning" => (glyph::EXCLAMATION_TRIANGLE, TONE_WARNING),
            _ => (glyph::INFO_CIRCLE, TONE_SUBTLE),
        };
    }
    let code = notice_code(row).unwrap_or("");
    if super::layout::FAILURE_CODES.contains(&code) || failure(row).is_some() {
        let tone = if FAILURE_WORKING.contains(&code) {
            TONE_LINK
        } else {
            TONE_WARNING
        };
        return (glyph::EXCLAMATION_TRIANGLE, tone);
    }
    let icon = if code == "accountMoved" {
        glyph::ARROW_RIGHT
    } else {
        glyph::INFO_CIRCLE
    };
    (icon, land_tone(code).unwrap_or(TONE_SUBTLE))
}

fn land_tone(code: &str) -> Option<i32> {
    match code {
        "landed" | "intoParent" => Some(TONE_SUCCESS),
        "landHeld" => Some(TONE_LINK),
        "landConflict" => Some(TONE_DANGER),
        "intoParentClash" => Some(TONE_WARNING),
        _ => None,
    }
}

/// The words a notice's line leaves out: a provider's or the harness's own, or why an account was turned down in theirs.
fn details(row: &TranscriptRow) -> Option<String> {
    if notice_code(row) == Some("accountMoved") {
        return text(params(row), "said").map(str::to_owned);
    }
    failure(row)?.said
}

/// What a notice lets the reader do about it (noticeActions.ts), while it still stands.
#[derive(Debug, Clone, PartialEq)]
pub enum Offer {
    /// The free trial is over: the way on is a model of the reader's own.
    ConnectModel,
    SwitchModel,
    SendAgain,
    SendAnyway,
    WatchInstall,
    StopWatching(String),
}

/// What row `index` offers. The turn it ended is still the last thing that happened, or the watch it names is still
/// armed; `live` while a run streams in.
pub fn offered(
    rows: &[TranscriptRow],
    index: usize,
    live: bool,
    watches: &[String],
) -> Option<Offer> {
    let row = rows.get(index)?;
    let action = row.notice_action.as_ref()?;
    if *action == NoticeAction::WatchStop {
        let id = row.notice_wait_id.as_ref()?;
        return watches
            .contains(id)
            .then(|| Offer::StopWatching(id.clone()));
    }
    let gone_on = |row: &TranscriptRow| {
        row.role != Role::Notice || row.notice_action.is_some() || row.card().is_some()
    };
    if live || rows[index + 1..].iter().any(gone_on) {
        return None;
    }
    // Only a turn the sandbox kept runs again on a press; what waits in the composer is sent from there.
    let kept = row.sandbox_held == Some(true);
    match action {
        NoticeAction::SwitchModel if failures::trial_spent(text(params(row), "error")) => {
            Some(Offer::ConnectModel)
        }
        NoticeAction::SwitchModel => Some(Offer::SwitchModel),
        NoticeAction::SendAgain if kept => Some(Offer::SendAgain),
        NoticeAction::SendAnyway | NoticeAction::SandboxMemory if kept => Some(Offer::SendAnyway),
        NoticeAction::DepsInstall => Some(Offer::WatchInstall),
        _ => None,
    }
}

/// The press of what a notice offers, on a line of its own: `do:<what>`, which the app carries out.
fn offer(builder: &mut Builder, offer: &Offer) {
    let (word, does) = match offer {
        Offer::ConnectModel => (&w::CHAT_WORDS_CONNECT_A_MODEL, "do:models".to_owned()),
        Offer::SwitchModel => (
            &w::CHAT_CHAT_PANE_NOTICES_CONTINUE_OTHER_MODEL,
            "do:model".to_owned(),
        ),
        Offer::SendAgain => (&w::AGENTS_WORDS_SEND_AGAIN, "do:continue".to_owned()),
        Offer::SendAnyway => (&w::CHAT_CHAT_HELD_SEND_ANYWAY, "do:continue".to_owned()),
        Offer::WatchInstall => (
            &w::CHAT_CHAT_MESSAGE_VIEW_WATCH_INSTALL,
            "do:whole".to_owned(),
        ),
        Offer::StopWatching(id) => (
            &w::AGENTS_WORDS_STOP_WATCHING,
            format!("do:stop-watch:{id}"),
        ),
    };
    builder.push("\n");
    let start = builder.utf16();
    builder.styled_say(word, TONE_LINK);
    builder.span(start, builder.utf16(), SPAN_BOLD, 0);
    let target = builder.target(does);
    builder.span(
        start,
        builder.utf16(),
        SPAN_PRESS,
        press(ACT_TARGET, target),
    );
    builder.span(start, builder.utf16(), SPAN_INDENT, HANG);
}

/// A notice in the column: its line, the words behind it once pressed, and what it offers to do about it.
pub fn notice(builder: &mut Builder, row: &TranscriptRow, context: &Context) {
    let start = builder.utf16();
    line(builder, row, context.plain);
    let details = details(row);
    if let Some(words) = &details {
        let open = context.is_open(PART_DETAILS);
        builder.push(" ");
        chevron(builder, open);
        folds(builder, start, PART_DETAILS);
        if open {
            told_whole(builder, words);
        }
    }
    if let Some(what) = &context.offer {
        offer(builder, what);
    }
}

/// Words said somewhere else, whole, under the line they are behind.
fn told_whole(builder: &mut Builder, words: &str) {
    builder.push("\n");
    let start = builder.utf16();
    builder.toned(words.trim(), TONE_SUBTLE);
    builder.span(start, builder.utf16(), SPAN_SIZE, META);
    builder.span(start, builder.utf16(), SPAN_INDENT, HANG);
}

/// A notice's glyph, then what it says in the meta tier.
fn line(builder: &mut Builder, row: &TranscriptRow, plain: bool) {
    let (icon, tone) = look(row);
    let start = builder.utf16();
    builder.icon(icon, tone);
    let at = builder.utf16();
    if !said(builder, row, plain) {
        builder.push(row.text.trim());
    }
    builder.span(at, builder.utf16(), SPAN_TONE, TONE_MUTED);
    builder.span(start, builder.utf16(), SPAN_SIZE, META);
    builder.hung(start, 2);
}

/// Where a turn's work went, as its receipt says it; `home` for a land its own commit follows.
fn landing(code: &str, home: bool) -> Option<&'static Word> {
    match code {
        "landed" if home => Some(&w::CHAT_NOTICE_RECEIPT_LAND_DEVELOPER_HOME_LANDED),
        "landed" => Some(&w::CHAT_NOTICE_RECEIPT_LAND_DEVELOPER_LANDED),
        "landHeld" => Some(&w::CHAT_NOTICE_RECEIPT_LAND_DEVELOPER_LAND_HELD),
        "intoParent" => Some(&w::CHAT_NOTICE_RECEIPT_LAND_DEVELOPER_INTO_PARENT),
        "landConflict" => Some(&w::CHAT_NOTICE_RECEIPT_LAND_DEVELOPER_LAND_CONFLICT),
        "intoParentClash" => Some(&w::CHAT_NOTICE_RECEIPT_LAND_DEVELOPER_INTO_PARENT_CLASH),
        _ => None,
    }
}

/// The same in the plain words of a hands-off sandbox.
fn accepting(code: &str, home: bool) -> Option<&'static Word> {
    match code {
        "landed" if home => Some(&w::CHAT_NOTICE_RECEIPT_LAND_MAKER_HOME_LANDED),
        "landed" => Some(&w::CHAT_NOTICE_RECEIPT_LAND_MAKER_LANDED),
        "landHeld" => Some(&w::CHAT_NOTICE_RECEIPT_LAND_MAKER_LAND_HELD),
        "intoParent" => Some(&w::CHAT_NOTICE_RECEIPT_LAND_MAKER_INTO_PARENT),
        "landConflict" => Some(&w::CHAT_NOTICE_RECEIPT_LAND_MAKER_LAND_CONFLICT),
        "intoParentClash" => Some(&w::CHAT_NOTICE_RECEIPT_LAND_MAKER_INTO_PARENT_CLASH),
        _ => None,
    }
}

/// A turn's receipt at its foot (NoticeReceipt.vue): how it ended and how long it ran, where its work went, and how many
/// events it counts, a press opening them as the rows they were. While the turn runs, the count alone.
pub fn receipt(builder: &mut Builder, receipt: &Receipt, context: &Context) {
    builder.block(false);
    let open = context.is_open(PART_RECEIPT);
    let start = builder.utf16();
    let mut said_any = false;
    if !receipt.live {
        if receipt.stopped {
            builder.icon(glyph::STOP, TONE_SUBTLE);
            builder.styled_say(&w::CHAT_NOTICE_RECEIPT_STOPPED, TONE_MUTED);
        } else {
            builder.icon(glyph::CHECK_CIRCLE, TONE_SUCCESS);
            let at = builder.utf16();
            match receipt.duration_ms {
                Some(ms) => builder.say(
                    &w::CHAT_NOTICE_RECEIPT_DONE_IN,
                    &[(
                        "elapsed",
                        Arg::W(&|builder: &mut Builder| elapsed(builder, ms / 1000.0)),
                    )],
                ),
                None => builder.say(&w::CHAT_NOTICE_RECEIPT_DONE, &[]),
            }
            builder.span(at, builder.utf16(), SPAN_TONE, TONE_MUTED);
        }
        said_any = true;
    }
    if let Some(land) = &receipt.land {
        let code = notice_code(land).unwrap_or("");
        let params = params(land);
        let home = params.is_some_and(|params| params.contains_key("land"));
        let word = if context.plain {
            accepting(code, home)
        } else {
            landing(code, home)
        };
        if let Some(word) = word {
            if said_any {
                builder.toned(" · ", TONE_SUBTLE);
            }
            let at = builder.utf16();
            builder.count(word, number(params, "files").unwrap_or(0), &[]);
            builder.span(
                at,
                builder.utf16(),
                SPAN_TONE,
                land_tone(code).unwrap_or(TONE_MUTED),
            );
            builder.span(at, builder.utf16(), SPAN_BOLD, 0);
            said_any = true;
        }
    }
    let ran = match receipt.profile.as_deref() {
        Some("lean") => Some(&w::SANDBOX_HARNESS_PROFILE_CHOICES_LEAN),
        Some("standard") => Some(&w::SANDBOX_HARNESS_PROFILE_CHOICES_STANDARD),
        _ => None,
    };
    if let Some(name) = ran {
        let at = builder.utf16();
        if said_any {
            builder.push(" · ");
        }
        builder.say(
            &w::CHAT_NOTICE_RECEIPT_RAN_AS,
            &[(
                "profile",
                Arg::W(&|builder: &mut Builder| builder.say(name, &[])),
            )],
        );
        builder.span(at, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
    }
    builder.push("\t");
    let end = builder.utf16();
    if receipt.problems > 0 || receipt.warnings > 0 {
        builder.icon(
            glyph::CIRCLE_FILL,
            if receipt.problems > 0 {
                TONE_DANGER
            } else {
                TONE_WARNING
            },
        );
    }
    if receipt.count > 0 {
        builder.count(&w::CHAT_NOTICE_RECEIPT_EVENTS, receipt.count as i64, &[]);
        builder.push(" ");
    }
    builder.icon(
        if open {
            glyph::CHEVRON_UP
        } else {
            glyph::CHEVRON_DOWN
        },
        TONE_SUBTLE,
    );
    builder.trim_space();
    builder.span(end, builder.utf16(), SPAN_END, 0);
    builder.span(end, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
    builder.span(start, builder.utf16(), SPAN_SIZE, META);
    builder.span(
        start,
        builder.utf16(),
        SPAN_PRESS,
        press(ACT_FOLD, PART_RECEIPT as i32),
    );
    if open {
        for row in &receipt.notices {
            builder.push("\n");
            line(builder, row, context.plain);
            // Opened already: what the line leaves out follows it.
            if let Some(words) = details(row) {
                told_whole(builder, &words);
            }
        }
    }
}

/// A report's words without the lines the sandbox wrapped them in, and what checked its work (agent-words.ts
/// `agentWordsBody`).
struct Body<'a> {
    said: String,
    verification: Option<&'a str>,
}

const NO_REPORT: &str = "(It ended without a closing report.)";
/// What stands for a note of files alone (sandbox-words.ts).
const NO_WORDS: &str = "(no words)";

fn body(words: &AgentWords) -> Option<Body<'_>> {
    let lines: Vec<&str> = words.sent.split('\n').collect();
    let opened = lines.iter().position(|line| line.is_empty())?;
    let closed = lines.iter().rposition(|line| line.is_empty())?;
    if closed <= opened {
        return None;
    }
    let said = lines[opened + 1..closed].join("\n").trim().to_owned();
    let verification = lines[1.min(opened)..opened].iter().find_map(|line| {
        let state = line.strip_prefix("Verification: ")?.split(' ').next()?;
        ["verified", "failing", "unproven", "no-code"]
            .contains(&state)
            .then_some(state)
    });
    Some(Body {
        said: if said == NO_REPORT || (words.sandbox.is_some() && said == NO_WORDS) {
            String::new()
        } else {
            said
        },
        verification,
    })
}

/// A report's first line, plain, as its preview (NoticeArrival.vue `gistOf`).
fn gist(said: &str) -> Option<String> {
    let first = said.lines().find(|line| !line.trim().is_empty())?;
    let first =
        first.trim_start_matches(|c: char| c.is_whitespace() || matches!(c, '#' | '>' | '*' | '-'));
    let mut plain = String::with_capacity(first.len());
    let mut rest = first;
    // `[words](address)` reads as its words.
    while let Some(open) = rest.find('[') {
        let Some(close) = rest[open..].find("](").map(|at| open + at) else {
            break;
        };
        let Some(end) = rest[close..].find(')').map(|at| close + at) else {
            break;
        };
        plain.push_str(&rest[..open]);
        plain.push_str(&rest[open + 1..close]);
        rest = &rest[end + 1..];
    }
    plain.push_str(rest);
    plain.retain(|c| !matches!(c, '*' | '_' | '`'));
    Some(plain)
}

/// What arrived, its kind in a word or two (NoticeArrival.vue `kindOf`).
fn kind_of(row: &TranscriptRow, plain: bool) -> &'static Word {
    if let Some(sandbox) = row
        .agent_words
        .as_ref()
        .and_then(|words| words.sandbox.as_ref())
    {
        return if sandbox.sent == "task" {
            &w::CHAT_NOTICE_ARRIVAL_KIND_SANDBOX_TASK
        } else {
            &w::CHAT_NOTICE_ARRIVAL_KIND_SANDBOX_MESSAGE
        };
    }
    match &row.agent_words {
        None => &w::CHAT_NOTICE_ARRIVAL_KIND_WATCH,
        Some(words) if words.kind == "peer" => &w::CHAT_NOTICE_ARRIVAL_KIND_MESSAGE,
        Some(words) if words.review.as_deref() == Some("review") => {
            &w::CHAT_NOTICE_ARRIVAL_KIND_REVIEW
        }
        Some(words) if words.review.as_deref() == Some("test") => &w::CHAT_NOTICE_ARRIVAL_KIND_TEST,
        Some(_) if plain => &w::CHAT_NOTICE_ARRIVAL_KIND_PLAIN_REPORT,
        Some(_) => &w::CHAT_NOTICE_ARRIVAL_KIND_REPORT,
    }
}

/// Who it came from, how it ended in its tone, and where or after how long (noticeParts.ts `arrivalParts`).
struct Parts<'a> {
    subject: &'a str,
    icon: i32,
    tone: i32,
    outcome: Option<&'static Word>,
    /// Where it ran: a child's machine.
    machine: Option<&'a str>,
}

fn parts(row: &TranscriptRow) -> Parts<'_> {
    if let Some(words) = &row.agent_words {
        let subject = words.title.as_deref().unwrap_or(&words.from);
        if words.kind == "peer" {
            return Parts {
                subject,
                icon: glyph::COMMENTS,
                tone: TONE_LINK,
                outcome: Some(&w::CHAT_NOTICE_PARTS_SENT_MESSAGE),
                machine: None,
            };
        }
        let (icon, tone, outcome) = if words.failed == Some(true) {
            (glyph::TIMES, TONE_DANGER, &w::CHAT_NOTICE_PARTS_FAILED)
        } else if words.stopped == Some(true) {
            (
                glyph::STOP,
                TONE_WARNING,
                &w::CHAT_NOTICE_PARTS_AGENT_STOPPED,
            )
        } else {
            (glyph::CHECK, TONE_SUCCESS, &w::CHAT_NOTICE_PARTS_FINISHED)
        };
        return Parts {
            subject,
            icon,
            tone,
            outcome: Some(outcome),
            machine: words.machine.as_deref(),
        };
    }
    let watch = row.watch_wake.as_ref();
    // A time the agent set itself came, which is as good an ending as a watch that fired.
    let due = watch.is_some_and(|watch| watch.outcome == "due");
    let met = due || watch.is_some_and(|watch| watch.outcome == "met");
    Parts {
        subject: watch.map_or("", |watch| watch.note.as_str()),
        icon: if due { glyph::CLOCK } else { glyph::EYE },
        tone: if met { TONE_LINK } else { TONE_WARNING },
        outcome: Some(match watch.map(|watch| watch.outcome.as_str()) {
            Some("met") => &w::CHAT_NOTICE_PARTS_FIRED,
            Some("due") => &w::CHAT_NOTICE_PARTS_TIME_UP,
            Some("timeout") => &w::CHAT_NOTICE_PARTS_GAVE_UP,
            _ => &w::CHAT_NOTICE_PARTS_STOPPED,
        }),
        machine: None,
    }
}

fn verification(builder: &mut Builder, state: &str) {
    let (word, tone) = match state {
        "verified" => (&w::CHAT_NOTICE_ARRIVAL_VERIFICATION_VERIFIED, TONE_SUCCESS),
        "failing" => (&w::CHAT_NOTICE_ARRIVAL_VERIFICATION_FAILING, TONE_DANGER),
        "unproven" => (&w::CHAT_NOTICE_ARRIVAL_VERIFICATION_UNPROVEN, TONE_WARNING),
        _ => (&w::CHAT_NOTICE_ARRIVAL_VERIFICATION_NO_CODE, TONE_SUBTLE),
    };
    builder.styled_say(word, tone);
}

/// An arrival has its subject under its kind and time. Consecutive reports share a block.
pub fn arrival(builder: &mut Builder, row: &TranscriptRow, context: &Context) {
    if context.group.is_empty() {
        single(builder, row, context);
    } else {
        group(builder, row, context);
    }
}

fn single(builder: &mut Builder, row: &TranscriptRow, context: &Context) {
    let parts = parts(row);
    let body = row.agent_words.as_ref().and_then(body);
    let opens = body.is_some() || row.watch_wake.is_some();
    let open = opens && context.is_open(PART_ARRIVAL);
    let start = builder.utf16();
    builder.icon(parts.icon, parts.tone);
    let at = builder.utf16();
    builder.say(kind_of(row, context.plain), &[]);
    builder.span(at, builder.utf16(), SPAN_TONE, TONE_MUTED);
    // A plain finish is the green tick, and a peer's "sent a message" is what its kind already says.
    if let Some(outcome) = parts.outcome.filter(|_| {
        parts.tone != TONE_SUCCESS
            && row
                .agent_words
                .as_ref()
                .is_none_or(|words| words.kind != "peer")
    }) {
        builder.toned(" · ", TONE_SUBTLE);
        builder.styled_say(outcome, parts.tone);
    }
    builder.push("\t");
    let end = builder.utf16();
    if let Some(state) = body
        .as_ref()
        .and_then(|body| body.verification)
        .filter(|state| *state == "failing")
    {
        verification(builder, state);
        builder.push("  ");
    }
    if let Some(at) = row.opened_at {
        clock(builder, at.0, context.clock_offset);
    }
    if opens {
        builder.push(" ");
        builder.icon(
            if open {
                glyph::CHEVRON_UP
            } else {
                glyph::CHEVRON_DOWN
            },
            TONE_SUBTLE,
        );
    }
    builder.trim_space();
    if builder.utf16() == end {
        builder.trim_tab();
    } else {
        builder.span(end, builder.utf16(), SPAN_END, 0);
        builder.span(end, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
    }
    builder.span(start, builder.utf16(), SPAN_SIZE, META);
    builder.push("\n");
    let at = builder.utf16();
    builder.styled(&cut(parts.subject, SUBJECT_CHARS), SPAN_BOLD, 0);
    builder.span(at, builder.utf16(), SPAN_SIZE, 92);
    let sandbox = row
        .agent_words
        .as_ref()
        .and_then(|words| words.sandbox.as_ref());
    if let Some(sandbox) = sandbox.filter(|_| !open) {
        asked(builder, sandbox, body.as_ref());
    }
    if opens {
        builder.span(
            start,
            builder.utf16(),
            SPAN_PRESS,
            press(ACT_FOLD, PART_ARRIVAL as i32),
        );
    }
    if open {
        opened(builder, row, &parts, body.as_ref(), 0);
    }
}

/// What another sandbox asked, on a line of its own under its name: a phone's column has no room beside it, and without
/// it a conversation a sandbox drives reads as answers to nothing.
fn asked(builder: &mut Builder, sandbox: &SandboxSender, body: Option<&Body>) {
    let start = builder.utf16();
    if let Some(gist) = body.and_then(|body| gist(&body.said)) {
        builder.push("\n");
        builder.toned(&cut(&gist, GIST_CHARS), TONE_SUBTLE);
    } else if let Some(files) = sandbox.files {
        builder.push("\n");
        files_left(builder, files);
    }
    builder.span(start, builder.utf16(), SPAN_SIZE, META);
}

fn files_left(builder: &mut Builder, files: u64) {
    let at = builder.utf16();
    builder.count(&w::CHAT_NOTICE_ARRIVAL_FILES, files as i64, &[]);
    builder.span(at, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
}

/// Where another sandbox's words came from, whom it acted for and the files it left: what its name alone does not say.
fn sender_facts(builder: &mut Builder, sandbox: &SandboxSender) {
    let start = builder.utf16();
    if let Some(address) = &sandbox.address {
        builder.toned(address, TONE_SUBTLE);
    }
    if let Some(person) = &sandbox.person {
        if builder.utf16() > start {
            builder.push("  ");
        }
        let at = builder.utf16();
        builder.say(
            &w::CHAT_NOTICE_ARRIVAL_ACTS_FOR,
            &[("person", Arg::S(person))],
        );
        builder.span(at, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
    }
    if let Some(files) = sandbox.files {
        if builder.utf16() > start {
            builder.push("  ");
        }
        files_left(builder, files);
    }
    builder.span(start, builder.utf16(), SPAN_SIZE, META);
}

/// An arrival's words whole, then one quiet line of what only a reader of them needs: the verdict on its work, where it
/// ran, and the way into the sender's chat; for another sandbox's words, where they came from.
fn opened(
    builder: &mut Builder,
    row: &TranscriptRow,
    parts: &Parts,
    body: Option<&Body>,
    hang: i32,
) {
    builder.push("\n");
    match (body, &row.watch_wake) {
        (Some(body), _) if !body.said.is_empty() => {
            // Assembled apart, so its first paragraph starts on the line under the one that opened it.
            let mut words = Builder::with_capacity(body.said.len());
            words.markdown(&body.said);
            let start = builder.utf16();
            builder.append(words.finish(), hang);
            builder.span(start, builder.utf16(), SPAN_SIZE, META);
        }
        // Files a sandbox sent alone are said by its facts below.
        (Some(_), _)
            if row
                .agent_words
                .as_ref()
                .is_some_and(|words| words.sandbox.is_some()) => {}
        (Some(_), _) => {
            let start = builder.utf16();
            builder.styled_say(&w::CHAT_NOTICE_ARRIVAL_NO_REPORT, TONE_SUBTLE);
            builder.span(start, builder.utf16(), SPAN_SIZE, META);
            if hang > 0 {
                builder.span(start, builder.utf16(), SPAN_INDENT, hang);
            }
        }
        (None, Some(watch)) => {
            let start = builder.utf16();
            builder.push(watch.sent.trim());
            builder.span(start, builder.utf16(), SPAN_OUTPUT, 0);
            if hang > 0 {
                builder.span(start, builder.utf16(), SPAN_INDENT, hang);
            }
        }
        _ => {}
    }
    let Some(words) = &row.agent_words else {
        return;
    };
    builder.line();
    if let Some(sandbox) = &words.sandbox {
        // Another sandbox's conversation is not one this phone can open.
        sender_facts(builder, sandbox);
        builder.trim_newlines();
        return;
    }
    let start = builder.utf16();
    let mut said = false;
    if let Some(state) = body.and_then(|body| body.verification) {
        verification(builder, state);
        said = true;
    }
    if let Some(machine) = parts.machine {
        if said {
            builder.push("  ");
        }
        builder.toned(machine, TONE_SUBTLE);
        said = true;
    }
    if said {
        builder.push("  ");
    }
    let at = builder.utf16();
    builder.say(&w::CHAT_NOTICE_CARD_OPEN_CHAT, &[]);
    builder.push(" ");
    builder.icon(glyph::ARROW_UP_RIGHT, TONE_LINK);
    builder.trim_space();
    let target = builder.target(format!("agent:{}", words.from));
    builder.span(at, builder.utf16(), SPAN_TONE, TONE_LINK);
    builder.span(at, builder.utf16(), SPAN_PRESS, press(ACT_TARGET, target));
    builder.span(start, builder.utf16(), SPAN_SIZE, META);
    if hang > 0 {
        builder.span(start, builder.utf16(), SPAN_INDENT, hang);
    }
}

/// The lead every sender's name shares ("Optimizations slice: "), said once over the block (noticeCard.ts
/// `sharedLead`): where a name's own part starts after a colon, a dash or a slash and the space after it.
fn shared_lead<'a>(labels: &[&'a str]) -> &'a str {
    let Some(first) = labels.first().copied().filter(|_| labels.len() > 1) else {
        return "";
    };
    let mut lead = "";
    let chars: Vec<(usize, char)> = first.char_indices().collect();
    for (index, (at, c)) in chars.iter().enumerate() {
        let next = |offset: usize| chars.get(index + offset).map(|(_, c)| *c);
        // `:\s`, `\s[—–-]\s` or `\s/\s`: where the match ends, the candidate does.
        let length = if *c == ':' && next(1).is_some_and(char::is_whitespace) {
            Some(2)
        } else if c.is_whitespace()
            && next(1).is_some_and(|c| matches!(c, '—' | '–' | '-' | '/'))
            && next(2).is_some_and(char::is_whitespace)
        {
            Some(3)
        } else {
            None
        };
        let Some(length) = length else {
            continue;
        };
        let end = chars.get(index + length).map_or(first.len(), |(at, _)| *at);
        let candidate = &first[..end];
        let _ = at;
        if labels
            .iter()
            .all(|label| label.starts_with(candidate) && label.len() > candidate.len())
        {
            lead = candidate;
        }
    }
    lead
}

fn group(builder: &mut Builder, row: &TranscriptRow, context: &Context) {
    let members: Vec<&TranscriptRow> = std::iter::once(row).chain(context.group.iter()).collect();
    let labels: Vec<&str> = members.iter().map(|member| parts(member).subject).collect();
    let lead = shared_lead(&labels);
    let ended = |how: fn(&AgentWords) -> Option<bool>| {
        members
            .iter()
            .filter(|member| member.agent_words.as_ref().and_then(how) == Some(true))
            .count()
    };
    let failed = ended(|words| words.failed);
    let stopped = ended(|words| words.stopped);
    let finished = members.len() - failed - stopped;
    let start = builder.utf16();
    builder.icon(
        glyph::USERS,
        if failed > 0 {
            TONE_DANGER
        } else {
            TONE_SUCCESS
        },
    );
    let named = lead
        .trim_end_matches(|c: char| c.is_whitespace() || matches!(c, ':' | '—' | '–' | '/' | '-'));
    if !named.is_empty() {
        let kind = if context.plain {
            &w::CHAT_NOTICE_ARRIVAL_KIND_PLAIN_REPORTS
        } else {
            &w::CHAT_NOTICE_ARRIVAL_KIND_REPORTS
        };
        builder.styled_say(kind, TONE_MUTED);
        builder.push("  ");
    }
    let at = builder.utf16();
    if named.is_empty() {
        builder.count(&w::CHAT_NOTICE_ARRIVAL_REPORTED, members.len() as i64, &[]);
    } else {
        builder.push(&cut(named, NAME_CHARS));
    }
    builder.span(at, builder.utf16(), SPAN_BOLD, 0);
    builder.push("  ");
    let at = builder.utf16();
    builder.count(&w::CHAT_NOTICE_ARRIVAL_FINISHED_COUNT, finished as i64, &[]);
    builder.span(at, builder.utf16(), SPAN_TONE, TONE_SUCCESS);
    if failed > 0 {
        builder.push("  ");
        let at = builder.utf16();
        builder.count(&w::CHAT_NOTICE_ARRIVAL_FAILED_COUNT, failed as i64, &[]);
        builder.span(at, builder.utf16(), SPAN_TONE, TONE_DANGER);
    }
    if stopped > 0 {
        builder.push("  ");
        let at = builder.utf16();
        builder.count(&w::CHAT_NOTICE_ARRIVAL_STOPPED_COUNT, stopped as i64, &[]);
        builder.span(at, builder.utf16(), SPAN_TONE, TONE_WARNING);
    }
    span_of_clocks(builder, &members, context);
    builder.span(start, builder.utf16(), SPAN_SIZE, 92);
    for (k, member) in members.iter().enumerate() {
        let part = PART_MEMBERS + k as u32;
        let open = context.is_open(part);
        let parts = parts(member);
        let body = member.agent_words.as_ref().and_then(body);
        builder.push("\n");
        let start = builder.utf16();
        builder.icon(parts.icon, parts.tone);
        let name = parts.subject.get(lead.len()..).unwrap_or(parts.subject);
        builder.toned(&cut(name, NAME_CHARS), TONE_CONTENT);
        builder.push("\t");
        let end = builder.utf16();
        if let Some(at) = member.opened_at {
            clock(builder, at.0, context.clock_offset);
            builder.push(" ");
        }
        chevron(builder, open);
        builder.span(end, builder.utf16(), SPAN_END, 0);
        builder.span(end, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
        builder.hung(start, 2);
        if !open && let Some(words) = &body {
            builder.push("\n");
            let at = builder.utf16();
            if let Some(line) = gist(&words.said) {
                builder.push(&cut(&line, GIST_CHARS));
            } else {
                builder.say(&w::CHAT_NOTICE_ARRIVAL_NO_REPORT, &[]);
            }
            builder.span(at, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
            builder.span(at, builder.utf16(), SPAN_INDENT, HANG);
        }
        builder.span(start, builder.utf16(), SPAN_SIZE, META);
        builder.span(
            start,
            builder.utf16(),
            SPAN_PRESS,
            press(ACT_FOLD, part as i32),
        );
        if open {
            opened(builder, member, &parts, body.as_ref(), HANG);
        }
    }
}

/// When the rows arrived: one clock, or the first and the last.
fn span_of_clocks(builder: &mut Builder, members: &[&TranscriptRow], context: &Context) {
    let first = members.first().and_then(|row| row.opened_at);
    let last = members.last().and_then(|row| row.opened_at);
    let Some(first) = first else {
        return;
    };
    builder.push("\t");
    let end = builder.utf16();
    clock(builder, first.0, context.clock_offset);
    if let Some(last) = last
        && last.0.div_euclid(60_000) != first.0.div_euclid(60_000)
    {
        builder.push("–");
        clock(builder, last.0, context.clock_offset);
    }
    builder.span(end, builder.utf16(), SPAN_END, 0);
    builder.span(end, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
}

/// News of one of the agent's subagents (NoticeNews.vue, newsLines.ts): who and when, then one sentence of what became
/// of it and why; news that arrived back to back is one block, a line per subagent opening what the agent was told.
pub fn news(builder: &mut Builder, row: &TranscriptRow, context: &Context) {
    let members: Vec<&TranscriptRow> = std::iter::once(row).chain(context.group.iter()).collect();
    let items: Vec<&ChildNews> = members
        .iter()
        .filter_map(|row| row.child_news.as_ref())
        .collect();
    let Some(loudest) = RANK
        .iter()
        .find_map(|rank| items.iter().find(|news| news_tone(news) == *rank))
    else {
        return;
    };
    let tone = news_tone(loudest);
    let lone = items.len() == 1;
    let start = builder.utf16();
    builder.icon(news_icon(loudest), tone);
    let at = builder.utf16();
    if lone {
        builder.push(&cut(news_name(loudest), NAME_CHARS));
        builder.push(" ");
        builder.icon(
            if context.is_open(PART_MEMBERS) {
                glyph::CHEVRON_UP
            } else {
                glyph::CHEVRON_DOWN
            },
            TONE_SUBTLE,
        );
        builder.trim_space();
    } else {
        builder.count(&w::CHAT_NOTICE_NEWS_COUNT, items.len() as i64, &[]);
    }
    builder.span(at, builder.utf16(), SPAN_BOLD, 0);
    span_of_clocks(builder, &members, context);
    builder.span(start, builder.utf16(), SPAN_SIZE, 92);
    if lone {
        builder.span(
            start,
            builder.utf16(),
            SPAN_PRESS,
            press(ACT_FOLD, PART_MEMBERS as i32),
        );
    }
    // One sentence where every line says the same, else each line says its own.
    let mut sentences: Vec<String> = items.iter().map(|news| sentence(news)).collect();
    sentences.dedup();
    let shared = (sentences.len() == 1).then(|| sentences.remove(0));
    if let Some(sentence) = &shared {
        builder.push("\n");
        let at = builder.utf16();
        builder.toned(sentence, TONE_MUTED);
        builder.span(at, builder.utf16(), SPAN_SIZE, META);
        builder.span(at, builder.utf16(), SPAN_INDENT, HANG);
    }
    if lone {
        if context.is_open(PART_MEMBERS) {
            told(builder, loudest, HANG);
        }
        return;
    }
    for (k, news) in items.iter().enumerate() {
        let part = PART_MEMBERS + k as u32;
        let open = context.is_open(part);
        builder.push("\n");
        let start = builder.utf16();
        if shared.is_none() {
            builder.icon(glyph::CIRCLE_FILL, news_tone(news));
        }
        builder.toned(&cut(news_name(news), NAME_CHARS), TONE_CONTENT);
        if shared.is_none() {
            builder.push("  ");
            let at = builder.utf16();
            label(builder, news);
            builder.span(at, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
        }
        builder.push(" ");
        builder.icon(
            if open {
                glyph::CHEVRON_UP
            } else {
                glyph::CHEVRON_DOWN
            },
            TONE_SUBTLE,
        );
        builder.trim_space();
        builder.span(start, builder.utf16(), SPAN_SIZE, META);
        builder.span(start, builder.utf16(), SPAN_INDENT, HANG);
        builder.span(
            start,
            builder.utf16(),
            SPAN_PRESS,
            press(ACT_FOLD, part as i32),
        );
        if open {
            told(builder, news, HANG * 2);
        }
    }
}

/// Worst first: a block wears the loudest tone among its lines.
const RANK: [i32; 5] = [
    TONE_DANGER,
    TONE_WARNING,
    TONE_LINK,
    TONE_SUCCESS,
    TONE_SUBTLE,
];

fn news_tone(news: &ChildNews) -> i32 {
    match news.kind.as_str() {
        "movedHere" | "otherModel" | "fellBack" | "question" | "drift" | "waiting" => TONE_WARNING,
        "stopped" | "notStarted" | "messageLost" | "answerLost" | "landConflict" => TONE_DANGER,
        "landed" => TONE_SUCCESS,
        _ => TONE_SUBTLE,
    }
}

fn news_icon(news: &ChildNews) -> i32 {
    match news.kind.as_str() {
        "movedHere" => glyph::ARROW_DOWN_LEFT,
        "stopped" => glyph::STOP,
        "restarted" => glyph::REFRESH,
        "otherModel" => glyph::REPEAT,
        "fellBack" => glyph::ARROW_DOWN,
        "working" => glyph::PLAY,
        "notStarted" => glyph::TIMES,
        "allowed" | "landed" => glyph::CHECK,
        "messageLost" | "answerLost" => glyph::LINK_BROKEN,
        "question" => glyph::QUESTION_CIRCLE,
        "landConflict" | "drift" => glyph::GIT_BRANCH,
        "waiting" => glyph::PAUSE,
        _ => glyph::INFO_CIRCLE,
    }
}

fn news_name(news: &ChildNews) -> &str {
    news.title.as_deref().unwrap_or(&news.from)
}

/// What became of it, in a few words (newsLines.ts `newsLabel`).
fn label(builder: &mut Builder, news: &ChildNews) {
    let runner = news.runner.as_deref().unwrap_or("");
    let model = news.model.as_deref().unwrap_or("");
    let word = match news.kind.as_str() {
        "movedHere" => {
            builder.say(
                &w::CHAT_NOTICE_NEWS_KIND_MOVED_HERE,
                &[("runner", Arg::S(runner))],
            );
            return;
        }
        "otherModel" => {
            builder.say(
                &w::CHAT_NOTICE_NEWS_KIND_OTHER_MODEL,
                &[("model", Arg::S(model))],
            );
            return;
        }
        "fellBack" => {
            builder.say(
                &w::CHAT_NOTICE_NEWS_KIND_FELL_BACK,
                &[("model", Arg::S(model))],
            );
            return;
        }
        "stopped" => &w::CHAT_NOTICE_NEWS_KIND_STOPPED,
        "restarted" => &w::CHAT_NOTICE_NEWS_KIND_RESTARTED,
        "working" => &w::CHAT_NOTICE_NEWS_KIND_WORKING,
        "notStarted" => &w::CHAT_NOTICE_NEWS_KIND_NOT_STARTED,
        "allowed" => &w::CHAT_NOTICE_NEWS_KIND_ALLOWED,
        "messageLost" => &w::CHAT_NOTICE_NEWS_KIND_MESSAGE_LOST,
        "answerLost" => &w::CHAT_NOTICE_NEWS_KIND_ANSWER_LOST,
        "question" => &w::CHAT_NOTICE_NEWS_KIND_QUESTION,
        "landed" => &w::CHAT_NOTICE_NEWS_KIND_LANDED,
        "landConflict" => &w::CHAT_NOTICE_NEWS_KIND_LAND_CONFLICT,
        "drift" => &w::CHAT_NOTICE_NEWS_KIND_DRIFT,
        "waiting" => &w::CHAT_NOTICE_NEWS_KIND_WAITING,
        _ => {
            builder.push(&news.kind);
            return;
        }
    };
    builder.say(word, &[]);
}

const PREP_FAILED: &str = "Preparing the runner's workspace failed: ";

/// A cause's first sentence: up to a stop followed by a space or the end, so a version never cuts it.
fn first_sentence(text: &str) -> &str {
    let text = text.trim();
    let bytes = text.as_bytes();
    for (at, c) in text.char_indices() {
        if matches!(c, '.' | '!' | '?')
            && bytes
                .get(at + 1)
                .is_none_or(|next| next.is_ascii_whitespace())
        {
            return &text[..=at];
        }
    }
    text
}

fn outdated(failure: &str) -> bool {
    failure
        .strip_prefix("the runner \"")
        .and_then(|rest| rest.split_once('"'))
        .is_some_and(|(_, rest)| rest.starts_with(" runs an older build ("))
}

/// One piece of news as one sentence (newsLines.ts `newsSentence`).
fn sentence(news: &ChildNews) -> String {
    let mut builder = Builder::default();
    label(&mut builder, news);
    let label = builder.finish().text;
    let mut chars = label.chars();
    let capital: String = chars
        .next()
        .map(|first| first.to_uppercase().chain(chars).collect())
        .unwrap_or_default();
    if news.kind == "waiting"
        && let Some(blockers) = &news.blockers
    {
        let said: Vec<String> = blockers.iter().map(blocker).collect();
        return format!("{capital}: {}", said.join("; "));
    }
    let Some(cause) = news.cause.as_deref() else {
        return capital;
    };
    if news.kind == "movedHere" {
        let failure = cause.strip_prefix(PREP_FAILED).unwrap_or(cause);
        if outdated(failure) {
            return crate::render::words::said(
                &w::CHAT_NOTICE_NEWS_MOVED_OUTDATED,
                None,
                &[("runner", Arg::S(news.runner.as_deref().unwrap_or("")))],
            );
        }
        return format!("{capital}: {}", first_sentence(failure));
    }
    format!("{capital}: {}", first_sentence(cause))
}

/// A sibling that keeps a waiting subagent from starting, and how it stands (newsLines.ts `blockerLine`).
fn blocker(blocker: &ChildBlocker) -> String {
    let word = match blocker.stands.as_str() {
        "held" => &w::CHAT_NOTICE_NEWS_BLOCKER_HELD,
        "cancelled" => &w::CHAT_NOTICE_NEWS_BLOCKER_CANCELLED,
        "gone" => &w::CHAT_NOTICE_NEWS_BLOCKER_GONE,
        _ => &w::CHAT_NOTICE_NEWS_BLOCKER_FAILED,
    };
    crate::render::words::said(word, None, &[("name", Arg::S(&blocker.child))])
}

/// What the agent was told, under the name that opened it.
fn told(builder: &mut Builder, news: &ChildNews, hang: i32) {
    builder.push("\n");
    let at = builder.utf16();
    builder.styled_say(&w::CHAT_NOTICE_NEWS_TOLD, TONE_SUBTLE);
    builder.span(at, builder.utf16(), SPAN_SIZE, META);
    builder.span(at, builder.utf16(), SPAN_INDENT, hang);
    builder.push("\n");
    let at = builder.utf16();
    builder.push(news.sent.trim());
    builder.span(at, builder.utf16(), SPAN_OUTPUT, 0);
    builder.span(at, builder.utf16(), SPAN_INDENT, hang);
}

/// An answered need: its title, and how it ended in its card's colour.
pub fn need_wake(builder: &mut Builder, row: &TranscriptRow) {
    let Some(need) = &row.need_wake else {
        return;
    };
    let met = need.outcome == "met";
    let start = builder.utf16();
    builder.icon(
        if met {
            glyph::CHECK_CIRCLE
        } else {
            glyph::TIMES
        },
        if met { TONE_SUCCESS } else { TONE_DANGER },
    );
    builder.toned(&need.title, TONE_CONTENT);
    builder.push("  ");
    builder.styled_say(
        if met {
            &w::CHAT_NOTICE_PARTS_GIVEN
        } else {
            &w::CHAT_NOTICE_PARTS_DECLINED
        },
        if met { TONE_SUCCESS } else { TONE_DANGER },
    );
    builder.span(start, builder.utf16(), SPAN_SIZE, META);
    builder.hung(start, 2);
}

/// Keep just the job's name and elapsed time from a sandbox reminder.
fn waiting_for(text: &str) -> Option<String> {
    let (_, named) = text
        .strip_prefix("[sandbox: background job ")?
        .split_once("(\"")?;
    let (name, rest) = named.split_once("\") still running after ")?;
    let (elapsed, _) = rest.split_once(';')?;
    Some(format!("{} · {elapsed}", cut(name.trim(), NAME_CHARS)))
}

/// The jobs a failed CI run's prompt names, and whether it is a later failure said to the agent already on it (the
/// contract's `ciFailureNamed`).
fn ci_failure(text: &str) -> Option<(Vec<&str>, bool)> {
    for (opening, again) in [
        ("More of main's CI failed: run ", true),
        ("Main's CI is failing: run ", false),
    ] {
        let Some(run) = text.strip_prefix(opening) else {
            continue;
        };
        // `41 failed 2 jobs: "verify-core", "lint", on main of "web".`
        let (_, mut rest) = run.lines().next()?.split_once(": ")?;
        let mut jobs = Vec::new();
        while let Some(quoted) = rest.strip_prefix('"') {
            let (job, after) = quoted.split_once('"')?;
            jobs.push(job);
            rest = after.strip_prefix(", ").unwrap_or(after);
        }
        return (!jobs.is_empty()).then_some((jobs, again));
    }
    let listed = text
        .lines()
        .find_map(|line| line.strip_prefix("Failed jobs: ")?.strip_suffix('.'))?;
    Some((listed.split(", ").collect(), false))
}

/// The first few of `jobs`, the rest counted.
fn jobs_line(builder: &mut Builder, jobs: &[&str]) {
    let named = jobs[..jobs.len().min(JOBS_NAMED)].join(", ");
    match jobs.len() - jobs.len().min(JOBS_NAMED) {
        0 => builder.push(&named),
        more => builder.count(
            &w::CHAT_ERRANDS_JOBS_AND_MORE,
            more as i64,
            &[("jobs", Arg::S(&named)), ("count", Arg::N(more as i64))],
        ),
    }
}

const JOBS_NAMED: usize = 3;

/// A prompt the sandbox or the app composed (errands.ts): one quiet line naming what it is for and who sent it, the
/// prompt itself a press away. Any other words the sandbox spoke say its opening sentence instead (errands.ts
/// `sandboxWords`), never the owner's bubble. `false` for an errand this build does not know, drawn as the prompt it is.
pub fn errand(builder: &mut Builder, row: &TranscriptRow, context: &Context) -> bool {
    let sandbox = matches!(row.speaker, Some(Speaker::Sandbox { .. }));
    let (icon, label, detail): (i32, &Word, Option<&Word>) =
        match row.errand.as_deref().unwrap_or("") {
            "land-conflict" => (
                glyph::REFRESH,
                &w::CHAT_ERRANDS_RESOLVING_LAND_CONFLICT,
                Some(&w::CHAT_ERRANDS_SENT_BY_APP_LANDING),
            ),
            "verify-nudge" => (
                glyph::CHECK_CIRCLE,
                &w::CHAT_ERRANDS_CHECKING_WORK_JUST_DID,
                Some(&w::CHAT_ERRANDS_SENT_BY_SANDBOX_TURN),
            ),
            "land-breakage" => (
                glyph::WRENCH,
                &w::CHAT_ERRANDS_FIXING_WHAT_LAND_BROKE,
                Some(&w::CHAT_ERRANDS_SENT_BY_SANDBOX_LAND),
            ),
            "land-fix" | "land-fix-nudge" => (
                glyph::WRENCH,
                &w::CHAT_ERRANDS_FIXING_FAILING_MAIN_LINE,
                Some(&w::CHAT_ERRANDS_STARTED_BY_SANDBOX_FAILING_MAIN),
            ),
            "land-held" => (
                glyph::WRENCH,
                &w::CHAT_ERRANDS_MAIN_FAILED_ON_ITS_WORK,
                Some(&w::CHAT_ERRANDS_SENT_BY_SANDBOX_HELD),
            ),
            "push-fix" | "push-fix-nudge" => (
                glyph::WRENCH,
                &w::CHAT_ERRANDS_FIXING_PUSH_FINDINGS,
                Some(&w::CHAT_ERRANDS_SENT_BY_SANDBOX_PUSH),
            ),
            "ci-fix" | "ci-fix-nudge" => (
                glyph::WRENCH,
                &w::CHAT_ERRANDS_FIXING_FAILED_CI,
                Some(&w::CHAT_ERRANDS_SENT_BY_SANDBOX_CI),
            ),
            _ if sandbox => (glyph::SERVER, &w::CHAT_ERRANDS_FROM_SANDBOX, None),
            _ => return false,
        };
    // Said by its opening sentence where no errand names it, code marks dropped.
    let opening = waiting_for(row.text.trim()).unwrap_or_else(|| {
        first_sentence(row.text.trim().lines().next().unwrap_or("")).replace('`', "")
    });
    if detail.is_none() && opening.is_empty() {
        return false;
    }
    let open = context.is_open(PART_PROMPT);
    let start = builder.utf16();
    builder.icon(icon, TONE_SUBTLE);
    let at = builder.utf16();
    let failed = matches!(row.errand.as_deref(), Some("ci-fix" | "ci-fix-nudge"))
        .then(|| ci_failure(row.text.trim()))
        .flatten();
    let again = failed.as_ref().is_some_and(|(_, again)| *again);
    builder.say(
        if again {
            &w::CHAT_ERRANDS_CI_FAILED_AGAIN
        } else {
            label
        },
        &[],
    );
    builder.push(" · ");
    match (failed, detail) {
        (Some((jobs, _)), _) => jobs_line(builder, &jobs),
        (None, Some(word)) => builder.say(word, &[]),
        (None, None) => builder.push(&cut(&opening, OPENING_CHARS)),
    }
    builder.push(" ");
    chevron(builder, open);
    builder.span(at, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
    builder.span(start, builder.utf16(), SPAN_SIZE, META);
    builder.hung(start, 2);
    folds(builder, start, PART_PROMPT);
    if open {
        builder.push("\n");
        let at = builder.utf16();
        builder.toned(row.text.trim(), TONE_MUTED);
        builder.span(at, builder.utf16(), SPAN_SIZE, META);
        builder.span(at, builder.utf16(), SPAN_INDENT, HANG);
    }
    true
}

/// A code review's findings, inline where the agent reported them (ChatReviewCard.vue): its title and count, a line
/// per finding with the file it is in, a press away.
pub fn review(builder: &mut Builder, review: &Value) {
    let findings = review
        .get("findings")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    let start = builder.utf16();
    builder.icon(glyph::SEARCH, TONE_LINK);
    let at = builder.utf16();
    builder.say(&w::CHAT_CHAT_REVIEW_TITLE, &[]);
    builder.span(at, builder.utf16(), SPAN_BOLD, 0);
    builder.push("\t");
    let end = builder.utf16();
    if findings.is_empty() {
        builder.say(&w::CHAT_CHAT_REVIEW_CLEAN, &[]);
    } else {
        builder.count(&w::CHAT_CHAT_REVIEW_FINDINGS, findings.len() as i64, &[]);
    }
    builder.span(end, builder.utf16(), SPAN_END, 0);
    builder.span(end, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
    builder.span(start, builder.utf16(), SPAN_SIZE, 92);
    if review.get("superseded").and_then(Value::as_bool) == Some(true) {
        return;
    }
    for finding in findings {
        let field = |name: &str| finding.get(name).and_then(Value::as_str);
        builder.push("\n");
        let start = builder.utf16();
        let priority = finding.get("priority").and_then(Value::as_i64);
        builder.icon(
            glyph::CIRCLE_FILL,
            match priority {
                Some(0 | 1) => TONE_DANGER,
                Some(2) => TONE_WARNING,
                _ => TONE_SUBTLE,
            },
        );
        if let Some(priority) = priority {
            let at = builder.utf16();
            builder.push("P");
            builder.number(priority);
            builder.push(" ");
            builder.span(at, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
        }
        builder.toned(
            field("title").or_else(|| field("summary")).unwrap_or(""),
            TONE_CONTENT,
        );
        builder.hung(start, 2);
        if let Some(file) = field("file") {
            builder.push("\n");
            let at = builder.utf16();
            let line = finding.get("line").and_then(Value::as_i64);
            mono(builder, file.rsplit('/').next().unwrap_or(file));
            if let Some(line) = line {
                builder.push(":");
                builder.number(line);
            }
            let target = builder.target(match line {
                Some(line) => format!("file:{file}:{line}"),
                None => format!("file:{file}"),
            });
            builder.span(at, builder.utf16(), SPAN_TONE, TONE_SUBTLE);
            builder.span(at, builder.utf16(), SPAN_PRESS, press(ACT_TARGET, target));
            builder.span(at, builder.utf16(), SPAN_INDENT, HANG);
        }
        builder.span(start, builder.utf16(), SPAN_SIZE, META);
    }
}

/// Something the agent asked a person for, as it was raised: its glyph and its title. Its live state and its answer
/// are the needs panel's.
pub fn need(builder: &mut Builder, need: &Value) -> bool {
    let field =
        |value: &Value, name: &str| value.get(name).and_then(Value::as_str).map(str::to_owned);
    let subject = need.get("subject").unwrap_or(need);
    let title = field(need, "title")
        .or_else(|| field(subject, "name"))
        .or_else(|| field(subject, "entry"));
    let Some(title) = title else {
        return false;
    };
    let icon = match subject.get("kind").and_then(Value::as_str) {
        Some("secret") => glyph::KEY,
        Some("capability") => glyph::BOLT,
        Some("grant") => glyph::SHIELD,
        _ => glyph::QUESTION_CIRCLE,
    };
    let start = builder.utf16();
    builder.icon(icon, TONE_WARNING);
    builder.toned(&title, TONE_CONTENT);
    builder.span(start, builder.utf16(), SPAN_SIZE, META);
    builder.hung(start, 2);
    true
}
