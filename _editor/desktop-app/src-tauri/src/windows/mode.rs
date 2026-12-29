use super::close::CONFIRM_CLOSE;
use crate::state::{AppState, Look, Mode, Worn};
use tauri::window::Color;
use tauri::{AppHandle, Manager};

/* THE APP'S OWN WINDOWS WEAR THE READER'S LOOK. */

/// What a card of the app's is handed before it paints: what it wears, and the language it speaks.
pub(super) fn card_init_script(app: &AppHandle, worn: Worn) -> String {
    format!(
        "{} {}",
        face_init_script(worn),
        super::prefs::language_script(app)
    )
}

/// What a card reads of the reader's look (index.html, whose script is the web's appearance.ts): the look, and the light that
/// look is in now.
fn face_init_script(worn: Worn) -> String {
    format!(
        "window.__INTENTIC_MODE__ = \"{}\"; window.__INTENTIC_LOOK__ = \"{}\";",
        worn.mode.id(),
        worn.look.id()
    )
}

/// What every page of the editor the app builds reads before it paints (web index.html, the app's local.html and
/// sandbox.html): the reader's look as a page last announced it (state.rs `Look`), adopted there while that page's own
/// origin holds no look the reader chose. Nothing when no page has said, and the page opens in its default Sunset look.
pub(super) fn look_init_script(look: Option<Look>) -> String {
    match look {
        Some(look) => format!("window.__INTENTIC_LOOK__ = \"{}\";", look.id()),
        None => String::new(),
    }
}

/// The colours of a look, each `0xRRGGBB`, for what no sheet of the web's reaches: the frame of a window before its page
/// paints, the engine's own menus and dialogs, and what stands where no page came. They are what the sheets resolve to
/// (web `skins/*.css`, over @intentic/ui semantic-colors.css).
pub(crate) struct Palette {
    /// `--color-canvas`.
    pub canvas: u32,
    /// `--color-line-strong` on it.
    pub edge: u32,
    /// A menu or a dialog, and on it: a row that is pointed at, and a hairline.
    pub plate: u32,
    pub picked: u32,
    pub line: u32,
    pub ink: u32,
    pub muted: u32,
    /// What cannot be pressed now.
    pub faint: u32,
    /// The one button a dialog is about, and its words.
    pub main: u32,
    pub on_main: u32,
}

pub(crate) fn palette(worn: Worn) -> Palette {
    match (worn.look, worn.mode) {
        (Look::Sunset, _) => Palette {
            canvas: 0x090c15,
            edge: 0x252937,
            plate: 0x1e2433,
            picked: 0x2f3649,
            line: 0x363d50,
            ink: 0xefe3cd,
            muted: 0xb7a68d,
            faint: 0x8d816e,
            main: 0xcfc3ae,
            on_main: 0x1d160e,
        },
        (Look::Silver, _) => Palette {
            canvas: 0x18191a,
            edge: 0x2f3031,
            plate: 0x2f3032,
            picked: 0x3d3e40,
            line: 0x444546,
            ink: 0xe0e1e2,
            muted: 0xb3b4b6,
            faint: 0x7f8183,
            main: 0xdbdcde,
            on_main: 0x18191b,
        },
        (_, Mode::Dark) => Palette {
            canvas: 0x0f0d0a,
            edge: 0x342a1a,
            plate: 0x282421,
            picked: 0x37332e,
            line: 0x483c2c,
            ink: 0xefe3cd,
            muted: 0xb7a68d,
            faint: 0x8b7c67,
            main: 0xcfc3ae,
            on_main: 0x1d160e,
        },
        (_, Mode::Light) => Palette {
            canvas: 0xf5ede7,
            edge: 0xc7c1be,
            plate: 0xfaf2ec,
            picked: 0xe9e2db,
            line: 0xded9d6,
            ink: 0x29201a,
            muted: 0x62564e,
            faint: 0x9a8c81,
            main: 0xe48233,
            on_main: 0x29201a,
        },
    }
}

fn opaque(colour: u32) -> Color {
    let [_, red, green, blue] = colour.to_be_bytes();
    Color(red, green, blue, 255)
}

/// The frame between "window mapped" and the page's first paint, in the ground the page will paint.
pub(crate) fn face_background(worn: Worn) -> Color {
    opaque(palette(worn).canvas)
}

/// The line round a window of the app's that has neither a shadow nor room for one, as the cards draw it themselves
/// (styles.css `data-card-edge`).
pub(super) fn face_edge(worn: Worn) -> Color {
    opaque(palette(worn).edge)
}

/// A page announced its scheme and, from a page that knows it, the look it is in: remembered for the next page built,
/// which adopts it (`look_init_script`), and put on what of the app's own is up: the close question and the system
/// settings, which stand over that very window.
pub(super) fn announced(app: &AppHandle, mode: Mode, look: Option<Look>) {
    let state = app.state::<AppState>();
    let before = state.worn();
    if let Some(look) = look {
        state.remember_ui_look(look);
    }
    state.remember_ui_mode(mode);
    let worn = state.worn();
    if worn == before {
        return;
    }
    crate::seams::browser().look_changed(app);
    #[cfg(target_os = "linux")]
    super::toolkit::wear(app);
    for label in [CONFIRM_CLOSE, crate::labels::SYSTEM_SETTINGS] {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.set_background_color(Some(super::close::card_background(worn)));
            let _ = window.eval(wear_script(worn));
        }
    }
}

/// What a card that is up does with a look that came after it painted: its own script paints again (appearance.ts).
pub(super) fn wear_script(worn: Worn) -> String {
    format!("{} window.__INTENTIC_WEAR__?.();", face_init_script(worn))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SUNSET: Worn = Worn {
        look: Look::Sunset,
        mode: Mode::Dark,
    };
    const PAPER: Worn = Worn {
        look: Look::System,
        mode: Mode::Light,
    };

    /* WHAT THE CARDS READ BEFORE THEY PAINT, and what changes them afterwards. */
    #[test]
    fn a_card_is_handed_the_look_and_its_light() {
        assert_eq!(
            face_init_script(SUNSET),
            "window.__INTENTIC_MODE__ = \"dark\"; window.__INTENTIC_LOOK__ = \"sunset\";"
        );
        assert_eq!(
            wear_script(PAPER),
            "window.__INTENTIC_MODE__ = \"light\"; window.__INTENTIC_LOOK__ = \"system\"; window.__INTENTIC_WEAR__?.();"
        );
    }

    /* THE LOOK EVERY EDITOR PAGE IS HANDED: the name its pre-paint script and the Theme row both use. */
    #[test]
    fn a_known_look_is_handed_to_every_page_and_none_leaves_it_to_the_page() {
        assert_eq!(
            look_init_script(Some(Look::Sanctum)),
            "window.__INTENTIC_LOOK__ = \"sanctum\";"
        );
        assert_eq!(
            look_init_script(Some(Look::System)),
            "window.__INTENTIC_LOOK__ = \"system\";"
        );
        assert_eq!(look_init_script(None), "");
    }

    #[test]
    fn the_frame_behind_a_face_is_the_canvas_of_its_look() {
        assert_eq!(face_background(SUNSET), Color(9, 12, 21, 255));
        assert_eq!(face_background(PAPER), Color(245, 237, 231, 255));
        // System in the dark is Sanctum, as Dark is.
        let dark = |look| {
            face_background(Worn {
                look,
                mode: Mode::Dark,
            })
        };
        assert_eq!(dark(Look::System), dark(Look::Dark));
        assert_eq!(dark(Look::Sanctum), dark(Look::Dark));
        assert_ne!(dark(Look::Silver), dark(Look::Dark));
    }
}
