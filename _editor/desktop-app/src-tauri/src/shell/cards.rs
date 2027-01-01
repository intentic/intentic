/* A SMALL WINDOW OF THE APP'S OWN THAT BELONGS TO A SCREEN, the one it says something about: sway opens every window where
 * somebody is at work. It is moved to its screen as soon as sway has it, which is known by its title (places.rs hears of
 * windows). */

use std::sync::{Mutex, PoisonError};

use crate::os_settings::Display;
use crate::sway as ipc;
use crate::windows::bounds::card_gutter;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Spot {
    Middle,
    /// Under the strip's own signs, where nobody is typing.
    TopRight,
    BottomLeft,
}

/// From the screen's edge, and from its top past the strip (BrowserStrip.vue).
const MARGIN: f64 = 16.0;
const STRIP: f64 = 40.0;

/// The windows sway has none of yet, by title, and the command that puts each where it belongs.
static COMING: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

/// The window called `title`, a card of `size` with its gutter around it, is to stand at `spot` of `screen`. Said before it is
/// built, or while it is up.
pub(super) fn stands(title: &str, size: (f64, f64), screen: &Display, spot: Spot) {
    let command = command(title, size, screen, spot);
    let mut coming = COMING.lock().unwrap_or_else(PoisonError::into_inner);
    coming.retain(|(card, _)| card != title);
    coming.push((title.to_string(), command));
}

/// A card that is up goes to where it is to stand now.
pub(super) fn goes(title: &str, size: (f64, f64), screen: &Display, spot: Spot) {
    sway(&command(title, size, screen, spot));
}

/// Pure but for the gutter.
fn command(title: &str, size: (f64, f64), screen: &Display, spot: Spot) -> String {
    let at = corner(size, screen, spot, card_gutter())
        .map_or_else(|| "center".into(), |(x, y)| format!("{x:.0} {y:.0}"));
    format!(
        "[pid={} title=\"^{title}$\"] move container to output {}, move position {at}",
        std::process::id(),
        screen.name
    )
}

/// The window's top left corner on its screen. None for the middle, and where the screen's size is not known.
fn corner(size: (f64, f64), screen: &Display, spot: Spot, gutter: f64) -> Option<(f64, f64)> {
    let place = screen.place.as_ref()?;
    let (width, height) = (f64::from(place.width), f64::from(place.height));
    // The card itself keeps the margin. Its gutter, where its shadow falls, may lie beyond it.
    match spot {
        Spot::Middle => None,
        Spot::TopRight => Some((
            width - size.0 - MARGIN - gutter,
            STRIP + MARGIN / 2.0 - gutter,
        )),
        Spot::BottomLeft => Some((MARGIN - gutter, height - size.1 - MARGIN - gutter)),
    }
}

/// Sway has a window called `title`, or calls one that from now on.
pub(super) fn window_named(title: &str) {
    let mut coming = COMING.lock().unwrap_or_else(PoisonError::into_inner);
    let Some(at) = coming.iter().position(|(card, _)| card == title) else {
        return;
    };
    let (_, command) = coming.remove(at);
    drop(coming);
    sway(&command);
}

fn sway(command: &str) {
    if let Err(error) = ipc::command(command) {
        eprintln!("intentic: a card stands where it opened: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::os_settings::Place;

    #[test]
    fn a_card_keeps_its_margin_and_its_gutter_lies_beyond() {
        let screen = |place| Display {
            name: "eDP-1".into(),
            make: None,
            model: None,
            enabled: true,
            current: None,
            modes: Vec::new(),
            scale: Some(1.0),
            lowered_from: None,
            half_colours: None,
            unseen: None,
            asked: None,
            safer: None,
            place,
        };
        let known = screen(Some(Place {
            x: -1920,
            y: 40,
            width: 1920,
            height: 1080,
        }));
        let at = |spot| corner((400.0, 168.0), &known, spot, 24.0);
        // On its own screen, wherever that stands beside the others.
        assert_eq!(at(Spot::TopRight), Some((1480.0, 24.0)));
        assert_eq!(at(Spot::BottomLeft), Some((-8.0, 872.0)));
        assert_eq!(at(Spot::Middle), None);
        assert_eq!(
            corner((400.0, 168.0), &screen(None), Spot::TopRight, 0.0),
            None
        );
        let said = command("New screen", (400.0, 168.0), &known, Spot::Middle);
        assert!(said.ends_with(
            "title=\"^New screen$\"] move container to output eDP-1, move position center"
        ));
    }
}
