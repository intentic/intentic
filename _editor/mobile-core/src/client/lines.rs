//! Which of a vendor's models are releases of one line, and the order they are listed in, read off their ids as the
//! sandbox contract's `models/model-order.ts` does: the phone's picker shows one row per line, at its newest.

use std::cmp::Ordering;

/// The words that place an id on a rung (`TIER_RANK`): the frontier, the everyday workhorse, the cheap end. The last one
/// an id holds wins, and one that holds none stands with the frontier.
const TIERS: [(&str, u8); 18] = [
    ("opus", 0),
    ("fable", 0),
    ("pro", 0),
    ("max", 0),
    ("ultra", 0),
    ("heavy", 0),
    ("sonnet", 1),
    ("flash", 1),
    ("hydrogen", 1),
    ("helium", 1),
    ("mini", 1),
    ("ember", 1),
    ("haiku", 2),
    ("oss", 2),
    ("lite", 2),
    ("nano", 2),
    ("fast", 2),
    ("small", 2),
];

/// A release's own ladder (Codex's Sol over Terra over Luna).
const RELEASE_TIERS: [(&str, u8); 3] = [("sol", 0), ("terra", 1), ("luna", 2)];

/// Levels an id names below its vendor's default: a quieter row of its tier.
const THINKING: [(&str, u8); 7] = [
    ("minimal", 0),
    ("none", 0),
    ("low", 1),
    ("medium", 3),
    ("high", 4),
    ("max", 4),
    ("thinking", 4),
];
const UNSTATED_THINKING: u8 = 2;

/// The words a routed channel ends an id on to fix one thinking level in its name (`LEVEL_WORDS`).
const LEVELS: [&str; 6] = ["tiered", "minimal", "low", "medium", "high", "xhigh"];

/// Google's lines that go on under a new name, which it ships with no number: they stand at its fourth release
/// (`UNNUMBERED_RELEASE`).
const RENAMED: [&str; 3] = ["gemini-helium", "gemini-carbon", "gemini-neon"];

fn segments(id: &str) -> impl Iterator<Item = &str> {
    id.split(['-', '_'])
}

/// Digits and dots, a `v` or `k` before them tolerated (`5.1`, `k3`).
fn is_version(segment: &str) -> bool {
    let digits = segment
        .strip_prefix(['v', 'k', 'V', 'K'])
        .unwrap_or(segment);
    !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit() || b == b'.')
}

/// The line an id is a release of: the id without its version (`claude-opus` for `claude-opus-5-6`).
pub(super) fn family_of(id: &str) -> String {
    let stem = segments(id)
        .filter(|segment| !is_version(segment))
        .collect::<Vec<_>>()
        .join("-");
    if stem.is_empty() { id.to_owned() } else { stem }
}

/// An id's version by component, and its date stamp (0 for none).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(super) struct Release {
    version: Vec<i64>,
    date: i64,
}

impl Release {
    /// The version as one word (`5.6`), empty for an id that carries none: two catalogs that spell one model two ways
    /// agree on it.
    pub(super) fn version(&self) -> String {
        let parts: Vec<String> = self.version.iter().map(i64::to_string).collect();
        parts.join(".")
    }

    /// Newest first; a component one lacks is older than any.
    fn newest_first(&self, other: &Release) -> Ordering {
        let longest = self.version.len().max(other.version.len());
        let part = |release: &Release, at: usize| release.version.get(at).copied().unwrap_or(-1);
        (0..longest)
            .map(|at| part(other, at).cmp(&part(self, at)))
            .find(|order| order.is_ne())
            .unwrap_or_else(|| other.date.cmp(&self.date))
    }
}

pub(super) fn release_of(id: &str) -> Release {
    // xAI numbers its releases as decimals: 4.20 is 4.2, out before 4.3.
    let decimal = id
        .to_lowercase()
        .split('/')
        .any(|part| part.starts_with("grok-"));
    let mut release = Release::default();
    for segment in segments(id).filter(|segment| is_version(segment)) {
        let digits = segment.trim_start_matches(['v', 'k', 'V', 'K']);
        if digits.len() >= 6 && digits.bytes().all(|b| b.is_ascii_digit()) {
            release.date = release.date.max(digits.parse().unwrap_or(0));
            continue;
        }
        let parts: Vec<&str> = digits.split('.').collect();
        for (at, part) in parts.iter().enumerate() {
            let part = match part.strip_suffix('0') {
                Some(tenth) if decimal && at == 1 && parts.len() == 2 && tenth.len() == 1 => tenth,
                _ => part,
            };
            release.version.extend(part.parse::<i64>().ok());
        }
    }
    if release.version.is_empty() && RENAMED.contains(&line_of(id).as_str()) {
        release.version = vec![4, 1];
    }
    release
}

/// The family without the thinking level spelled at its end.
fn line_of(id: &str) -> String {
    let family = family_of(id);
    let mut words: Vec<&str> = family.split('-').collect();
    while words.len() > 1 && words.last().is_some_and(|word| LEVELS.contains(word)) {
        words.pop();
    }
    words.join("-")
}

/// The rank of the last word of `family` that has one.
fn last_rank(family: &str, ranks: &[(&str, u8)]) -> Option<u8> {
    family
        .split('-')
        .filter_map(|word| ranks.iter().find(|(name, _)| *name == word))
        .map(|(_, rank)| *rank)
        .next_back()
}

/// The order a vendor's models are listed in (`compareModelIds`): by rung, a quiet level after its tier's ordinary rows,
/// the newest release first, then a release's own ladder.
pub(super) fn compare(left: &str, right: &str) -> Ordering {
    let (left_family, right_family) = (family_of(left), family_of(right));
    let tier = |family: &str| last_rank(family, &TIERS).unwrap_or(0);
    let quiet = |family: &str| {
        last_rank(family, &THINKING).unwrap_or(UNSTATED_THINKING) < UNSTATED_THINKING
    };
    let ladder = |family: &str| last_rank(family, &RELEASE_TIERS).map_or(-1, i16::from);
    tier(&left_family)
        .cmp(&tier(&right_family))
        .then_with(|| quiet(&left_family).cmp(&quiet(&right_family)))
        .then_with(|| release_of(left).newest_first(&release_of(right)))
        .then_with(|| ladder(&left_family).cmp(&ladder(&right_family)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sorted(ids: &[&str]) -> Vec<String> {
        let mut ids: Vec<String> = ids.iter().map(|id| (*id).to_owned()).collect();
        ids.sort_by(|left, right| compare(left, right));
        ids
    }

    #[test]
    fn a_line_is_an_id_without_its_version() {
        assert_eq!(family_of("claude-opus-5-6"), "claude-opus");
        assert_eq!(family_of("claude-haiku-5-5-20261001"), "claude-haiku");
        assert_eq!(family_of("gpt-6.3-astra"), "gpt-astra");
        assert_eq!(family_of("kimi-k3"), "kimi");
        assert_eq!(family_of("5.1"), "5.1");
        assert_eq!(family_of(""), "");
    }

    #[test]
    fn a_release_reads_its_numbers_and_its_stamp_apart() {
        assert_eq!(release_of("claude-opus-5-6").version(), "5.6");
        assert_eq!(
            release_of("claude-haiku-5-5-20261001"),
            Release {
                version: vec![5, 5],
                date: 20_261_001
            }
        );
        // The same release under either catalog's spelling.
        assert_eq!(release_of("claude-opus-5.6"), release_of("claude-opus-5-6"));
        // xAI's 4.20 is 4.2; anybody else's twentieth minor is one.
        assert_eq!(release_of("grok-4.20").version(), "4.2");
        assert_eq!(release_of("glm-4.20").version(), "4.20");
        // Google's renamed lines ship with no number, and are its newest.
        assert_eq!(release_of("gemini-helium").version(), "4.1");
        assert_eq!(release_of("gemini-pro-agent").version(), "");
    }

    #[test]
    fn the_strongest_lead_and_the_newest_of_a_tier_before_the_older() {
        assert_eq!(
            sorted(&[
                "claude-sonnet-5-6",
                "claude-haiku-5-5",
                "claude-opus-5",
                "claude-opus-5-6",
                "claude-fable-5-5",
            ]),
            [
                "claude-opus-5-6",
                "claude-fable-5-5",
                "claude-opus-5",
                "claude-sonnet-5-6",
                "claude-haiku-5-5",
            ]
        );
        assert_eq!(
            sorted(&["gpt-6-luna", "gpt-6-terra", "gpt-5.6-sol", "gpt-6-sol"]),
            ["gpt-6-sol", "gpt-6-terra", "gpt-6-luna", "gpt-5.6-sol"]
        );
        // A level below the default is a quieter row of its tier, whatever numbers it carries.
        assert_eq!(
            sorted(&["gemini-3.1-pro-low", "gemini-pro-agent"]),
            ["gemini-pro-agent", "gemini-3.1-pro-low"]
        );
    }
}
