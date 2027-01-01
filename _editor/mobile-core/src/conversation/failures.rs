//! What a failure's notice says of it, as the web says it (`models/agent-status/failureView.ts`): the sandbox's own
//! sentence, or the line of the failure's kind with the provider's words kept for the row's details. Words nothing coded
//! are read for the claim in them, past the wrappers the SDK and the CLI put in front.

use crate::bridge::FailureKind;
use crate::client::failure_kind_of;
use crate::render::catalog as w;
use crate::render::words::{Arg, Word, decimal_point, said as word};

/// A failure's own line, and the words its details hold where the line does not already say them.
pub struct Failure {
    pub line: String,
    pub said: Option<String>,
}

/// Words this short, on one line, are already their own line.
const SHORT: usize = 120;
/// A first sentence past this is a paragraph without a full stop, and is cut at a word.
const LONGEST: usize = 200;
/// A parenthetical longer than this is an aside, not part of the claim.
const ASIDE: usize = 30;

/// Whether what ended the turn is the free trial's end, whose one sentence is all its notice says.
pub fn trial_spent(error: Option<&str>) -> bool {
    matches!(error, Some("trial-unavailable" | "trial-exhausted"))
}

pub fn failure_of(message: &str, error: Option<&str>, own: bool) -> Failure {
    let plain = |line: &Word| Failure {
        line: word(line, None, &[]),
        said: None,
    };
    match error {
        _ if trial_spent(error) => return plain(&w::CHAT_FAILURE_TRIAL_SPENT),
        Some("agent-busy") => return plain(&w::CHAT_SANDBOX_NOTICE_AGENT_BUSY),
        Some("sandbox-memory-low") => {
            return match memory_share(message) {
                None => plain(&w::CHAT_SANDBOX_NOTICE_MEMORY_LOW),
                Some(share) => Failure {
                    line: word(
                        &w::CHAT_SANDBOX_NOTICE_MEMORY_LOW_SHARE,
                        None,
                        &[("share", Arg::S(&share))],
                    ),
                    said: None,
                },
            };
        }
        Some("workspace-broken") => return behind(&w::CHAT_FAILURE_WORKSPACE_BROKEN, message),
        Some("runner-unfit") => return behind(&w::CHAT_FAILURE_RUNNER_UNFIT, message),
        _ => {}
    }
    let kind = error.and_then(failure_kind_of);
    let line = kind.and_then(kind_line);
    if own {
        return own_line(message, line);
    }
    match (error, line) {
        (_, Some(line)) => behind(line, message),
        // A warning the runtime went on past keeps its own words.
        (Some(_), None) if kind.is_some() => spoken(message).unwrap_or_else(|| Failure {
            line: message.to_owned(),
            said: None,
        }),
        // A code this build does not know: the sandbox that coded it had something to say beyond the words.
        (Some(_), None) => behind(&w::CHAT_FAILURE_UNCLASSIFIED, message),
        (None, None) => uncoded(message),
    }
}

/// The failure a row from before failures were coded says, by the marks only a provider's or a harness's words carry.
pub fn unmarked(text: &str) -> Option<Failure> {
    marked(text).then(|| uncoded(text))
}

/// `line`, with everything that was said kept for the details.
fn behind(line: &Word, message: &str) -> Failure {
    Failure {
        line: word(line, None, &[]),
        said: Some(message.to_owned()),
    }
}

/// The line of a failure's kind; none for a warning, which has only its own words.
fn kind_line(kind: FailureKind) -> Option<&'static Word> {
    Some(match kind {
        FailureKind::Access => &w::CHAT_FAILURE_ACCESS,
        FailureKind::SignedOut => &w::CHAT_FAILURE_SIGNED_OUT,
        FailureKind::Key => &w::CHAT_FAILURE_KEY,
        FailureKind::Outage => &w::CHAT_FAILURE_OUTAGE,
        FailureKind::Offline => &w::CHAT_FAILURE_OFFLINE,
        FailureKind::Model => &w::CHAT_FAILURE_MODEL,
        FailureKind::Settings => &w::CHAT_FAILURE_SETTINGS,
        FailureKind::ContextFull => &w::CHAT_FAILURE_CONTEXT_FULL,
        FailureKind::Update => &w::CHAT_FAILURE_UPDATE,
        FailureKind::Flagged => &w::CHAT_FAILURE_FLAGGED,
        FailureKind::Limit => &w::CHAT_FAILURE_LIMIT,
        FailureKind::Privacy => &w::CHAT_FAILURE_PRIVACY,
        FailureKind::Held => &w::CHAT_FAILURE_HELD,
        FailureKind::CutShort => &w::CHAT_FAILURE_CUT_SHORT,
        FailureKind::Command => &w::CHAT_FAILURE_COMMAND,
        FailureKind::Advisory => return None,
    })
}

/// The sandbox's own sentence: whole while it fits a row or two, else led by its first claim and kept whole for the
/// details. Never the kind's line in its place, since one code covers causes the sandbox tells apart in its words.
fn own_line(message: &str, kind: Option<&'static Word>) -> Failure {
    let whole = message.trim();
    if short(whole) {
        return Failure {
            line: whole.to_owned(),
            said: None,
        };
    }
    let claim = first_claim(whole);
    match kind {
        Some(line) if !has_word(&claim) => behind(line, message),
        _ => Failure {
            line: claim,
            said: Some(message.to_owned()),
        },
    }
}

fn uncoded(message: &str) -> Failure {
    let low = message.to_ascii_lowercase();
    let flagged = [
        "safeguards flagged this message",
        "safeguards flagged this session",
        "safeguards stopped the response",
    ];
    if flagged.iter().any(|mark| holds(&low, mark, true)) {
        return behind(&w::CHAT_FAILURE_FLAGGED, message);
    }
    if message.starts_with("Command failed: ") {
        return behind(&w::CHAT_FAILURE_UNCLASSIFIED, message);
    }
    spoken(message).unwrap_or_else(|| behind(&w::CHAT_FAILURE_UNCLASSIFIED, message))
}

/// What words say as a line: the whole of a short sentence that is no provider's dump, else the first thing said past the
/// wrappers in front of it. None for words that say nothing.
fn spoken(message: &str) -> Option<Failure> {
    let whole = message.trim();
    if !has_word(whole) {
        return None;
    }
    let all = || {
        Some(Failure {
            line: whole.to_owned(),
            said: None,
        })
    };
    if short(whole) && !marked(whole) {
        return all();
    }
    let words = unwrapped(whole);
    if words.starts_with(['{', '[']) {
        return None;
    }
    let line = first_claim(&words);
    if !has_word(&line) {
        return None;
    }
    let bare = |text: &str| {
        text.trim_end_matches(|c: char| c.is_whitespace() || ".!?…".contains(c))
            .len()
    };
    if line[..bare(&line)] == whole[..bare(whole)] {
        return all();
    }
    Some(Failure {
        line,
        said: Some(message.to_owned()),
    })
}

fn short(whole: &str) -> bool {
    whole.chars().count() <= SHORT && !whole.contains('\n')
}

/// Whether anything in `text` says something: a bare status or punctuation does not.
fn has_word(text: &str) -> bool {
    text.chars().any(char::is_alphabetic)
}

/// Whether `text` carries a mark only a provider's or a harness's failure does.
fn marked(text: &str) -> bool {
    let low = text.to_ascii_lowercase();
    holds(text, "API Error", true)
        || holds(text, "Request ID:", false)
        || holds(text, "stderr:", false)
        || holds(&low, "error result:", false)
        || holds(&low, "safeguards flagged this", true)
        || low.match_indices("unexpected status ").any(|(at, mark)| {
            let code = low[at + mark.len()..].as_bytes();
            code.len() >= 3 && code[..3].iter().all(u8::is_ascii_digit)
        })
        // A stack's frame.
        || text.lines().skip(1).any(|line| line.trim_start().starts_with("at ") && line.starts_with(char::is_whitespace))
}

/// Whether `text` holds `mark` as words of its own, `closed` where nothing may follow its last one either.
fn holds(text: &str, mark: &str, closed: bool) -> bool {
    let word_char = |c: char| c.is_ascii_alphanumeric() || c == '_';
    text.match_indices(mark).any(|(at, _)| {
        !text[..at].ends_with(word_char)
            && !(closed && text[at + mark.len()..].starts_with(word_char))
    })
}

/// The provider's own words, without the wrappers in front of them: the SDK's result prefix, everything up to the CLI's
/// "API Error:" and the status after it, and the JSON body a routed provider answered with.
fn unwrapped(whole: &str) -> String {
    const RESULT: &str = "claude code returned an error result:";
    const API: &str = "API Error:";
    let bare = match whole.get(..RESULT.len()) {
        Some(head) if head.eq_ignore_ascii_case(RESULT) => whole[RESULT.len()..].trim_start(),
        _ => whole,
    };
    let mut words = bare;
    if let Some(at) = bare.find(API) {
        words = bare[at + API.len()..].trim_start();
        let status = words.bytes().take_while(u8::is_ascii_digit).count();
        if status == 3 {
            words = &words[3..];
        }
    }
    let words = words.trim();
    if words.starts_with('{')
        && let Some(message) = body_message(words)
    {
        return message;
    }
    if words.is_empty() { bare } else { words }.to_owned()
}

/// The first `"message"` a JSON body carries, read out of its text since a body cut off midway parses as nothing.
fn body_message(body: &str) -> Option<String> {
    let after = &body[body.find("\"message\"")? + 9..];
    let quoted = after.trim_start().strip_prefix(':')?.trim_start();
    let mut escaped = false;
    let end = quoted.bytes().skip(1).position(|byte| {
        let closes = byte == b'"' && !escaped;
        escaped = byte == b'\\' && !escaped;
        closes
    })?;
    serde_json::from_str(quoted.get(..end + 2)?).ok()
}

/// The line without a parenthetical that is long or holds a link; one never closed ends the line where it opened.
fn without_asides(line: &str) -> String {
    let (mut kept, mut from) = (String::new(), 0);
    let mut opened: Vec<usize> = Vec::new();
    for (at, byte) in line.bytes().enumerate() {
        if byte == b'(' {
            opened.push(at);
        } else if byte == b')'
            && let Some(start) = opened.pop()
        {
            let inside = &line[start + 1..at];
            let aside = inside.chars().count() > ASIDE
                || inside.contains("http://")
                || inside.contains("https://");
            if opened.is_empty() && aside {
                kept.push_str(line[from..start].trim_end());
                from = at + 1;
            }
        }
    }
    let end = opened.first().copied().unwrap_or(line.len());
    kept.push_str(&line[from..end]);
    kept.trim().to_owned()
}

/// Up to the first full stop outside any parentheses that ends a word, not one inside a version ("Opus 5.5's").
fn first_sentence(line: &str) -> &str {
    let mut depth = 0u32;
    for (at, byte) in line.bytes().enumerate() {
        match byte {
            b'(' => depth += 1,
            b')' => depth = depth.saturating_sub(1),
            b'.' | b'!' | b'?' if depth == 0 => {
                let rest = &line[at + 1..];
                if rest.is_empty() || rest.starts_with(char::is_whitespace) {
                    return &line[..=at];
                }
            }
            _ => {}
        }
    }
    line
}

/// The first thing words say, as one sentence. A path, an address or a body after a colon is where the claim ends.
fn first_claim(words: &str) -> String {
    let line = words
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or(words)
        .trim();
    let line = without_asides(line);
    let sentence = first_sentence(&line);
    let dump = sentence.match_indices(':').find(|(at, _)| {
        let rest = &sentence[at + 1..];
        let after = rest.trim_start();
        after.len() < rest.len()
            && ["file:", "http://", "https://", "/", "{", "["]
                .iter()
                .any(|start| after.starts_with(start))
    });
    match dump {
        // What named the dump goes with it: "…, url: http://…" leaves no dangling "url".
        Some((at, _)) if at >= 12 => {
            let claim = &sentence[..at];
            let named =
                claim.trim_end_matches(|c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-');
            let comma = named.trim_end().strip_suffix(',');
            settled(comma.filter(|_| named.len() < claim.len()).unwrap_or(claim))
        }
        _ => settled(sentence),
    }
}

/// Cut at a word near the limit; a line that ends in the middle of nothing gets a full stop.
fn settled(line: &str) -> String {
    let loose = |c: char| c.is_whitespace() || ",;:–—-".contains(c);
    let tidy = line.trim_end_matches(loose);
    if let Some((most, _)) = tidy
        .char_indices()
        .nth(LONGEST - 1)
        .filter(|_| tidy.chars().count() > LONGEST)
    {
        let room = &tidy[..most];
        let cut = room.rfind(' ').filter(|space| *space > LONGEST / 2);
        let kept = &room[..cut.unwrap_or(room.len())];
        let kept = kept.trim_end_matches(|c: char| c.is_whitespace() || ",;:".contains(c));
        return format!("{kept}…");
    }
    if tidy.ends_with(['.', '!', '?', '…', ')', '"', '\'', '`']) {
        tidy.to_owned()
    } else {
        format!("{tidy}.")
    }
}

/// A memory hold's figures in a few characters ("4.9/8.0 GiB"), read from the sandbox's sentence (`memoryTip.ts`
/// `memoryShare`); none where it names none.
fn memory_share(message: &str) -> Option<String> {
    // The number `text` ends on.
    let number = |text: &str| {
        let from = text
            .rfind(|c: char| !c.is_ascii_digit() && c != '.')
            .map_or(0, |at| at + 1);
        text[from..].parse::<f64>().ok()
    };
    let before = |phrase: &str| number(&message[..message.find(phrase)?]);
    // "17.6 GiB of 18.0 GiB used"
    let used = message[..message.find(" GiB used").unwrap_or(0)].rsplit_once(" GiB of ");
    let mut in_use = before(" GiB resident");
    if message.contains("with swap full") {
        in_use = in_use.map(|resident| resident + before(" GiB swapped").unwrap_or(0.0));
    }
    let in_use = in_use.or_else(|| number(used?.0))?;
    let against = message
        .split_once("against ")
        .and_then(|(_, rest)| number(rest.split_once(" GiB")?.0));
    let limit = against.or_else(|| number(used?.1))?;
    // What is held for work that just started counts too, or a turn it keeps back reads "low" with half the memory free.
    let in_use = in_use + before(" GiB held").unwrap_or(0.0);
    Some(format!("{in_use:.1}/{limit:.1} GiB").replace('.', decimal_point()))
}
