/* WHICH SCREEN IS WHICH. System settings draws the screens as numbered boxes (systemSettings/ScreenMap.vue), and this shows
 * each number on its own screen for a moment. */

use std::time::Duration;

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

use super::cards::{self, Spot};
use crate::os_settings::{self, Display};
use crate::windows::bounds::card_gutter;
use crate::windows::close::as_card;

const SHOWS: Duration = Duration::from_secs(4);
const SIZE: (f64, f64) = (168.0, 168.0);
/// Places.rs `rules` has windows called so not take the keyboard.
const TITLE: &str = "Screen number";
/// More than one computer drives.
const MOST: usize = 9;

fn label(number: usize) -> String {
    format!("screen-number-{number}")
}

/// The screens in use, each with the number it has in the list: one that is off keeps its own.
fn numbered(displays: &[Display]) -> Vec<(usize, &Display)> {
    (1..)
        .zip(displays)
        .filter(|(number, display)| display.enabled && *number <= MOST)
        .collect()
}

/// Shows each screen in use its number (capabilities/system-settings.json grants it to System settings alone).
#[tauri::command]
pub async fn os_display_identify(app: AppHandle) -> Result<(), String> {
    if !crate::os::kiosk() {
        return Ok(());
    }
    let displays = tauri::async_runtime::spawn_blocking(os_settings::displays_now)
        .await
        .map_err(|error| error.to_string())??;
    for (number, display) in numbered(&displays) {
        let title = format!("{TITLE} {number}");
        // Pressed again while they are up: these go at their time.
        if app.get_webview_window(&label(number)).is_some() {
            continue;
        }
        cards::stands(&title, SIZE, display, Spot::BottomLeft);
        let handle = app.clone();
        app.run_on_main_thread(move || {
            if let Err(error) = build(&handle, number, &title) {
                eprintln!("intentic: a screen's number could not be shown: {error}");
            }
        })
        .map_err(|error| error.to_string())?;
    }
    std::thread::spawn(move || {
        std::thread::sleep(SHOWS);
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            for number in 1..=MOST {
                if let Some(window) = handle.get_webview_window(&label(number)) {
                    let _ = window.destroy();
                }
            }
        });
    });
    Ok(())
}

fn build(app: &AppHandle, number: usize, title: &str) -> tauri::Result<()> {
    let room = 2.0 * card_gutter();
    let builder =
        WebviewWindowBuilder::new(app, label(number), WebviewUrl::App("index.html".into()))
            .title(title)
            .inner_size(SIZE.0 + room, SIZE.1 + room)
            .focused(false)
            .initialization_script(format!("window.__INTENTIC_SCREEN_NUMBER__ = {number};"));
    as_card(builder, app).build()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_screen_has_the_number_it_has_in_the_list() {
        let screen = |name: &str, enabled| Display {
            name: name.into(),
            make: None,
            model: None,
            enabled,
            current: None,
            modes: Vec::new(),
            scale: None,
            lowered_from: None,
            half_colours: None,
            unseen: None,
            asked: None,
            safer: None,
            place: None,
        };
        let all = [
            screen("eDP-1", true),
            screen("DP-1", false),
            screen("DP-2", true),
        ];
        let numbers: Vec<_> = numbered(&all)
            .into_iter()
            .map(|(number, one)| (number, one.name.as_str()))
            .collect();
        assert_eq!(numbers, [(1, "eDP-1"), (3, "DP-2")]);
    }
}
