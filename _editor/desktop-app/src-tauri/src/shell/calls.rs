//! THE SYSTEM'S COMMANDS, AS A PAGE THE BROWSER'S ENGINE DRAWS CALLS THEM (browser/engine/calls.rs): the few under the signs of
//! the bar, which no page of a tab is granted.

use crate::browser::engine::calls::{refused, said, taken};
use crate::os_settings::power;
use crate::os_settings::{bluetooth, brightness};
use crate::seams::{Said, Saying};
use crate::{os, os_settings};
use serde_json::{Map, Value};
use tauri::AppHandle;

fn answered(said: Said) -> Saying {
    Box::pin(std::future::ready(said))
}

/// The ones that need nothing of the app, and the two that do.
macro_rules! commands {
    (
        system { $($of:ident :: $verb:ident ( $($given:ident),* ))* }
        app { $($at:ident :: $change:ident ( $($with:ident),* ))* }
    ) => {
        #[cfg(test)]
        const NAMES: &[&str] = &[$(stringify!($verb),)* $(stringify!($change)),*];

        pub(super) fn call(app: &AppHandle, command: &str, given: &mut Map<String, Value>) -> Option<Saying> {
            match command {
                $(stringify!($verb) => {
                    $(let $given = match taken(given, stringify!($given)) {
                        Ok(taken) => taken,
                        Err(why) => return Some(answered(refused(&why))),
                    };)*
                    Some(Box::pin(async move { said($of::$verb($($given),*).await) }))
                })*
                $(stringify!($change) => {
                    $(let $with = match taken(given, stringify!($with)) {
                        Ok(taken) => taken,
                        Err(why) => return Some(answered(refused(&why))),
                    };)*
                    let app = app.clone();
                    Some(Box::pin(async move { said($at::$change(app, $($with),*).await) }))
                })*
                _ => None,
            }
        }
    };
}

commands! {
    system {
        os::os_status()
        power::os_power_state()
        power::os_power_rest()
        power::os_power_sleep()
        os_settings::os_network_status()
        os_settings::os_wifi_list()
        os_settings::os_wifi_connect(ssid, password)
        os_settings::os_wifi_forget(ssid)
        os_settings::os_wifi_radio(on)
        bluetooth::os_bluetooth_status()
        bluetooth::os_bluetooth_switch(on)
        bluetooth::os_bluetooth_look(seen)
        bluetooth::os_bluetooth_look_end()
        bluetooth::os_bluetooth_pair(address)
        bluetooth::os_bluetooth_pair_next(address, same)
        bluetooth::os_bluetooth_pair_stop()
        bluetooth::os_bluetooth_connect(address)
        bluetooth::os_bluetooth_disconnect(address)
        bluetooth::os_bluetooth_forget(address)
        brightness::os_brightness_status()
        brightness::os_brightness_set(percent)
        os_settings::os_sound_status()
        os_settings::os_sound_set(volume, muted)
        os_settings::os_sound_outputs()
        os_settings::os_sound_output(id)
    }
    app {
        os::os_update(apply)
        os::os_reboot()
        os::os_shutdown()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A page of the engine's may call of the system's what one Tauri draws may (capabilities/browser.json).
    #[test]
    fn the_systems_commands_are_the_ones_the_browsers_page_is_granted() {
        let granted = include_str!("../../capabilities/browser.json");
        let mut theirs: Vec<String> = granted
            .split('"')
            .filter_map(|word| word.strip_prefix("allow-os-"))
            .map(|name| format!("os_{}", name.replace('-', "_")))
            .collect();
        let mut ours = NAMES.to_vec();
        theirs.sort_unstable();
        ours.sort_unstable();
        assert_eq!(ours, theirs);
    }
}
