//! THE APP'S COMMANDS, AS THE PAGE OF A WINDOW OF THE ENGINE'S CALLS THEM. Tauri answers only pages it draws itself, so each
//! is named here a second time, with what it takes; a test holds this list to the app's own (lib.rs).

use super::super::{asking, editor, own_window, sandboxes, send, view::View};
use crate::{browser as own, os, os_settings};
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};
use tauri::ipc::{InvokeResponseBody, IpcResponse};

/// A command's answer: a status, a kind of file, and the bytes.
type Said = (i32, &'static str, Vec<u8>);

const JSON: &str = "application/json";

fn refused(why: &str) -> Said {
    (400, JSON, Value::from(why).to_string().into_bytes())
}

fn said(answer: Result<impl IpcResponse, String>) -> Said {
    match answer.map(IpcResponse::body) {
        Ok(Ok(InvokeResponseBody::Json(json))) => (200, JSON, json.into_bytes()),
        Ok(Ok(InvokeResponseBody::Raw(bytes))) => (200, "application/octet-stream", bytes),
        Ok(Err(error)) => refused(&error.to_string()),
        Err(why) => refused(&why),
    }
}

/// `sign_in` as a page writes it: `signIn`. Pure.
fn written(name: &str) -> String {
    let mut words = name.split('_');
    let mut written = words.next().unwrap_or_default().to_string();
    for word in words {
        let (first, rest) = word.split_at(1.min(word.len()));
        written.push_str(&first.to_ascii_uppercase());
        written.push_str(rest);
    }
    written
}

/// The argument `name` out of `given`; one left out is nothing.
fn taken<T: DeserializeOwned>(given: &mut Map<String, Value>, name: &str) -> Result<T, String> {
    let name = written(name);
    let value = given.remove(&name).unwrap_or_default();
    serde_json::from_value(value).map_err(|error| format!("{name}: {error}"))
}

/// The browser's own commands, which know the page that calls; then the system's few under the strip's signs, which do not,
/// and the two of those that need the app.
macro_rules! commands {
    (
        page { $($module:ident :: $name:ident ( $($taken:ident),* ))* }
        system { $($of:ident :: $verb:ident ( $($given:ident),* ))* }
        app { $($at:ident :: $change:ident ( $($with:ident),* ))* }
    ) => {
        #[cfg(test)]
        const NAMES: &[&str] = &[$(stringify!($name)),*];
        #[cfg(test)]
        const SYSTEM: &[&str] = &[$(stringify!($verb),)* $(stringify!($change)),*];

        /// Answers `command`, called by `page` with `given`, which is JSON.
        pub async fn call(command: &str, page: View, given: &[u8]) -> Said {
            let Ok(mut given) = serde_json::from_slice::<Map<String, Value>>(given) else {
                return refused("Not a command's arguments.");
            };
            let given = &mut given;
            match command {
                $(stringify!($name) => {
                    $(let $taken = match taken(given, stringify!($taken)) {
                        Ok(taken) => taken,
                        Err(why) => return refused(&why),
                    };)*
                    said($module::$name(page, $($taken),*).await)
                })*
                $(stringify!($verb) => {
                    $(let $given = match taken(given, stringify!($given)) {
                        Ok(taken) => taken,
                        Err(why) => return refused(&why),
                    };)*
                    said($of::$verb($($given),*).await)
                })*
                $(stringify!($change) => {
                    $(let $with = match taken(given, stringify!($with)) {
                        Ok(taken) => taken,
                        Err(why) => return refused(&why),
                    };)*
                    said($at::$change(page.app_handle().clone(), $($with),*).await)
                })*
                _ => refused("This page has no such command."),
            }
        }
    };
}

commands! {
    page {
        own::browser_state()
        own::browser_act(act)
        own_window::browser_carry(step)
        own::browser_place(place, cuts, tab)
        own::browser_picture()
        own::browser_focus_page()
        own::browser_reading(id)
        own::browser_reading_picture(id, url)
        own::browser_elsewhere()
        own::browser_history(since)
        own::browser_forget(what)
        own::browser_icons()
        own::browser_menu_words(words)
        own::browser_dark(when)
        own::browser_dark_site(on)
        own::browser_blocker(on, notices, strict)
        own::browser_blocker_site(on)
        own::browser_bookmarks()
        own::browser_keep_bookmarks(nodes)
        own::browser_suggest(url)
        own::browser_window(url, private)
        own::browser_permissions()
        own::browser_permit(permission, setting)
        own::browser_answer(id, reply)
        own::browser_clear_site()
        own::browser_extensions()
        own::browser_extension_offer(store, id)
        own::browser_extension_add(store, id, version)
        own::browser_extension_turn(id, on)
        own::browser_extension_remove(id)
        own::browser_extension_open(id, settings, at)
        own::browser_passwords(bring_in)
        own::browser_agents()
        own::browser_allow_agents(site, mode)
        own::browser_pause_agents(paused)
        asking::browser_watch_agents(on)
        asking::browser_answer_agents(id, answer)
        sandboxes::browser_disconnect_sandbox(url)
        sandboxes::browser_connect_sandbox()
        send::browser_send(id, sandbox, sign_in)
        editor::browser_roster()
        own::browser_script_code(ask, script)
        own::browser_script_turn(id, on)
        own::browser_script_remove(id)
        own::browser_clear_agent_activity()
        own::browser_default()
        own::browser_make_default()
    }
    system {
        os::os_status()
        os_settings::os_network_status()
        os_settings::os_wifi_list()
        os_settings::os_wifi_connect(ssid, password)
        os_settings::os_wifi_forget(ssid)
        os_settings::os_wifi_radio(on)
        os_settings::os_sound_status()
        os_settings::os_sound_set(volume, muted)
        os_settings::os_sound_outputs()
        os_settings::os_sound_output(id)
    }
    app {
        os::os_update(apply)
        os::os_reboot()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One the app has and this has not would be refused here and work everywhere else.
    #[test]
    fn every_command_of_the_browsers_is_answered() {
        let app = include_str!("../../lib.rs");
        let mut theirs: Vec<&str> = app
            .lines()
            .map(|line| line.trim().trim_end_matches(','))
            .filter_map(|line| line.strip_prefix("browser::"))
            .filter_map(|path| path.rsplit("::").next())
            .filter(|name| name.starts_with("browser_"))
            .filter(|name| {
                name.bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte == b'_')
            })
            .collect();
        let mut ours = NAMES.to_vec();
        theirs.sort_unstable();
        ours.sort_unstable();
        assert_eq!(ours, theirs);
    }

    /// Of the system's, a page of the engine's may call what one Tauri draws may (capabilities/browser.json).
    #[test]
    fn the_systems_commands_are_the_ones_the_browsers_page_is_granted() {
        let granted = include_str!("../../../capabilities/browser.json");
        let mut theirs: Vec<String> = granted
            .split('"')
            .filter_map(|word| word.strip_prefix("allow-os-"))
            .map(|name| format!("os_{}", name.replace('-', "_")))
            .collect();
        let mut ours = SYSTEM.to_vec();
        theirs.sort_unstable();
        ours.sort_unstable();
        assert_eq!(ours, theirs);
    }

    #[test]
    fn an_argument_is_named_as_a_page_writes_it() {
        assert_eq!(written("sign_in"), "signIn");
        assert_eq!(written("url"), "url");
        let mut given = Map::from_iter([("signIn".to_string(), Value::from(true))]);
        assert_eq!(taken(&mut given, "sign_in"), Ok(true));
        assert_eq!(taken::<Option<String>>(&mut given, "url"), Ok(None));
        assert!(taken::<u32>(&mut given, "id").is_err());
    }
}
