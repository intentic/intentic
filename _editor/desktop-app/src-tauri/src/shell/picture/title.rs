//! THE WORDS OVER A WINDOW IN A FRAME, drawn as sway 1.12 draws them (its common/pango.c and sway/sway_text_node.c), for one
//! that is out of sight: sway has not even drawn them where it was never seen.

use gtk::pango::prelude::FontMapExt;
use gtk::{cairo, glib, pango};
use serde_json::Value;

use super::{Sheet, TITLE};

/// The image's sway.conf.
const FONT: &str = "Noto Sans 10";
/// How far from the side they begin.
pub const ASIDE: i64 = 5;

/// What the title of `window` says, as the image's sandbox-windows.conf has it. Pure.
pub fn words(window: &Value) -> String {
    let said = |name: &str| glib::markup_escape_text(window[name].as_str().unwrap_or_default());
    format!("<b>{}</b> · {}", said("sandbox_app_id"), said("name"))
}

/// `words` in a title this `wide`: a line of them, cut off where that ends.
pub fn of(words: &str, wide: i64) -> Option<Sheet> {
    let font = pango::FontDescription::from_string(FONT);
    let context = pangocairo::FontMap::default().create_context();
    context.set_round_glyph_positions(false);
    let metrics = context.metrics(Some(&font), None);
    let up = metrics.ascent() / pango::SCALE;
    let high = up + metrics.descent() / pango::SCALE;

    let unseen = cairo::RecordingSurface::create(cairo::Content::ColorAlpha, None).ok()?;
    let line = line(&cairo::Context::new(&unseen).ok()?, words, &font);
    let (width, _) = line.pixel_size();
    let down = up - line.baseline() / pango::SCALE;
    let width = width.min(i32::try_from(wide - 2 * ASIDE).ok()?);

    let mut surface = cairo::ImageSurface::create(cairo::Format::Rgb24, width, high).ok()?;
    write(&surface, words, &font, down).ok()?;
    let mut sheet = Sheet::clear((width.into(), high.into()))?;
    let row = surface.stride() as usize;
    let drawn = surface.data().ok()?;
    let rows = drawn.chunks(row).zip(0..);
    for (pixels, y) in rows {
        let line = sheet.row(y, 0, width.into()).as_chunks_mut::<4>().0;
        for (to, from) in line.iter_mut().zip(pixels.as_chunks::<4>().0) {
            let [_, red, green, blue] = u32::from_ne_bytes(*from).to_be_bytes();
            *to = [red, green, blue, 255];
        }
    }
    Some(sheet)
}

fn write(
    surface: &cairo::ImageSurface,
    words: &str,
    font: &pango::FontDescription,
    down: i32,
) -> Result<(), cairo::Error> {
    let mut options = cairo::FontOptions::new()?;
    options.set_hint_style(cairo::HintStyle::Full);
    options.set_antialias(cairo::Antialias::Gray);
    let on = cairo::Context::new(surface)?;
    on.set_antialias(cairo::Antialias::Best);
    on.set_font_options(&options);
    let [red, green, blue, _] = TITLE.map(|part| f64::from(part) / 255.0);
    on.set_source_rgb(red, green, blue);
    on.paint()?;
    on.set_source_rgb(1.0, 1.0, 1.0);
    on.move_to(0.0, down.into());
    let line = line(&on, words, font);
    pangocairo::functions::context_set_font_options(&line.context(), Some(&options));
    pangocairo::functions::update_layout(&on, &line);
    pangocairo::functions::show_layout(&on, &line);
    on.status()
}

/// `words` on one line. What is no markup is said as it stands.
fn line(on: &cairo::Context, words: &str, font: &pango::FontDescription) -> pango::Layout {
    let line = pangocairo::functions::create_layout(on);
    line.context().set_round_glyph_positions(false);
    match pango::parse_markup(words, '\0') {
        Ok((looks, words, _)) => {
            line.set_text(&words);
            line.set_attributes(Some(&looks));
        }
        Err(_) => line.set_text(words),
    }
    line.set_font_description(Some(font));
    line.set_single_paragraph_mode(true);
    line
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn it_says_what_the_images_own_settings_have_it_say() {
        let window = json!({ "sandbox_app_id": "lab", "name": "Save <changes> & quit?" });
        assert_eq!(
            words(&window),
            "<b>lab</b> · Save &lt;changes&gt; &amp; quit?"
        );
        const FRAMES: &str = include_str!(
            "../../../../../../_hosts/os/image/desktop/usr/lib/os/desktop/sandbox-windows.conf"
        );
        const SWAY: &str =
            include_str!("../../../../../../_hosts/os/image/desktop/usr/lib/os/desktop/sway.conf");
        assert!(FRAMES.contains("title_format \"<b>%sandbox_app_id</b> · %title\", border normal"));
        assert!(SWAY
            .lines()
            .any(|line| line == format!("font pango:{FONT}")));
        assert!(SWAY.lines().any(|line| line == "show_marks no"));
    }

    #[test]
    fn a_title_is_one_line_in_white_on_its_own_colour_and_no_wider_than_its_window() {
        let long = of("<b>lab</b> · A question that goes on and on", 120).unwrap();
        assert_eq!(long.width, 110);
        let short = of("<b>lab</b>", 120).unwrap();
        assert!(short.width < long.width && short.height == long.height);
        let pixels = long.rgba.as_chunks::<4>().0;
        assert!(pixels.contains(&TITLE));
        assert!(pixels
            .iter()
            .all(|pixel| pixel[0] >= TITLE[0] && pixel[3] == 255));
        assert!(
            pixels.iter().any(|pixel| pixel[2] > 200),
            "nothing is written there"
        );
        assert_eq!(of("<b>lab</b>", 10), None, "no room for any");
    }
}
