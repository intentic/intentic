//! THE LAST FIVE MINUTES OF THE SCREEN, for agents that may see it: whether they are kept, `ic os past`. What is kept stays
//! with the machine agent's own `ic os past keep`, and nothing of it comes here.

use serde::{Deserialize, Serialize};

use super::{answer, call, change, intentic_os, off_thread, Answer, CHANGE_LIMIT, READ_LIMIT};
use crate::os;

/// `ic os past status --json`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Past {
    pub screen_history: bool,
}

impl Answer for Past {
    fn valid(&self) -> bool {
        true
    }
}

const STATUS: [&str; 4] = ["os", "past", "status", "--json"];

fn set_args(on: bool) -> [&'static str; 3] {
    ["os", "past", if on { "on" } else { "off" }]
}

/// Whether they are kept. Null where this is not Intentic OS, or a system from before it.
#[tauri::command]
pub async fn os_screen_history() -> Result<Option<bool>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    off_thread(|image| {
        let ran = call(image, &STATUS, None, READ_LIMIT)?;
        Ok(answer::<Past>(&ran.answer).map(|past| past.screen_history))
    })
    .await
}

/// `ic os past <on|off>`. Off lets go of what was kept.
#[tauri::command]
pub async fn os_screen_history_set(on: bool) -> Result<(), String> {
    intentic_os()?;
    off_thread(move |image| change(image, &set_args(on), CHANGE_LIMIT).map(drop)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_is_asked_as_ic_spells_it_and_only_a_plain_answer_counts() {
        assert_eq!(set_args(true).join(" "), "os past on");
        assert_eq!(set_args(false).join(" "), "os past off");
        let said = |text: &str| answer::<Past>(text).map(|past| past.screen_history);
        assert_eq!(said(r#"{"screenHistory":true}"#), Some(true));
        // From before there was any: ic's help, or its refusal.
        assert_eq!(said(""), None);
    }
}
