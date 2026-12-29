//! WHAT A PROGRAM'S WINDOW LOOKS LIKE NOW, which its tab shows in its place while something of the strip's hangs there: the
//! window itself would lie over that (the web's local/browser/usePageStage.ts). It is as large as the window, or as the tab
//! with the window where it is in that, to the pixel: the window is seen to jump otherwise.
//!
//! It is of the window and the dialogs over it, each by its own picture, and not of the screen's, which has whatever else
//! stands over them as well. Only the frame around an ordinary sandbox's is sway's, and is nowhere but on the screen.

use std::process::{Command, Stdio};

use serde_json::Value;

use super::capture::frame::{png_of, Frame};
use super::programs::{over, Rect};
use crate::sway as ipc;

type Size = (i64, i64);

/// Of `window`, by sway's number for it, in a tab with this `room`: a JPEG of one alone without a frame, or a PNG. Blocks.
pub fn of(window: i64, room: Option<Size>) -> Option<Vec<u8>> {
    let tree = ipc::tree().ok()?;
    let windows = intentic_sway_ipc::windows(&tree);
    let (size, places) = places(&windows, window, room)?;
    if let [(alone, _)] = places[..] {
        let all = Rect::of(alone)?;
        if room_in(alone, all) == whole(all) {
            return grim(&["-t", "jpeg", "-q", "85", "-T", own(alone)?]);
        }
    }
    let drawn = std::thread::scope(|scope| {
        let each = places.iter().map(|(window, place)| {
            let drawn = scope.spawn(move || drawn(window));
            (*window, *place, drawn)
        });
        // Each is on its way before the first is waited for.
        let each: Vec<_> = each.collect();
        let each = each
            .into_iter()
            .map(|(each, place, drawn)| (each["id"] == window, place, drawn.join().ok().flatten()));
        each.collect::<Vec<_>>()
    });
    let mut all = Sheet::clear(size)?;
    for (is_it, place, drawn) in drawn {
        match drawn {
            Some(drawn) => all.lay(&drawn, place, place),
            // Of a dialog that has just closed, say.
            None if !is_it => {}
            None => return None,
        }
    }
    let size = (size.0.try_into().ok()?, size.1.try_into().ok()?);
    png_of(size, png::ColorType::Rgba, &all.rgba).ok()
}

/// A window, and its place in a picture.
type Placed<'a> = (&'a Value, Rect);

/// How large the picture of `window` is, and what is in it, the lowest first, each with its place there: the window itself in
/// the middle of the `room` its tab has, and the dialogs, which are always over it (sway-tabs.patch), where they are, or where
/// they come up again if they are out of sight (programs.rs `place`). Pure.
fn places<'a>(
    windows: &[&'a Value],
    window: i64,
    room: Option<Size>,
) -> Option<(Size, Vec<Placed<'a>>)> {
    let its = windows.iter().find(|each| each["id"] == window)?;
    let all = Rect::of(its)?;
    let (width, height) = room.unwrap_or((all.width, all.height));
    let room = Rect {
        x: 0,
        y: 0,
        width,
        height,
    };
    let at = room.middle((all.width, all.height));
    let is_seen = |each: &Value| each["visible"] == true;
    let dialog = |each: &&'a Value| {
        let there = Rect::of(each).filter(|_| over(each) == Some(window))?;
        let (x, y) = if is_seen(each) && is_seen(its) {
            (at.x + there.x - all.x, at.y + there.y - all.y)
        } else {
            let middle = at.middle((there.width, there.height));
            (middle.x, middle.y)
        };
        Some((*each, Rect { x, y, ..there }))
    };
    let dialogs = windows.iter().filter_map(dialog);
    let all = std::iter::once((*its, at)).chain(dialogs);
    Some(((width, height), all.collect()))
}

/// `window` in its frame, where it has one.
fn drawn(window: &Value) -> Option<Sheet> {
    let all = Rect::of(window)?;
    let room = room_in(window, all);
    let own = own(window)?;
    let around = (room != whole(all) && window["visible"] == true)
        .then(|| format!("{},{} {}x{}", all.x, all.y, all.width, all.height));
    let (own, around) = std::thread::scope(|scope| {
        let around =
            around.map(|place| scope.spawn(move || grim(&["-t", "ppm", "-s", "1", "-g", &place])));
        // A tab's window is square, and soonest had without how much of it is seen through. A dialog may have round corners.
        let own = if over(window).is_some() {
            grim(&["-t", "png", "-l", "0", "-T", own]).and_then(|png| Sheet::of_png(&png))
        } else {
            grim(&["-t", "ppm", "-T", own]).and_then(Sheet::of_ppm)
        };
        (own, around.and_then(|around| around.join().ok().flatten()))
    });
    framed(
        &own?,
        around.and_then(Sheet::of_ppm),
        room,
        (all.width, all.height),
    )
}

/// What grim knows `window` by.
fn own(window: &Value) -> Option<&str> {
    window["foreign_toplevel_identifier"].as_str()
}

fn grim(asked: &[&str]) -> Option<Vec<u8>> {
    let taken = Command::new("grim")
        .args(asked)
        .arg("-")
        .stderr(Stdio::null())
        .output()
        .ok()?;
    taken.status.success().then_some(taken.stdout)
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
    let side = |of: &str, side: &str| window[of][side].as_i64();
    let room = || {
        Some(Rect {
            x: side("window_rect", "x")?,
            // Sway counts from under the title.
            y: side("window_rect", "y")? + side("deco_rect", "height")?,
            width: side("window_rect", "width")?,
            height: side("window_rect", "height")?,
        })
    };
    room().unwrap_or_else(|| whole(all))
}

/// `own` in its `room` in a frame of this `size`: from its corner, or in the middle of the room where it does not fill it, as
/// sway has it (sway-tabs.patch). What it leaves free is seen through, and so is the frame where there is no picture of that
/// `around` it. Pure.
fn framed(own: &Sheet, around: Option<Sheet>, room: Rect, size: Size) -> Option<Sheet> {
    let mut all = around
        .filter(|around| (around.width, around.height) == size)
        .map_or_else(|| Sheet::clear(size), Some)?;
    all.clear_out(room);
    let at = room.middle((own.width, own.height));
    all.lay(own, at, room);
    Some(all)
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

    fn clear_out(&mut self, part: Rect) {
        let (left, top, right, bottom) = self.within(part);
        for y in top..bottom {
            self.row(y, left, right).fill(0);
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
        // And of one without.
        window["deco_rect"] = json!({ "x": 0, "y": 0, "width": 0, "height": 0 });
        window["window_rect"] = json!({ "x": 0, "y": 0, "width": 700, "height": 473 });
        let all = Rect::of(&window).unwrap();
        assert_eq!(room_in(&window, all), whole(all));
    }

    #[test]
    fn its_picture_is_in_the_frame_and_never_over_it() {
        let of = |own: &Sheet| drawn(&framed(own, Some(plain(7, 6, b'#')), ROOM, (7, 6)).unwrap());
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
    fn it_stays_in_its_place_where_the_frame_is_not_seen() {
        let own = plain(5, 3, b'a');
        let bare = [
            ".......", ".......", ".aaaaa.", ".aaaaa.", ".aaaaa.", ".......",
        ];
        for around in [None, Some(plain(6, 6, b'#'))] {
            assert_eq!(drawn(&framed(&own, around, ROOM, (7, 6)).unwrap()), bare);
        }
        assert_eq!(framed(&own, None, ROOM, (0, 6)), None, "of no size");
    }

    /// As sway 1.12 says it of a window, or of a dialog over window `over`.
    fn window(id: i64, at: Rect, over: Option<i64>, visible: bool) -> Value {
        let marks = over.map_or(json!([format!("intentic-tab-{id}")]), |of| {
            json!([format!("intentic-over-{id}-{of}")])
        });
        json!({
            "id": id, "marks": marks, "visible": visible,
            "rect": { "x": at.x, "y": at.y, "width": at.width, "height": at.height },
        })
    }

    /// Which windows are in the picture of the first of `windows`, and where, from the lowest up.
    fn placed(windows: &[Value], room: Option<Size>) -> (Size, Vec<(i64, Rect)>) {
        let own = windows[0]["id"].as_i64().unwrap();
        // The window itself is the last of them after it was pressed, and still under its dialogs.
        let windows: Vec<&Value> = windows[1..].iter().chain(&windows[..1]).collect();
        let (size, places) = places(&windows, own, room).unwrap();
        let places = places.into_iter();
        let places = places.map(|(window, at)| (window["id"].as_i64().unwrap(), at));
        (size, places.collect())
    }

    #[test]
    fn its_dialogs_are_in_its_picture_where_they_are_over_it() {
        let all = [
            window(5, rect(0, 80, 1920, 1000), None, true),
            // Dragged aside, and another over that.
            window(6, rect(100, 120, 302, 162), Some(5), true),
            window(7, rect(760, 440, 400, 280), Some(5), true),
            // Another window, and what is over that.
            window(8, rect(0, 80, 1920, 1000), None, false),
            window(9, rect(760, 440, 400, 280), Some(8), false),
        ];
        let of_all = (5, rect(0, 0, 1920, 1000));
        let dialogs = [(6, rect(100, 40, 302, 162)), (7, rect(760, 360, 400, 280))];
        assert_eq!(
            placed(&all, Some((1920, 1000))),
            ((1920, 1000), vec![of_all, dialogs[0], dialogs[1]])
        );
        assert_eq!(placed(&all, None).0, (1920, 1000), "as large as it is");
    }

    #[test]
    fn a_dialog_larger_than_its_window_is_whole_in_the_picture_of_the_tab() {
        let all = [
            window(5, rect(760, 480, 400, 200), None, true),
            window(6, rect(760, 460, 600, 240), Some(5), true),
        ];
        let (size, places) = placed(&all, Some((1920, 1000)));
        assert_eq!(size, (1920, 1000));
        assert_eq!(places[0], (5, rect(760, 400, 400, 200)), "in the middle");
        assert_eq!(places[1], (6, rect(760, 380, 600, 240)));
    }

    #[test]
    fn a_dialog_out_of_sight_is_in_the_picture_where_it_comes_up_again() {
        let all = [
            window(5, rect(0, 80, 1920, 1000), None, false),
            window(6, rect(30, 30, 300, 160), Some(5), false),
        ];
        let (_, places) = placed(&all, Some((1920, 1000)));
        assert_eq!(places[1], (6, rect(810, 420, 300, 160)));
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
