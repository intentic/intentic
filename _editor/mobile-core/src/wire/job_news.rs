//! How a background job of the conversation is going, read off a row the record holds as the prompt the sandbox told the
//! agent it in (sandbox-contract `events/arrivals/job-news.ts`): such a row is news on its job, never a message, and
//! starts no turn. `golden/job-news.json` holds this reader to the web's answers.

use super::transcript::{JobNews, Role, Speaker, TranscriptRow};

const OPENS: &str = "[sandbox: background job ";
const RUNNING: &str = "\") still running after ";
const NOTHING_NEW: &str = "(no new output)";
const WAITING_OPENS: &str = "(waiting for input: ";
const WAITING_SAYS: &str = " is blocked reading its terminal";
const SKIPPED: &str = " earlier new lines in ";

/// Which job's news a stored prompt is; `None` for every other prompt.
pub fn news_of(prompt: &str) -> Option<JobNews> {
    let mut lines = prompt.trim_end().split('\n');
    let first = lines.next()?.strip_prefix(OPENS)?;
    // The label is a command where the job has no name, so it may hold quotes and brackets: read from both ends.
    let named = first.find(" (\"")?;
    let said = first.rfind(RUNNING).filter(|said| *said >= named + 3)?;
    let after = &first[said + RUNNING.len()..];
    let elapsed = &after[..after.find(';')?];
    let mut body: Vec<&str> = lines.collect();
    let waiting = body
        .last()
        .and_then(|last| last.strip_prefix(WAITING_OPENS))
        .and_then(|last| Some(last[..last.find(WAITING_SAYS)?].to_owned()));
    if waiting.is_some() {
        body.pop();
    }
    let skipped = body.first().and_then(|line| {
        let (count, file) = line.strip_prefix("… ")?.split_once(SKIPPED)?;
        file.starts_with(|c: char| !c.is_whitespace())
            .then(|| count.parse().ok())?
    });
    if skipped.is_some() {
        body.remove(0);
    }
    let output = body.join("\n");
    Some(JobNews {
        job: first[..named].to_owned(),
        label: first[named + 3..said].to_owned(),
        elapsed: elapsed.to_owned(),
        output: Some(output).filter(|output| !output.is_empty() && output != NOTHING_NEW),
        skipped,
        waiting,
        sent: prompt.to_owned(),
    })
}

/// `row` as a reader draws it: the sandbox's own row as the news it is, keeping its place and its moment. It was said into
/// a running turn, so there is no point above it to go back to.
pub fn read(mut row: TranscriptRow) -> TranscriptRow {
    if row.role != Role::User || !matches!(row.speaker, Some(Speaker::Sandbox { .. })) {
        return row;
    }
    let Some(news) = news_of(&row.text) else {
        return row;
    };
    row.role = Role::Notice;
    row.text = format!(
        "Background job \"{}\" was still running after {}.",
        news.label, news.elapsed
    );
    row.opened_at = row.sent_at.take().or(row.opened_at);
    row.speaker = None;
    row.errand = None;
    row.checkpoint_id = None;
    row.rewind_index = None;
    row.job_news = Some(news);
    row
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_news_the_golden_file_holds_as_the_web_does() {
        let file = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../_shared/sandbox-contract/golden/job-news.json"
        );
        let Ok(golden) = std::fs::read_to_string(file) else {
            return;
        };
        let golden: serde_json::Value = serde_json::from_str(&golden).unwrap();
        let cases = golden["cases"].as_array().unwrap();
        assert!(cases.len() > 5);
        for case in cases {
            let prompt = case["prompt"].as_str().unwrap();
            let read = serde_json::to_value(news_of(prompt)).unwrap();
            assert_eq!(read, case["news"], "{prompt}");
        }
    }

    #[test]
    fn reads_only_the_sandboxs_own_row_as_news() {
        let text = "[sandbox: background job j1 (\"Build\") still running after 3m; automatic progress]\nok";
        let row = |speaker: serde_json::Value| -> TranscriptRow {
            serde_json::from_value(serde_json::json!({
                "role": "user", "text": text, "run": "r1", "sentAt": 5, "checkpointId": "c1", "speaker": speaker,
            }))
            .unwrap()
        };
        let told = read(row(serde_json::json!({"kind": "sandbox"})));
        assert_eq!(told.role, Role::Notice);
        assert_eq!(told.opened_at.map(|at| at.0), Some(5));
        assert_eq!((&told.speaker, &told.checkpoint_id), (&None, &None));
        assert_eq!(told.job_news.unwrap().output.as_deref(), Some("ok"));
        let quoted = row(serde_json::json!({"kind": "person", "email": "a@b.c"}));
        assert_eq!(read(quoted.clone()), quoted);
    }
}
