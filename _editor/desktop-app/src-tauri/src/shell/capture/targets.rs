//! WHAT A FRAME LANDS ON BY ITSELF: the monitor, the tabs and the windows on it, and the parts of the pages in those tabs, each
//! as its place in the picture of that monitor. Pure.

use serde::Serialize;
use serde_json::Value;

use super::super::programs::Rect;
use super::frame::{Area, Frame};
use crate::browser::shots::{Pane, Parts};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Screen,
    Tab,
    Window,
    Part,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Target {
    pub kind: Kind,
    pub area: Area,
}

/// A monitor: where it is on the whole of the screen, and what it showed.
#[derive(Clone, Copy)]
pub struct On<'a> {
    pub rect: Rect,
    pub frame: &'a Frame,
}

impl On<'_> {
    /// How many of the picture's pixels one of the screen's is.
    fn dense(self) -> f64 {
        f64::from(self.frame.width) / self.rect.width.max(1) as f64
    }

    /// The place of `[left, top, width, height]`, of the whole of the screen, in its picture; none where that is elsewhere.
    fn area(self, [x, y, width, height]: [f64; 4]) -> Option<Area> {
        let dense = self.dense();
        let edge = |at: f64, from: i64, most: u32| {
            (((at - from as f64) * dense)
                .round()
                .clamp(0.0, f64::from(most))) as u32
        };
        let (left, right) = (
            edge(x, self.rect.x, self.frame.width),
            edge(x + width, self.rect.x, self.frame.width),
        );
        let (top, foot) = (
            edge(y, self.rect.y, self.frame.height),
            edge(y + height, self.rect.y, self.frame.height),
        );
        (right > left && foot > top).then(|| Area {
            x: left,
            y: top,
            width: right - left,
            height: foot - top,
        })
    }

    /// The same the other way, on whole pixels of the screen and an even number of the picture's a side, which is what an
    /// encoder takes.
    pub fn rect_of(self, area: Area) -> Rect {
        let dense = self.dense();
        let at = |pixels: u32| (f64::from(pixels) / dense).round() as i64;
        let (x, y) = (at(area.x), at(area.y));
        // The nearest size that comes to an even number, a smaller one first.
        let even = |from: i64, to: i64| {
            let size = (to - from).max(1);
            let is_even = |size: &i64| {
                let pixels = (*size as f64 * dense).round() as i64;
                *size > 0 && pixels > 0 && pixels % 2 == 0
            };
            let nearest = (0..16).flat_map(|off| [size - off, size + off]);
            nearest.into_iter().find(is_even).unwrap_or(size)
        };
        Rect {
            x: self.rect.x + x,
            y: self.rect.y + y,
            width: even(x, at(area.x + area.width)),
            height: even(y, at(area.y + area.height)),
        }
    }
}

fn sides(rect: Rect) -> [f64; 4] {
    [rect.x, rect.y, rect.width, rect.height].map(|side| side as f64)
}

/// The place of `pane` on the whole of the screen, whose strip's window is at `strip`.
fn of_pane(strip: Rect, pane: &Pane) -> [f64; 4] {
    let place = pane.place;
    [
        strip.x as f64 + place.x,
        strip.y as f64 + place.y,
        place.width,
        place.height,
    ]
}

/// Where the page of `pane` is seen.
pub fn tab(on: On, strip: Rect, pane: &Pane) -> Option<Area> {
    on.area(of_pane(strip, pane))
}

/// The monitor, its tabs and the windows on it other than `strips`, the browser's own that fill it.
pub fn all(on: On, tree: &Value, strips: &[i64], panes: &[(Rect, Pane)]) -> Vec<Target> {
    let mut all = vec![Target {
        kind: Kind::Screen,
        area: on.frame.all(),
    }];
    let tabs = panes.iter().filter_map(|(strip, pane)| {
        let area = tab(on, *strip, pane)?;
        Some(Target {
            kind: Kind::Tab,
            area,
        })
    });
    all.extend(tabs);
    let windows = intentic_sway_ipc::windows(tree)
        .into_iter()
        .filter(|window| window["visible"] == true)
        .filter(|window| !window["id"].as_i64().is_some_and(|id| strips.contains(&id)))
        .filter_map(|window| {
            Some(Target {
                kind: Kind::Window,
                area: on.area(sides(Rect::of(window)?))?,
            })
        });
    all.extend(windows);
    all
}

/// The parts of the page in `pane`.
pub fn parts(on: On, strip: Rect, pane: &Pane, parts: &Parts) -> Vec<Target> {
    let [left, top, width, height] = of_pane(strip, pane);
    // A page is drawn larger or smaller than its own pixels.
    let scale = width / parts.width;
    let place = |[x, y, wide, high]: &[f64; 4]| {
        let x = (x * scale).clamp(0.0, width);
        let y = (y * scale).clamp(0.0, height);
        let area = on.area([
            left + x,
            top + y,
            (wide * scale).min(width - x),
            (high * scale).min(height - y),
        ])?;
        Some(Target {
            kind: Kind::Part,
            area,
        })
    };
    parts.places.iter().filter_map(place).collect()
}

/// What is in front: the window with the keyboard where that is a program's or a card's, else the tab.
pub fn front(on: On, tree: &Value, strips: &[i64], pane: Option<&(Rect, Pane)>) -> Area {
    let window = intentic_sway_ipc::focused(tree)
        .filter(|window| window["pid"].is_number())
        .filter(|window| !window["id"].as_i64().is_some_and(|id| strips.contains(&id)))
        .and_then(|window| on.area(sides(Rect::of(window)?)));
    window
        .or_else(|| pane.and_then(|(strip, pane)| tab(on, *strip, pane)))
        .unwrap_or_else(|| on.frame.all())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::shots::tests::place;
    use serde_json::json;

    fn blank(width: u32, height: u32) -> Frame {
        let mut ppm = format!("P6\n{width} {height}\n255\n").into_bytes();
        ppm.resize(ppm.len() + (width * height * 3) as usize, 0);
        Frame::of_ppm(ppm).unwrap()
    }

    fn rect(x: i64, y: i64, width: i64, height: i64) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    fn area(x: u32, y: u32, width: u32, height: u32) -> Area {
        Area {
            x,
            y,
            width,
            height,
        }
    }

    fn pane(x: f64, y: f64, width: f64, height: f64) -> Pane {
        Pane {
            tab: 1,
            title: "A page".into(),
            place: place(x, y, width, height),
        }
    }

    /// The second monitor of two, twice as dense as the first.
    fn second(frame: &Frame) -> On<'_> {
        On {
            rect: rect(100, 0, 100, 80),
            frame,
        }
    }

    #[test]
    fn a_window_is_found_in_the_picture_of_the_monitor_it_is_on() {
        let frame = blank(200, 160);
        let tree = json!({ "type": "root", "nodes": [
            { "type": "con", "id": 1, "pid": 7, "visible": true, "rect": { "x": 100, "y": 0, "width": 100, "height": 80 } },
            { "type": "con", "id": 2, "pid": 8, "visible": true, "rect": { "x": 150, "y": 40, "width": 90, "height": 20 } },
            { "type": "con", "id": 3, "pid": 9, "visible": false, "rect": { "x": 100, "y": 0, "width": 50, "height": 50 } },
            { "type": "con", "id": 4, "pid": 9, "visible": true, "rect": { "x": 0, "y": 0, "width": 100, "height": 80 } },
        ] });
        let tabs = [(rect(100, 0, 100, 80), pane(0.0, 10.0, 100.0, 70.0))];
        let found = all(second(&frame), &tree, &[1], &tabs);
        let said: Vec<_> = found.iter().map(|it| (it.kind, it.area)).collect();
        assert_eq!(
            said,
            [
                (Kind::Screen, area(0, 0, 200, 160)),
                (Kind::Tab, area(0, 20, 200, 140)),
                // What hangs over the monitor's edge ends at it.
                (Kind::Window, area(100, 80, 100, 40)),
            ]
        );
    }

    #[test]
    fn a_part_of_a_page_is_where_the_page_is_drawn_however_large() {
        let frame = blank(200, 160);
        let page = Parts {
            width: 50.0,
            tall: false,
            places: vec![[5.0, 5.0, 10.0, 10.0], [40.0, 30.0, 500.0, 500.0]],
        };
        let strip = rect(100, 0, 100, 80);
        let found = parts(second(&frame), strip, &pane(0.0, 10.0, 100.0, 70.0), &page);
        let said: Vec<_> = found.iter().map(|it| it.area).collect();
        assert_eq!(said, [area(20, 40, 40, 40), area(160, 140, 40, 20)]);
    }

    #[test]
    fn in_front_is_the_program_with_the_keyboard_else_the_tab() {
        let frame = blank(200, 160);
        let at = |focused: i64| {
            json!({ "type": "root", "nodes": [
                { "type": "con", "id": 1, "pid": 7, "focused": focused == 1, "rect": { "x": 100, "y": 0, "width": 100, "height": 80 } },
                { "type": "con", "id": 2, "pid": 8, "focused": focused == 2, "rect": { "x": 110, "y": 10, "width": 20, "height": 20 } },
            ] })
        };
        let tab = (rect(100, 0, 100, 80), pane(0.0, 10.0, 100.0, 70.0));
        let on = second(&frame);
        assert_eq!(front(on, &at(2), &[1], Some(&tab)), area(20, 20, 40, 40));
        assert_eq!(front(on, &at(1), &[1], Some(&tab)), area(0, 20, 200, 140));
        assert_eq!(front(on, &at(1), &[1], None), area(0, 0, 200, 160));
    }

    #[test]
    fn what_is_recorded_has_an_even_number_of_pixels_a_side() {
        for (width, dense) in [(1920u32, 1.0f64), (2880, 1.5), (3840, 2.0)] {
            let frame = blank(width, 30);
            let on = On {
                rect: rect(
                    0,
                    0,
                    (f64::from(width) / dense) as i64,
                    (30.0 / dense) as i64,
                ),
                frame: &frame,
            };
            for wide in 5..60 {
                let part = on.rect_of(area(7, 1, wide, 21));
                let pixels = |size: i64| (size as f64 * dense).round() as i64;
                assert_eq!(
                    (pixels(part.width) % 2, pixels(part.height) % 2),
                    (0, 0),
                    "{wide} at {dense}"
                );
                assert!(part.width >= 2 && part.x >= 0);
            }
        }
    }
}
