use super::WORKSPACE;
use serde::Serialize;
use tauri::AppHandle;

/* A SETUP'S REPORTS FOR A WORKSPACE PAGE FROM BEFORE THE PROCESS LIST (processes.rs). A setup handed over is said here on
 * every change, and at least every few seconds while it runs or waits (handed_setup.rs `HEARTBEAT`), beside the process it
 * is, so a page that reads only `intentic-desktop-setup` still draws the bar, and reads silence as the app being gone.
 * Nothing is stored: a page that opens later hears the next one. Nothing here moves anybody: a run that stops or asks
 * something is the process list's to say (processes.rs `attend`). _(2026-10-26) `alert_setup` brought This device in
 * over the workspace for a run that stopped, or flashed the taskbar over a run Home drew itself._ */

/// Where an install has got to. The web's `DesktopSetupReport` reads the same object (its environments/desktop.ts): a
/// field added here is optional there.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupReport {
    pub name: Option<String>,
    /// `running`, `waiting` (stopped for the requirements list to be answered), `failed`, `stopped` (by the
    /// user), `done`, or `closed` (its card put away).
    pub state: String,
    pub percent: f64,
    /// "Step 4 of 10".
    pub position: Option<String>,
    /// "about 3 min left".
    pub remaining: Option<String>,
    /// The running step's phase id, for the page's analytics rather than its screen.
    pub step: Option<String>,
    /// On `waiting`, what the question asks: `consent`, `restart` or `signOut`. The page words a restart as a
    /// restart, and keeps saying so after the card is put away, since the PC is still waiting for it. `pcSetup`: the
    /// setup is parked until this PC's own setup (Docker/WSL, onboarding.rs) is done, and carries on by itself then.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waiting_for: Option<String>,
    /// On `waiting`, the requirement ids on the card, for the page's analytics: never their sentences.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requirements: Option<Vec<String>>,
    /// Milliseconds since the epoch when the app sent this report, so the page can tell a quiet step from an app that is
    /// gone.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<f64>,
    /// During `pulling-image`, the sandbox image's bytes downloaded so far and in all, when ic reports them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub downloaded: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub download_total: Option<f64>,
    /// The estimate behind `remaining`, in seconds, for the page's own logic.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remaining_seconds: Option<f64>,
}

pub fn tell_workspace(app: &AppHandle, report: &SetupReport) {
    let Some(window) = crate::frame::face(app, WORKSPACE) else {
        return;
    };
    let _ = window.eval(setup_announcement(report));
}

/// The event as the page receives it. JSON is a JavaScript object literal since ES2019 (the two line
/// separators included), and serde escapes the quotes, so a sandbox named `"</script>` arrives as a name.
fn setup_announcement(report: &SetupReport) -> String {
    let detail = serde_json::to_string(report).unwrap_or_else(|_| "null".to_string());
    format!(
        "window.dispatchEvent(new CustomEvent('intentic-desktop-setup', {{ detail: {detail} }}));"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What the workspace page receives: the event it listens for, carrying the report as one object. The
    /// name is the one value a user typed, and it arrives as a string however it was spelled.
    #[test]
    fn the_setup_announcement_is_one_event_carrying_the_report() {
        let script = setup_announcement(&SetupReport {
            name: Some("my \"site\" </script>".into()),
            state: "running".into(),
            percent: 42.5,
            position: Some("Step 4 of 10".into()),
            remaining: Some("about 3 min left".into()),
            step: Some("pulling-image".into()),
            ..SetupReport::default()
        });
        assert!(script.starts_with("window.dispatchEvent(new CustomEvent('intentic-desktop-setup'"));
        assert!(script.contains("\"percent\":42.5"), "{script}");
        assert!(script.contains("\"state\":\"running\""), "{script}");
        // The quotes inside the name are escaped, so the script is still one statement.
        assert!(script.contains("my \\\"site\\\" </script>"), "{script}");
    }

    /// A setup stopped on a question says which one, so the page can word a restart as a restart; a running one
    /// carries neither field rather than two nulls.
    #[test]
    fn a_waiting_setup_says_what_it_waits_for() {
        let waiting = setup_announcement(&SetupReport {
            name: None,
            state: "waiting".into(),
            percent: 10.0,
            position: None,
            remaining: None,
            step: None,
            waiting_for: Some("restart".into()),
            requirements: Some(vec!["pending-restart".into()]),
            ..SetupReport::default()
        });
        assert!(waiting.contains("\"waitingFor\":\"restart\""), "{waiting}");
        assert!(
            waiting.contains("\"requirements\":[\"pending-restart\"]"),
            "{waiting}"
        );
        let running = setup_announcement(&SetupReport {
            name: None,
            state: "running".into(),
            percent: 10.0,
            ..SetupReport::default()
        });
        assert!(!running.contains("waitingFor"), "{running}");
        // An older page reads none of the heartbeat's fields, and a report without them says nothing about them.
        for field in ["\"at\"", "downloaded", "downloadTotal", "remainingSeconds"] {
            assert!(!running.contains(field), "{running}");
        }
    }

    /// A report as the page reads it: when it was sent, the pull's bytes and the estimate in seconds, camelCase.
    #[test]
    fn a_report_carries_when_it_was_sent_and_the_pulls_bytes() {
        let script = setup_announcement(&SetupReport {
            state: "running".into(),
            at: Some(1_760_270_400_000.0),
            downloaded: Some(838_860_800.0),
            download_total: Some(2_306_867_200.0),
            remaining_seconds: Some(312.0),
            ..SetupReport::default()
        });
        for field in [
            "\"at\":",
            "\"downloaded\":",
            "\"downloadTotal\":",
            "\"remainingSeconds\":",
        ] {
            assert!(script.contains(field), "{script}");
        }
    }
}
