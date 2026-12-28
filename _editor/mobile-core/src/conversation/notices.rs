//! What happened around the agent's words, as the web's phone transcript draws it (`transcript/notices`,
//! `models/conversations/transcript/sandboxNotice.ts`): a sandbox notice in the reader's language, said from its code
//! and facts where this build knows the code (its English text otherwise); a turn's receipt, the notices it counts
//! behind one line; what arrived for the agent (a report, a message, a watch that fired), alone or as the block a
//! fleet's back-to-back reports make; news of a subagent; an answered need; a message the sandbox composed; and the
//! smaller things an agent's row ends on (a background job, a review's findings, the documents it made).

use super::layout::{Context, Receipt, notice_code};
use super::row::{
    HANG, PART_ARRIVAL, PART_DOCUMENTS, PART_MEMBERS, PART_PROMPT, PART_RECEIPT, chevron, clock,
    cut, elapsed, folds, glyph, mono,
};
use crate::render::catalog as w;
use crate::render::words::{Arg, Word};
use crate::render::{
    ACT_FOLD, ACT_TARGET, Builder, META, SPAN_BOLD, SPAN_END, SPAN_INDENT, SPAN_OUTPUT, SPAN_PRESS,
    SPAN_SIZE, SPAN_TONE, TONE_CONTENT, TONE_DANGER, TONE_LINK, TONE_MUTED, TONE_SUBTLE,
    TONE_SUCCESS, TONE_WARNING, press,
};
use crate::wire::transcript::{
    AgentWords, ChildBlocker, ChildNews, SandboxSender, Speaker, ToolContent, ToolKind, ToolStatus,
    TranscriptRow,
};
use serde_json::{Map, Value};

const SUBJECT_CHARS: usize = 120;
const GIST_CHARS: usize = 72;
const NAME_CHARS: usize = 48;
// How much of the sandbox's own words a line says before its words are opened.
const OPENING_CHARS: usize = 120;

type Params = Map<String, Value>;

fn params(row: &TranscriptRow) -> Option<&Params> {
    row.notice_code.as_ref()?.get("params")?.as_object()
}

fn text<'a>(params: Option<&'a Params>, name: &str) -> Option<&'a str> {
    params?.get(name)?.as_str()
}

fn number(params: Option<&Params>, name: &str) -> Option<i64> {
    params?.get(name)?.as_f64().map(|value| value as i64)
}

fn flag(params: Option<&Params>, name: &str) -> bool {
    params
        .and_then(|params| params.get(name))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

/// The notice's line in the reader's language, said from its code; `false`, with nothing written, where only its
/// own text can say it (a code this build does not know, a failure in the provider's words, a switch named by the
/// provider catalog). In git's words, or the web's `plain` ones for a hands-off sandbox (`LAND_WORDS`).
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
        // Neither a token count nor a model's name, which say nothing to who reads plain words.
        "freshStart" if plain => {
            let why = match text(params, "why").unwrap_or("") {
                "budget" => &w::CHAT_SANDBOX_NOTICE_FRESH_START_PLAIN_BUDGET,
                "cold" => &w::CHAT_SANDBOX_NOTICE_FRESH_START_PLAIN_COLD,
                "asked" => &w::CHAT_SANDBOX_NOTICE_FRESH_START_ASKED,
                "cleared" => &w::CHAT_SANDBOX_NOTICE_FRESH_START_CLEARED,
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
                ("cleared", _) => builder.say(&w::CHAT_SANDBOX_NOTICE_FRESH_START_CLEARED, &[]),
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
                "cold" => &w::CHAT_SANDBOX_NOTICE_ACCOUNT_MOVED_COLD,
                _ => return false,
            };
            builder.say(word, &[("from", s("from")), ("to", s("to"))]);
        }
        _ => return false,
    }
    true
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
    if super::layout::FAILURE_CODES.contains(&code) {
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

/// A notice in the column: its glyph, then its line in the meta tier.
pub fn notice(builder: &mut Builder, row: &TranscriptRow, plain: bool) {
    let (icon, tone) = look(row);
    let start = builder.utf16();
    builder.icon(icon, tone);
    let at = builder.utf16();
    if !said(builder, row, plain) {
        let failed =
            notice_code(row).is_some_and(|code| super::layout::FAILURE_CODES.contains(&code));
        let words = if failed {
            super::without_stderr(&row.text)
        } else {
            &row.text
        };
        builder.push(words.trim());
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
        }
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
    builder.count(&w::CHAT_NOTICE_RECEIPT_EVENTS, receipt.count as i64, &[]);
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
            notice(builder, row, context.plain);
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
    builder.say(label, &[]);
    builder.push(" · ");
    match detail {
        Some(word) => builder.say(word, &[]),
        None => builder.push(&cut(&opening, OPENING_CHARS)),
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

/// A web page is a deliverable only when the turn made it or named it in its last words.
pub fn documents_of(rows: &[TranscriptRow], last: &str) -> Vec<String> {
    let mut paths = Vec::new();
    for tool in rows.iter().flat_map(|row| row.tools.iter().flatten()) {
        if tool.status != ToolStatus::Completed
            || !matches!(tool.category, ToolKind::Edit | ToolKind::Execute)
        {
            continue;
        }
        let diffs = tool
            .content
            .iter()
            .flatten()
            .filter_map(|content| match content {
                ToolContent::Diff { path, old_text, .. } if tool.category == ToolKind::Edit => {
                    Some((path.as_str(), old_text.is_none()))
                }
                _ => None,
            });
        let made: Vec<_> = diffs
            .clone()
            .filter_map(|(path, new)| new.then_some(path))
            .collect();
        let locations = tool
            .locations
            .iter()
            .flatten()
            .map(|location| location.path.as_str());
        for path in locations.chain(diffs.map(|(path, _)| path)) {
            let lower = path.to_ascii_lowercase();
            if (lower.ends_with(".html") || lower.ends_with(".htm"))
                && !made.contains(&path)
                && !last.contains(path.rsplit('/').next().unwrap_or(path))
            {
                continue;
            }
            if document_kind(path).is_some() && !paths.iter().any(|held| held == path) {
                paths.push(path.to_owned());
            }
        }
    }
    paths
}

const DOCUMENTS: usize = 3;

pub fn documents(builder: &mut Builder, context: &Context) {
    let paths = &context.documents;
    if paths.is_empty() {
        return;
    }
    builder.block(false);
    let shown = if context.is_open(PART_DOCUMENTS) || paths.len() <= DOCUMENTS + 1 {
        paths.len()
    } else {
        DOCUMENTS
    };
    for path in &paths[..shown] {
        builder.line();
        let Some(kind) = document_kind(path) else {
            continue;
        };
        let start = builder.utf16();
        builder.icon(
            if path.to_ascii_lowercase().ends_with(".pdf") {
                glyph::FILE_PDF
            } else {
                glyph::FILE
            },
            TONE_LINK,
        );
        let at = builder.utf16();
        builder.push(path.rsplit('/').next().unwrap_or(path));
        builder.span(at, builder.utf16(), SPAN_BOLD, 0);
        builder.push("  ");
        builder.styled_say(kind, TONE_SUBTLE);
        let target = builder.target(format!("file:{path}"));
        builder.span(
            start,
            builder.utf16(),
            SPAN_PRESS,
            press(ACT_TARGET, target),
        );
        builder.span(start, builder.utf16(), SPAN_SIZE, META);
        builder.hung(start, 2);
    }
    if shown == paths.len() {
        return;
    }
    builder.push("\n");
    let start = builder.utf16();
    builder.push("+");
    builder.number((paths.len() - shown) as i64);
    builder.push(" ");
    chevron(builder, false);
    builder.span(start, builder.utf16(), SPAN_TONE, TONE_MUTED);
    builder.span(start, builder.utf16(), SPAN_SIZE, META);
    folds(builder, start, PART_DOCUMENTS);
}

/// The kind a document's extension names, for the extensions a turn's deliverables are (deliverables.ts).
fn document_kind(path: &str) -> Option<&'static Word> {
    let extension = path.rsplit_once('.')?.1.to_ascii_lowercase();
    Some(match extension.as_str() {
        "docx" => &w::CHAT_CHAT_TURN_DELIVERABLES_WORD,
        "pptx" => &w::CHAT_CHAT_TURN_DELIVERABLES_SLIDES,
        "xlsx" => &w::CHAT_CHAT_TURN_DELIVERABLES_SHEET,
        "pdf" => &w::CHAT_CHAT_TURN_DELIVERABLES_PDF,
        "html" | "htm" => &w::CHAT_CHAT_TURN_DELIVERABLES_PAGE,
        "odt" => &w::CHAT_CHAT_TURN_DELIVERABLES_ODT,
        "ods" => &w::CHAT_CHAT_TURN_DELIVERABLES_ODS,
        "odp" => &w::CHAT_CHAT_TURN_DELIVERABLES_ODP,
        "rtf" => &w::CHAT_CHAT_TURN_DELIVERABLES_RTF,
        _ => return None,
    })
}
