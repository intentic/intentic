//! WHAT A PROGRAM'S WINDOW LOOKS LIKE NOW, which its tab shows under it while something of the strip's hangs there: the
//! window has a hole for that (programs.rs), in which the page is seen, and so at the corners and in the shade of what hangs,
//! and under a question's (the web's local/browser/usePageStage.ts). It is as large as the window, to the pixel: what is in
//! the hole is seen to jump otherwise.
//!
//! What stands over it is a window of its own, a dialog, and may lie past its tab: over the one beside it, or over the strip.
//! So all of those are one picture, as large as the strip's window and seen through everywhere else, which the page has over
//! all it draws there (its dialogsOver.ts).
//!
//! Each is by the window's own picture and not by the screen's, which has whatever else stands over it as well, and nothing of
//! what is out of sight. Only the frame around a sandbox's is sway's, and is nowhere but on the screen: where that has none to
//! show, it is drawn here.

mod title;

use std::io::Read as _;
use std::process::{Command, Stdio};
use std::time::Duration;

use serde_json::Value;

use super::capture::frame::{png_of, Frame};
use super::places;
use super::programs::{Programs, Rect, Strip};
use crate::seams::InFront;
use crate::sway as ipc;

type Size = (i64, i64);

/// A sandbox's window is in a line of the first, under a title on the second where the owner does not trust it: the image's
/// sandbox-windows.conf, for one without the keyboard.
const AMBER: [u8; 4] = [0xad, 0x76, 0x26, 0xff];
const TITLE: [u8; 4] = [0x50, 0x37, 0x13, 0xff];

/// Of `window`, by sway's number for it: a JPEG of one without a frame, or a PNG. Blocks.
pub fn of(window: i64) -> Option<Vec<u8>> {
    let tree = ipc::tree().ok()?;
    let windows = intentic_sway_ipc::windows(&tree);
    let window = windows.into_iter().find(|each| each["id"] == window)?;
    let all = Rect::of(window)?;
    if room_in(window, all) == whole(all) {
        return grim(&["-t", "jpeg", "-q", "85", "-T", own(window)?]);
    }
    drawn(window, false)?.png()
}

/// Of the dialogs the page of strip `label` is to draw once that has this in `front`, a PNG; none where there are none. Blocks.
pub fn over(label: &str, front: InFront) -> Option<Vec<u8>> {
    let (mut programs, strips) = places::now()?;
    let strip = strips.iter().find(|strip| strip.label == label)?;
    programs.stand(label, front);
    let tree = ipc::tree().ok()?;
    let all = intentic_sway_ipc::windows(&tree);
    let placed = placed(&mut programs, &all, strip, &strips);
    let ids = placed
        .iter()
        .filter_map(|(window, _)| window["id"].as_i64());
    places::draws(label, ids.collect());
    if placed.is_empty() {
        return None;
    }
    let drawn = std::thread::scope(|scope| {
        let each = placed.iter().map(|(window, place)| {
            let drawn = scope.spawn(move || drawn(window, true));
            (*place, drawn)
        });
        // Each is on its way before the first is waited for.
        let each: Vec<_> = each.collect();
        // One that has just closed has none.
        let each = each
            .into_iter()
            .filter_map(|(place, drawn)| Some((place, drawn.join().ok()??)));
        each.collect::<Vec<_>>()
    });
    let mut all = Sheet::clear((strip.rect.width, strip.rect.height))?;
    for (place, drawn) in &drawn {
        all.lay(drawn, *place, *place);
    }
    all.png()
}

/// A window, and its place in a picture.
type Placed<'a> = (&'a Value, Rect);

/// The dialogs the page of `strip` is to draw, the lowest first, each with its place on that: where sway has it among `windows`
/// by now, or where it comes up again if it is out of sight. Pure.
fn placed<'a>(
    programs: &mut Programs,
    windows: &[&'a Value],
    strip: &Strip,
    strips: &[Strip],
) -> Vec<Placed<'a>> {
    programs.dragged(windows);
    let drawn = programs.drawn_on(strip, strips);
    let place = |each: &&'a Value| {
        let will_be = drawn.get(&each["id"].as_i64()?)?;
        let is = Rect::of(each)?;
        let at = if each["visible"] == true {
            &is
        } else {
            will_be
        };
        let (x, y) = (at.x - strip.rect.x, at.y - strip.rect.y);
        Some((*each, Rect { x, y, ..is }))
    };
    windows.iter().filter_map(place).collect()
}

/// `window` in its frame, where it has one. One in a tab is square, and soonest had without how much of it is seen through;
/// what stands over another may have `round` corners.
fn drawn(window: &Value, round: bool) -> Option<Sheet> {
    let all = Rect::of(window)?;
    let room = room_in(window, all);
    let own = own(window)?;
    let around = (room != whole(all) && window["visible"] == true)
        .then(|| format!("{},{} {}x{}", all.x, all.y, all.width, all.height));
    let (own, around) = std::thread::scope(|scope| {
        let around =
            around.map(|place| scope.spawn(move || grim(&["-t", "ppm", "-s", "1", "-g", &place])));
        let own = if round {
            grim(&["-t", "png", "-l", "0", "-T", own]).and_then(|png| Sheet::of_png(&png))
        } else {
            grim(&["-t", "ppm", "-T", own]).and_then(Sheet::of_ppm)
        };
        (own, around.and_then(|around| around.join().ok().flatten()))
    });
    framed(
        &own?,
        around.and_then(Sheet::of_ppm),
        || title::of(&title::words(window), all.width),
        room,
        (all.width, all.height),
    )
}

/// What grim knows `window` by.
fn own(window: &Value) -> Option<&str> {
    window["foreign_toplevel_identifier"].as_str()
}

/// How long a picture may take. A window that has drawn nothing yet has none, and sway leaves whoever asks waiting for it.
const TAKES: Duration = Duration::from_secs(2);

fn grim(asked: &[&str]) -> Option<Vec<u8>> {
    let mut taking = Command::new("grim")
        .args(asked)
        .arg("-")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut said = taking.stdout.take()?;
    let picture = std::thread::spawn(move || {
        let mut picture = Vec::new();
        said.read_to_end(&mut picture).map(|_| picture)
    });
    let ended = intentic_bounded::wait_within(&mut taking, TAKES);
    if !matches!(ended, Ok(Some(_))) {
        let _ = taking.kill();
        let _ = taking.wait();
    }
    let picture = picture.join().ok()?.ok()?;
    matches!(ended, Ok(Some(status)) if status.success()).then_some(picture)
}

/// All of `place`, from its own corner.
fn whole(place: Rect) -> Rect {
    Rect {
        x: 0,
        y: 0,
        ..place
    }
}

/// The room a frame leaves `window` in `all` of it, which is that whole where it has no frame. Pure.
fn room_in(window: &Value, all: Rect) -> Rect {
    let side = |side: &str| window["window_rect"][side].as_i64();
    let room = || {
        let (x, height) = (side("x")?, side("height")?);
        Some(Rect {
            x,
            // As thick at its foot as at its sides. What sway says of its top is of when it was seen last, if it ever was.
            y: all.height - height - x,
            width: side("width")?,
            height,
        })
    };
    room().unwrap_or_else(|| whole(all))
}

/// `own` in its `room` in a frame of this `size`: from its corner, or in the middle of the room where it does not fill it, as
/// sway has it (sway-tabs.patch). What it leaves free is seen through. Where there is no picture of the frame `around` it, that
/// is as sway draws it, with this `title`. Pure.
fn framed(
    own: &Sheet,
    around: Option<Sheet>,
    title: impl FnOnce() -> Option<Sheet>,
    room: Rect,
    size: Size,
) -> Option<Sheet> {
    let around = around.filter(|around| (around.width, around.height) == size);
    let mut all = match around {
        Some(around) => around,
        None => frame(size, room, title)?,
    };
    all.fill(room, [0; 4]);
    let at = room.middle((own.width, own.height));
    all.lay(own, at, room);
    Some(all)
}

/// The frame of this `size` around that `room`. Pure.
fn frame(
    (width, height): Size,
    room: Rect,
    title: impl FnOnce() -> Option<Sheet>,
) -> Option<Sheet> {
    let mut frame = Sheet::clear((width, height))?;
    let all = Rect {
        x: 0,
        y: 0,
        width,
        height,
    };
    frame.fill(all, AMBER);
    // Its line is as thick at the sides as over a title it has not.
    if room.y > room.x {
        let within = Rect {
            x: 1,
            y: 1,
            width: width - 2,
            height: room.y - 2,
        };
        frame.fill(within, TITLE);
        if let Some(title) = title() {
            let at = Rect {
                x: title::ASIDE,
                y: (room.y - title.height) / 2,
                ..within
            };
            frame.lay(&title, at, within);
        }
    }
    Some(frame)
}

/// Pixels of four bytes each, row after row: the fourth is how little is seen through.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Sheet {
    width: i64,
    height: i64,
    rgba: Vec<u8>,
}

impl Sheet {
    /// All of it seen through.
    fn clear((width, height): Size) -> Option<Self> {
        // No screen is that large, and what a window says of itself is its own word.
        const LONGEST: i64 = 16_384;
        let is_one = (1..=LONGEST).contains(&width) && (1..=LONGEST).contains(&height);
        is_one.then(|| Sheet {
            width,
            height,
            rgba: vec![0; (width * height * 4) as usize],
        })
    }

    fn of_ppm(ppm: Vec<u8>) -> Option<Self> {
        let frame = Frame::of_ppm(ppm)?;
        Some(Sheet {
            width: frame.width.into(),
            height: frame.height.into(),
            rgba: frame.rgba(),
        })
    }

    fn of_png(png: &[u8]) -> Option<Self> {
        let ((width, height), rgba) = Frame::rgba_of_png(png)?;
        Some(Sheet {
            width: width.into(),
            height: height.into(),
            rgba,
        })
    }

    fn png(&self) -> Option<Vec<u8>> {
        let size = (self.width.try_into().ok()?, self.height.try_into().ok()?);
        png_of(size, png::ColorType::Rgba, &self.rgba).ok()
    }

    /// The part of row `y` between these two, as far as it goes.
    fn row(&mut self, y: i64, from: i64, to: i64) -> &mut [u8] {
        let at = |x: i64| ((y * self.width + x) * 4) as usize;
        let (from, to) = (at(from), at(to));
        &mut self.rgba[from..to]
    }

    /// What there is of `part` in it: its left, top, right and bottom.
    fn within(&self, part: Rect) -> (i64, i64, i64, i64) {
        let (left, top) = (part.x.clamp(0, self.width), part.y.clamp(0, self.height));
        let right = (part.x + part.width).clamp(left, self.width);
        let bottom = (part.y + part.height).clamp(top, self.height);
        (left, top, right, bottom)
    }

    fn fill(&mut self, part: Rect, colour: [u8; 4]) {
        let (left, top, right, bottom) = self.within(part);
        for y in top..bottom {
            self.row(y, left, right).as_chunks_mut::<4>().0.fill(colour);
        }
    }

    /// `other` over it, from the corner of `at` on, and nowhere but in `room`.
    fn lay(&mut self, other: &Sheet, at: Rect, room: Rect) {
        let size = Rect {
            width: other.width,
            height: other.height,
            ..at
        };
        let (left, top, right, bottom) = self.within(size);
        let (from, above, to, below) = self.within(room);
        let (left, top) = (left.max(from), top.max(above));
        let (right, bottom) = (right.min(to).max(left), bottom.min(below));
        for y in top..bottom {
            let first = (((y - at.y) * other.width + left - at.x) * 4) as usize;
            let line = self.row(y, left, right);
            let its = &other.rgba[first..first + line.len()];
            for (under, over) in line
                .as_chunks_mut::<4>()
                .0
                .iter_mut()
                .zip(its.as_chunks::<4>().0)
            {
                *under = laid(*over, *under);
            }
        }
    }
}

/// The pixel `over` on the pixel `under`. Pure.
fn laid(over: [u8; 4], under: [u8; 4]) -> [u8; 4] {
    match (over[3], under[3]) {
        (255, _) | (_, 0) => over,
        (0, _) => under,
        (above, below) => {
            let above = u32::from(above) * 255;
            let below = u32::from(below) * (255 - above / 255);
            let all = above + below;
            let mixed = |nth: usize| {
                let sum = u32::from(over[nth]) * above + u32::from(under[nth]) * below;
                ((sum + all / 2) / all) as u8
            };
            [mixed(0), mixed(1), mixed(2), ((all + 127) / 255) as u8]
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::seams::{Area, Standing};
    use serde_json::json;

    /// `width` by `height` of one colour.
    fn plain(width: i64, height: i64, colour: u8) -> Sheet {
        let mut sheet = Sheet::clear((width, height)).unwrap();
        sheet.rgba.fill(colour);
        let pixels = sheet.rgba.as_chunks_mut::<4>().0;
        pixels.iter_mut().for_each(|pixel| pixel[3] = 255);
        sheet
    }

    /// Each pixel by its red, and those seen through by a dot.
    fn drawn(sheet: &Sheet) -> Vec<String> {
        let pixels = sheet.rgba.as_chunks::<4>().0;
        let shown = pixels.iter().map(|pixel| match pixel {
            [_, _, _, 0] => '.',
            [red, ..] => char::from(*red),
        });
        let all: Vec<char> = shown.collect();
        let rows = all.chunks(sheet.width as usize);
        rows.map(|row| row.iter().collect()).collect()
    }

    fn rect(x: i64, y: i64, width: i64, height: i64) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    const ROOM: Rect = Rect {
        x: 1,
        y: 2,
        width: 5,
        height: 3,
    };

    #[test]
    fn a_window_in_a_frame_has_its_room_under_the_title() {
        // As sway 1.12 says it of one told 700 by 500 at 100, 200.
        let mut window = json!({
            "rect": { "x": 100, "y": 227, "width": 700, "height": 473 },
            "deco_rect": { "x": 100, "y": 200, "width": 700, "height": 27 },
            "window_rect": { "x": 3, "y": 0, "width": 694, "height": 470 },
        });
        let all = Rect::of(&window).unwrap();
        assert_eq!(all, rect(100, 200, 700, 500));
        assert_eq!(room_in(&window, all), rect(3, 27, 694, 470));
        // In a line, and not in sight since it opened.
        let line = json!({
            "rect": { "x": 0, "y": 0, "width": 502, "height": 202 },
            "deco_rect": { "x": 0, "y": 0, "width": 0, "height": 0 },
            "window_rect": { "x": 1, "y": 0, "width": 500, "height": 200 },
        });
        let all = Rect::of(&line).unwrap();
        assert_eq!(room_in(&line, all), rect(1, 1, 500, 200));
        // And of one without.
        window["deco_rect"] = json!({ "x": 0, "y": 0, "width": 0, "height": 0 });
        window["window_rect"] = json!({ "x": 0, "y": 0, "width": 700, "height": 473 });
        let all = Rect::of(&window).unwrap();
        assert_eq!(room_in(&window, all), whole(all));
    }

    #[test]
    fn its_picture_is_in_the_frame_and_never_over_it() {
        let of = |own: &Sheet| {
            let around = Some(plain(7, 6, b'#'));
            drawn(&framed(own, around, || None, ROOM, (7, 6)).unwrap())
        };
        let whole = [
            "#######", "#######", "#aaaaa#", "#aaaaa#", "#aaaaa#", "#######",
        ];
        assert_eq!(of(&plain(5, 3, b'a')), whole);
        // A larger one is cut at its foot and its right.
        assert_eq!(of(&plain(9, 9, b'a')), whole);
        // A smaller one is in the middle, and there is nothing of the screen around it.
        assert_eq!(
            of(&plain(2, 1, b'a')),
            ["#######", "#######", "#.....#", "#.aa..#", "#.....#", "#######"]
        );
    }

    #[test]
    fn a_frame_that_is_not_seen_is_drawn_in_its_colours() {
        let own = plain(5, 3, b'a');
        let line = char::from(AMBER[0]);
        let of = |room: Rect, around: Option<Sheet>| {
            let words = || Some(plain(9, 1, b'w'));
            let framed = drawn(&framed(&own, around, words, room, (7, 6)).unwrap());
            framed
                .join(" ")
                .replace(line, "#")
                .replace(char::from(TITLE[0]), "=")
        };
        let titled = rect(1, 3, 5, 2);
        for around in [None, Some(plain(6, 6, b'o'))] {
            assert_eq!(
                of(titled, around),
                "####### #====w# ####### #aaaaa# #aaaaa# #######"
            );
        }
        // Of a trusted one it is a line alone.
        assert_eq!(
            of(rect(1, 1, 5, 4), None),
            "####### #aaaaa# #aaaaa# #aaaaa# #.....# #######"
        );
        let none = framed(&own, None, || None, ROOM, (0, 6));
        assert_eq!(none, None, "of no size");
        let hex = |[red, green, blue, _]: [u8; 4]| format!("#{red:02x}{green:02x}{blue:02x}");
        let mut lines = include_str!(
            "../../../../../_hosts/os/image/desktop/usr/lib/os/desktop/sandbox-windows.conf"
        )
        .lines();
        let unfocused = lines.find(|line| line.starts_with("client.unfocused"));
        let said: Vec<&str> = unfocused.unwrap().split_whitespace().collect();
        assert_eq!(said[1..3], [hex(AMBER), hex(TITLE)]);
    }

    /// As sway 1.12 says it of a window of an owner's own sandbox.
    fn window(id: i64, kind: &str, at: Rect, visible: bool) -> Value {
        json!({
            "id": id, "pid": id, "type": kind, "name": format!("Window {id}"), "marks": [], "visible": visible,
            "sandbox_engine": "dev.intentic.trusted-sandbox", "sandbox_app_id": "home",
            "rect": { "x": at.x, "y": at.y, "width": at.width, "height": at.height },
        })
    }

    fn area(x: f64, y: f64, width: f64, height: f64) -> Area {
        Area {
            x,
            y,
            width,
            height,
        }
    }

    fn standing(window: i64, x: f64, width: f64) -> Standing {
        let at = area(x, 80.0, width, 1000.0);
        Standing { window, at }
    }

    /// Which dialogs are in the picture of the second monitor's page, or the first's, and where, from the lowest up: of what sway
    /// has as `windows`, where 5 and 8 stand side by side on the second, 6 and 7 are over 5 and 9 is over 8.
    fn on(
        nth: usize,
        windows: &[Value],
        pictured: &[Standing],
        hanging: &[Area],
    ) -> Vec<(i64, Rect)> {
        let strips = [1, 2].map(|nth| Strip {
            label: format!("browser-{nth}"),
            workspace: format!("{nth}:Intentic Browser"),
            window: nth,
            rect: rect(1920 * (nth - 1), 0, 1920, 1080),
        });
        let mut programs = Programs::default();
        for (id, over) in [
            (5, None),
            (8, None),
            (6, Some(5)),
            (7, Some(5)),
            (9, Some(8)),
        ] {
            let mut known = windows
                .iter()
                .find(|each| each["id"] == id)
                .unwrap()
                .clone();
            if let Some(of) = over {
                known["marks"] = json!([format!("intentic-over-{id}-{of}")]);
            }
            programs.opened(&known, false).unwrap();
        }
        let front = |windows: &[Standing], pictured: &[Standing], hanging: &[Area]| InFront {
            tabs: vec![1, 2],
            windows: windows.to_vec(),
            pictured: pictured.to_vec(),
            hanging: hanging.to_vec(),
        };
        // They were there before, and moved since.
        let both = [standing(5, 0.0, 956.0), standing(8, 964.0, 956.0)];
        programs.stand("browser-2", front(&both, &[], &[]));
        programs.arrange(&strips, |_| true);
        programs.stand("browser-2", front(&[], pictured, hanging));
        let windows: Vec<&Value> = windows.iter().collect();
        let placed = placed(&mut programs, &windows, &strips[nth - 1], &strips).into_iter();
        let placed = placed.map(|(window, at)| (window["id"].as_i64().unwrap(), at));
        placed.collect()
    }

    fn all(seven: Rect, visible: bool) -> [Value; 5] {
        [
            window(5, "con", rect(1920, 80, 956, 1000), visible),
            window(8, "con", rect(2884, 80, 956, 1000), visible),
            window(7, "floating_con", seven, visible),
            // Wider than its pane, under that.
            window(6, "floating_con", rect(1920, 440, 1200, 280), visible),
            window(9, "floating_con", rect(3162, 500, 400, 160), visible),
        ]
    }

    #[test]
    fn dialogs_are_in_the_picture_where_they_are_on_the_strip() {
        let both = [standing(5, 0.0, 956.0), standing(8, 964.0, 956.0)];
        // One was dragged over the strip.
        let dragged = rect(2000, 40, 302, 162);
        let there = [
            (7, rect(80, 40, 302, 162)),
            (6, rect(0, 440, 1200, 280)),
            (9, rect(1242, 500, 400, 160)),
        ];
        let question = [area(0.0, 0.0, 1920.0, 1080.0)];
        assert_eq!(on(2, &all(dragged, true), &both, &question), there);
        // Of the windows in front alone.
        assert_eq!(on(2, &all(dragged, true), &both[1..], &question).len(), 1);
        // Out of sight, each where it comes up again, whatever sway has made of its place there.
        assert_eq!(on(2, &all(dragged, false), &both, &question), there);
    }

    #[test]
    fn a_dialog_that_reaches_onto_another_monitor_is_drawn_only_where_it_is_in_the_way() {
        let both = [standing(5, 0.0, 956.0), standing(8, 964.0, 956.0)];
        let on = |nth: usize, seven: Rect, hanging: Area| {
            let drawn = on(nth, &all(seven, true), &both, &[hanging]).into_iter();
            let mut its = drawn.filter(|(id, _)| *id == 7).map(|(_, at)| at);
            its.next()
        };
        let panel = area(0.0, 40.0, 300.0, 400.0);
        // Over there altogether, it is there itself: on neither page.
        let there = rect(1000, 300, 302, 162);
        assert_eq!([1, 2].map(|nth| on(nth, there, panel)), [None, None]);
        // Half of it here, beside the panel and under it: it has a hole on this monitor alone.
        let across = rect(1820, 600, 302, 162);
        assert_eq!([1, 2].map(|nth| on(nth, across, panel)), [None, None]);
        let across = rect(1820, 300, 302, 162);
        assert_eq!(
            [1, 2].map(|nth| on(nth, across, panel)),
            [None, Some(rect(-100, 300, 302, 162))]
        );
    }

    #[test]
    fn what_lies_over_another_ends_at_its_edges_and_is_seen_through_at_its_corners() {
        let mut dialog = plain(3, 2, b'd');
        dialog.rgba[..4].fill(0);
        let mut all = plain(4, 3, b'a');
        let everywhere = rect(0, 0, 4, 3);
        all.lay(&dialog, rect(1, 0, 3, 2), everywhere);
        assert_eq!(drawn(&all), ["aadd", "addd", "aaaa"]);
        // Past every edge there is.
        for (x, y, seen) in [
            (-1, -1, ["ddaa", "aaaa", "aaaa"]),
            (2, 2, ["aaaa", "aaaa", "aaad"]),
            (4, 3, ["aaaa"; 3]),
            (-3, 0, ["aaaa"; 3]),
        ] {
            let mut all = plain(4, 3, b'a');
            all.lay(&dialog, rect(x, y, 3, 2), everywhere);
            assert_eq!(drawn(&all), seen, "at {x}, {y}");
        }
    }

    #[test]
    fn a_pixel_half_seen_through_is_mixed_with_what_is_under_it() {
        assert_eq!(laid([0, 200, 0, 51], [100, 0, 0, 255]), [80, 40, 0, 255]);
        assert_eq!(laid([9, 9, 9, 0], [1, 2, 3, 40]), [1, 2, 3, 40]);
        assert_eq!(laid([9, 9, 9, 7], [1, 2, 3, 0]), [9, 9, 9, 7]);
        // On one that is itself half there, both count for as much as is seen of them.
        assert_eq!(laid([255, 0, 0, 128], [0, 0, 255, 128])[3], 192);
    }
}
