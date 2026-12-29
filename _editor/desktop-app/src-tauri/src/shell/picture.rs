//! WHAT A PROGRAM'S WINDOW LOOKS LIKE NOW, which its tab shows in its place while something of the strip's hangs there: the
//! window itself would lie over that (the web's local/browser/usePageStage.ts). It is as large as the window, to the pixel,
//! for the window is seen to jump otherwise.
//!
//! It is the window's own picture and not the screen's, which has whatever stands over it as well. Only the frame around an
//! ordinary sandbox's is sway's, and is nowhere but on the screen.

use std::process::{Command, Stdio};

use serde_json::Value;

use super::capture::frame::{png_of, Area, Frame};
use super::programs::Rect;
use crate::sway as ipc;

/// Of `window`, by sway's number for it: a JPEG, or a PNG of one in a frame. Blocks.
pub fn of(window: i64) -> Option<Vec<u8>> {
    let tree = ipc::tree().ok()?;
    let window = intentic_sway_ipc::windows(&tree)
        .into_iter()
        .find(|each| each["id"].as_i64() == Some(window))?;
    let own = window["foreign_toplevel_identifier"].as_str()?;
    let all = Rect::of(window)?;
    let Some(room) = room_in(window, all) else {
        return grim(&["-t", "jpeg", "-q", "85", "-T", own]);
    };
    let place = format!("{},{} {}x{}", all.x, all.y, all.width, all.height);
    let is_seen = window["visible"] == true;
    let (own, around) = std::thread::scope(|scope| {
        let around = scope.spawn(|| {
            is_seen
                .then(|| grim(&["-t", "ppm", "-s", "1", "-g", &place]))
                .flatten()
        });
        let own = grim(&["-t", "ppm", "-T", own]);
        (own, around.join().ok().flatten())
    });
    let around = around.and_then(Frame::of_ppm);
    let size = (all.width.try_into().ok()?, all.height.try_into().ok()?);
    let pixels = framed(&Frame::of_ppm(own?)?, around.as_ref(), room, size)?;
    png_of(size, png::ColorType::Rgba, &pixels).ok()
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

/// The room a frame leaves `window` in `all` of it; none where it has no frame. Pure.
fn room_in(window: &Value, all: Rect) -> Option<Area> {
    let side = |of: &str, side: &str| u32::try_from(window[of][side].as_i64()?).ok();
    let room = Area {
        x: side("window_rect", "x")?,
        // Sway counts from under the title.
        y: side("window_rect", "y")? + side("deco_rect", "height")?,
        width: side("window_rect", "width")?,
        height: side("window_rect", "height")?,
    };
    let is_all = (i64::from(room.width), i64::from(room.height)) == (all.width, all.height);
    (!is_all).then_some(room)
}

/// `own` in its `room` in a frame of this `size`, four bytes a pixel: from its corner, or in the middle of the room where it
/// does not fill it, as sway has it (sway-tabs.patch). What it leaves free is seen through, and so is the frame where there
/// is no picture of that `around` it. Pure.
fn framed(own: &Frame, around: Option<&Frame>, room: Area, size: (u32, u32)) -> Option<Vec<u8>> {
    let is_in = room.x + room.width <= size.0 && room.y + room.height <= size.1;
    if !is_in {
        return None;
    }
    let long = size.0 as usize;
    let mut pixels = around
        .filter(|around| (around.width, around.height) == size)
        .map_or_else(|| vec![0; long * size.1 as usize * 4], Frame::rgba);
    let from = |x: u32, y: u32| (y as usize * long + x as usize) * 4;
    for y in room.y..room.y + room.height {
        pixels[from(room.x, y)..from(room.x + room.width, y)].fill(0);
    }
    let left = room.x + room.width.saturating_sub(own.width) / 2;
    let top = room.y + room.height.saturating_sub(own.height) / 2;
    let part = own.cut(Area {
        x: 0,
        y: 0,
        width: room.width,
        height: room.height,
    })?;
    let row = part.width as usize * 4;
    for (nth, line) in part.rgba().chunks_exact(row).enumerate() {
        let at = from(left, top) + nth * long * 4;
        pixels[at..at + row].copy_from_slice(line);
    }
    Some(pixels)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// `width` by `height` of one colour.
    fn plain(width: u32, height: u32, colour: u8) -> Frame {
        let mut ppm = format!("P6\n{width} {height}\n255\n").into_bytes();
        ppm.extend(vec![colour; (width * height * 3) as usize]);
        Frame::of_ppm(ppm).unwrap()
    }

    /// Each pixel by its red, and those seen through by a dot.
    fn drawn(pixels: &[u8], width: usize) -> Vec<String> {
        let pixels = pixels.as_chunks::<4>().0;
        let shown = pixels.iter().map(|pixel| match pixel {
            [_, _, _, 0] => '.',
            [red, ..] => char::from(*red),
        });
        let all: Vec<char> = shown.collect();
        all.chunks(width).map(|row| row.iter().collect()).collect()
    }

    const ROOM: Area = Area {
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
        assert_eq!((all.x, all.y, all.width, all.height), (100, 200, 700, 500));
        let room = room_in(&window, all).unwrap();
        assert_eq!((room.x, room.y, room.width, room.height), (3, 27, 694, 470));
        // And of one without.
        window["deco_rect"] = json!({ "x": 0, "y": 0, "width": 0, "height": 0 });
        window["window_rect"] = json!({ "x": 0, "y": 0, "width": 700, "height": 473 });
        assert_eq!(room_in(&window, Rect::of(&window).unwrap()), None);
    }

    #[test]
    fn its_picture_is_in_the_frame_and_never_over_it() {
        let around = plain(7, 6, b'#');
        let of = |own: &Frame, around| drawn(&framed(own, around, ROOM, (7, 6)).unwrap(), 7);
        let whole = [
            "#######", "#######", "#aaaaa#", "#aaaaa#", "#aaaaa#", "#######",
        ];
        assert_eq!(of(&plain(5, 3, b'a'), Some(&around)), whole);
        // A larger one is cut at its foot and its right.
        assert_eq!(of(&plain(9, 9, b'a'), Some(&around)), whole);
        // A smaller one is in the middle, and there is nothing of the screen around it.
        assert_eq!(
            of(&plain(2, 1, b'a'), Some(&around)),
            ["#######", "#######", "#.....#", "#.aa..#", "#.....#", "#######"]
        );
    }

    #[test]
    fn it_stays_in_its_place_where_the_frame_is_not_seen() {
        let own = plain(5, 3, b'a');
        let bare = [
            ".......", ".......", ".aaaaa.", ".aaaaa.", ".aaaaa.", ".......",
        ];
        for around in [None, Some(&plain(6, 6, b'#'))] {
            let pixels = framed(&own, around, ROOM, (7, 6)).unwrap();
            assert_eq!(drawn(&pixels, 7), bare);
        }
        assert!(framed(&own, None, ROOM, (5, 6)).is_none(), "no such room");
    }
}
