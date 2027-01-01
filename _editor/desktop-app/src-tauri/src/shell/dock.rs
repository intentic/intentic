//! A DOCK WHOSE SCREENS STAY DARK (2027-01-01). Most docks with a plain USB plug are DisplayLink's, and a screen on one takes a
//! program of Synaptics' that no system may bring along: its owner has to accept Synaptics' agreement first
//! (_hosts/os/base/displaylink.blood). Somebody who plugs one in only sees that nothing happens, so a notification says what it
//! waits for and leads to the button, in System settings. Each dock says it once: some have one for its network alone.

use tauri::{AppHandle, Manager};

use crate::setup_link::{NoticeArgs, NoticeKind};
use crate::state::AppState;

/// What the system says of a dock that waits, each time its status is news (status.rs).
pub(super) fn heard(app: &AppHandle, dock: Option<&str>) {
    if let Some(dock) = dock.filter(|dock| app.state::<AppState>().dock_is_news(dock)) {
        crate::notice::show(app, notice(dock));
    }
}

/// Pure.
fn notice(dock: &str) -> NoticeArgs {
    NoticeArgs {
        key: "os-dock".to_string(),
        kind: NoticeKind::Asks,
        title: format!("Screens on {dock} are off"),
        body: Some(
            "They need software from Synaptics. Turn them on in System settings.".to_string(),
        ),
        path: Some(crate::notice::SYSTEM.to_string()),
        silent: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_dock_is_named_and_leads_to_the_systems_settings() {
        let said = notice("DisplayLink USB3.0 Dual Video Dock");
        assert_eq!(
            said.title,
            "Screens on DisplayLink USB3.0 Dual Video Dock are off"
        );
        assert_eq!(said.path.as_deref(), Some("intentic-app:system"));
    }
}
