//! Only the local System settings window gets these two commands. Nothing running a
//! check sends anything. Share rebuilds the preview from this PC before sending it.
use super::{change, intentic_os, off_thread, owned, scripts, Image, CHANGE_LIMIT};
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;

const QUESTIONS: [&str; 7] = [
    "sound",
    "microphone",
    "camera",
    "bluetooth",
    "controller",
    "secondScreen",
    "wake",
];

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Check {
    probe: Option<String>,
    #[serde(default)]
    answers: BTreeMap<String, String>,
}

fn args(check: &Check) -> Result<Vec<String>, String> {
    let mut args = owned(&["os", "check", "--json"]);
    if let Some(probe) = &check.probe {
        if !QUESTIONS.contains(&probe.as_str()) || !check.answers.is_empty() {
            return Err("invalid PC test".into());
        }
        args.extend(["--probe".into(), probe.clone()]);
    }
    for (question, answer) in &check.answers {
        if !QUESTIONS.contains(&question.as_str())
            || !matches!(answer.as_str(), "yes" | "no" | "skip")
        {
            return Err("invalid PC test answer".into());
        }
        args.extend(["--answer".into(), format!("{question}={answer}")]);
    }
    Ok(args)
}

fn run(image: &Image, check: &Check) -> Result<Value, String> {
    let ran = change(image, &args(check)?, CHANGE_LIMIT)?;
    let mut result = scripts::json_object_in(&ran.answer).ok_or("missing PC check")?;
    if let Some(report) = result.get_mut("share").filter(|value| value.is_object()) {
        // This exact string is what the window displays and the only body Share accepts.
        *report = Value::String(serde_json::to_string_pretty(report).map_err(|e| e.to_string())?);
    }
    Ok(result)
}

#[tauri::command]
pub async fn os_pc_check(check: Check) -> Result<Value, String> {
    intentic_os()?;
    off_thread(move |image| run(image, &check)).await
}

#[tauri::command]
pub async fn os_pc_share(answers: BTreeMap<String, String>, preview: String) -> Result<(), String> {
    let checked = os_pc_check(Check {
        probe: None,
        answers,
    })
    .await?;
    if checked["share"].as_str() != Some(&preview) {
        return Err("PC report changed".into());
    }
    // No account session, cookies, redirect, automatic retry or persistent queue.
    crate::tls::install_provider();
    let response = reqwest::Client::builder()
        .timeout(CHANGE_LIMIT)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .build()
        .map_err(|e| e.to_string())?
        .post("https://api.intentic.dev/compat/pcs")
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(preview)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err("PC report refused".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_named_probe_or_fixed_answers_reach_ic() {
        let mut check = Check::default();
        assert_eq!(args(&check).unwrap(), ["os", "check", "--json"]);
        check.probe = Some("--share".into());
        assert!(args(&check).is_err());
        check.probe = Some("camera".into());
        assert_eq!(args(&check).unwrap()[4], "camera");
        check.answers.insert("sound".into(), "yes".into());
        assert!(args(&check).is_err());
        check.probe = None;
        assert_eq!(args(&check).unwrap()[4], "sound=yes");
        check.answers.insert("sound".into(), "my network".into());
        assert!(args(&check).is_err());
    }
}
