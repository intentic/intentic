//! Where a viewer has an exact picture. A viewer that asked for one (browser-wire's `lossless`, `packed`) gets every
//! video frame drawn only where its picture is not exact yet (`clip`, `clips`), and, once a part of the screen is still,
//! an exact copy of that part, after which none of it needs drawing again until something changes there. A viewer on
//! this computer's loopback is sent the pixels themselves (`lossless`), one rectangle once the whole screen is still; one
//! across a network is sent them packed, tile by tile, at the pace its link has room for (`packed`, packed.rs). Where the
//! pictures ride a video track, the viewer's browser draws those itself and the tiles lie over them: it is told where a
//! frame changed what a tile showed (`uncovered`), and shows the video there again.
//!
//! It is kept for each 16x16 block, the encoder's own macroblocks. A frame is drawn over the blocks it changed and those
//! it sharpened that are not exact, and nothing else: one rectangle around all of it (what castd kept until 2026-12-22)
//! made a blinking caret at the top of a page and an unsent copy at its foot one box, lossy from edge to edge again at
//! every blink.

use crate::geometry::Rect;

/// What a viewer has of one block.
mod block {
    /// The screen's own pixels.
    pub const EXACT: u8 = 0;
    /// What video drew there; an exact copy is due once it is still.
    pub const LOSSY: u8 = 1;
    /// What video drew there, and what it stays: an exact copy would cost more than it shows (a photograph). Sharpened
    /// by refinements as before.
    pub const PHOTO: u8 = 2;
}

/// The side of a block, in pixels.
pub const BLOCK: u32 = 16;

/// One viewer's exactness, kept by the encode thread as it sends.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Exact {
    width: u32,
    height: u32,
    cols: usize,
    /// One of [`block`] for each block, row after row; empty before the viewer's first frame.
    blocks: Vec<u8>,
    /// The id of the last video frame sent to the viewer: the one an exact copy is drawn after.
    pub last_id: u32,
}

/// What a video frame did to the picture, by block (non-zero: it did).
#[derive(Debug, Clone, Copy, Default)]
pub struct FrameBlocks<'a> {
    /// Whose content changed; None: nothing's did.
    pub changed: Option<&'a [u8]>,
    /// Which the encoder could draw anew: what changed and what it sharpened. None: every one.
    pub coded: Option<&'a [u8]>,
}

impl Exact {
    /// The picture a viewer's first frame starts, `width`x`height`, all of it video's.
    pub fn start(&mut self, width: u32, height: u32) {
        self.width = width;
        self.height = height;
        self.cols = width.div_ceil(BLOCK) as usize;
        self.blocks = vec![block::LOSSY; self.cols * height.div_ceil(BLOCK) as usize];
    }

    /// Where video frame `id` is drawn for the viewer, in at most `most` rectangles, which are its own from then on:
    /// what it changed, and what it sharpened of the blocks that are not exact.
    pub fn frame(&mut self, id: u32, did: FrameBlocks, most: usize) -> Vec<Rect> {
        self.last_id = id;
        let at = |map: Option<&[u8]>, i: usize, without: bool| {
            map.map_or(without, |m| m.get(i).is_some_and(|&b| b != 0))
        };
        let drawn: Vec<u8> = self
            .blocks
            .iter()
            .enumerate()
            .map(|(i, &b)| {
                u8::from(at(did.changed, i, false) || (b != block::EXACT && at(did.coded, i, true)))
            })
            .collect();
        let rects = cover(&drawn, self.cols, self.width, self.height, most);
        for &r in &rects {
            let cols = self.cols;
            for i in blocks_of(r, cols) {
                // Changed, or exact until the rectangle around its neighbours drew over it: a copy is due. A photograph
                // that was only sharpened stays one.
                if at(did.changed, i, false) || self.blocks[i] == block::EXACT {
                    self.blocks[i] = block::LOSSY;
                }
            }
        }
        rects
    }

    /// The same for a viewer whose browser draws frame `id` itself, whole, on a `<video>` its exact tiles lie over: where
    /// those no longer show the screen, in at most `most` rectangles. What was sharpened under a tile stays covered.
    pub fn uncovered(&mut self, id: u32, changed: Option<&[u8]>, most: usize) -> Vec<Rect> {
        self.last_id = id;
        let Some(changed) = changed else {
            return Vec::new();
        };
        let mut gone = vec![0u8; self.blocks.len()];
        for ((g, b), &c) in gone.iter_mut().zip(&mut self.blocks).zip(changed) {
            if c != 0 {
                *g = u8::from(*b == block::EXACT);
                *b = block::LOSSY;
            }
        }
        let rects = cover(&gone, self.cols, self.width, self.height, most);
        for &r in &rects {
            for i in blocks_of(r, self.cols) {
                if self.blocks[i] == block::EXACT {
                    self.blocks[i] = block::LOSSY;
                }
            }
        }
        rects
    }

    /// Whether an exact copy is due anywhere.
    pub fn wants_copy(&self) -> bool {
        self.blocks.contains(&block::LOSSY)
    }

    /// Whether every block shows the screen's own pixels.
    pub fn is_exact(&self) -> bool {
        !self.blocks.is_empty() && self.blocks.iter().all(|&b| b == block::EXACT)
    }

    /// The box around every block an exact copy is due for.
    pub fn lossy(&self) -> Option<Rect> {
        let due: Vec<u8> = self
            .blocks
            .iter()
            .map(|&b| u8::from(b == block::LOSSY))
            .collect();
        bounding_box(&due, self.cols, self.width, self.height)
    }

    /// Marks in `due` the blocks an exact copy is due for. Nothing where the viewer's picture is of another size than
    /// `due` is of.
    pub fn add_due(&self, due: &mut [u8]) {
        if due.len() == self.blocks.len() {
            for (d, &b) in due.iter_mut().zip(&self.blocks) {
                *d |= u8::from(b == block::LOSSY);
            }
        }
    }

    /// Whether an exact copy of `r` is worth sending the viewer: it covers a block one is due for.
    pub fn wants(&self, r: Rect) -> bool {
        self.within(r).any(|i| self.blocks[i] == block::LOSSY)
    }

    /// The viewer was sent an exact copy of `r`: every block it covers whole is exact.
    pub fn copied(&mut self, r: Rect) {
        self.set(r, block::EXACT, |_| true);
    }

    /// An exact copy of `r` would cost more than it shows: what video drew there stays.
    pub fn left(&mut self, r: Rect) {
        self.set(r, block::PHOTO, |b| b == block::LOSSY);
    }

    /// Whether every block marked in `map` is exact.
    pub fn exact_in(&self, map: &[u8]) -> bool {
        map.len() == self.blocks.len()
            && map
                .iter()
                .zip(&self.blocks)
                .all(|(&m, &b)| m == 0 || b == block::EXACT)
    }

    fn set(&mut self, r: Rect, to: u8, which: impl Fn(u8) -> bool) {
        for i in self.within(r).collect::<Vec<_>>() {
            let (x, y) = (
                (i % self.cols) as u32 * BLOCK,
                (i / self.cols) as u32 * BLOCK,
            );
            let whole = Rect {
                x,
                y,
                w: BLOCK.min(self.width - x),
                h: BLOCK.min(self.height - y),
            };
            if contains(r, whole) && which(self.blocks[i]) {
                self.blocks[i] = to;
            }
        }
    }

    /// The indices of the blocks `r` touches, inside the picture.
    fn within(&self, r: Rect) -> impl Iterator<Item = usize> + use<> {
        let len = self.blocks.len();
        blocks_of(r, self.cols).filter(move |&i| i < len)
    }
}

/// The indices of the blocks `r` touches, in a picture `cols` blocks wide.
fn blocks_of(r: Rect, cols: usize) -> impl Iterator<Item = usize> + use<> {
    let end = |at: u32, len: u32| if len == 0 { at / BLOCK } else { (at + len).div_ceil(BLOCK) } as usize;
    let (c0, c1) = ((r.x / BLOCK) as usize, end(r.x, r.w).min(cols));
    let rows = (r.y / BLOCK) as usize..end(r.y, r.h);
    rows.flat_map(move |row| (c0..c1).map(move |col| row * cols + col))
}

/// Rectangles, `most` at most, that together hold every block marked in `map` (`cols` to a row) of a `width`x`height`
/// picture, and as little else as merging the two that cost least each time one too many comes up leaves.
pub fn cover(map: &[u8], cols: usize, width: u32, height: u32, most: usize) -> Vec<Rect> {
    // In blocks: left, top, right, bottom.
    let mut boxes: Vec<[usize; 4]> = Vec::new();
    let area = |b: &[usize; 4]| (b[2] - b[0]) * (b[3] - b[1]);
    let join = |a: &[usize; 4], b: &[usize; 4]| {
        [
            a[0].min(b[0]),
            a[1].min(b[1]),
            a[2].max(b[2]),
            a[3].max(b[3]),
        ]
    };
    for (row, blocks) in map.chunks_exact(cols.max(1)).enumerate() {
        let mut col = 0;
        while let Some(from) = blocks[col..].iter().position(|&b| b != 0) {
            let x0 = col + from;
            let x1 = blocks[x0..]
                .iter()
                .position(|&b| b == 0)
                .map_or(cols, |n| x0 + n);
            col = x1;
            if let Some(above) = boxes
                .iter_mut()
                .find(|b| b[0] == x0 && b[2] == x1 && b[3] == row)
            {
                above[3] = row + 1;
            } else {
                boxes.push([x0, row, x1, row + 1]);
            }
            while boxes.len() > most.max(1) {
                let mut best = (usize::MAX, 0, 1);
                for i in 0..boxes.len() {
                    for j in i + 1..boxes.len() {
                        let extra = area(&join(&boxes[i], &boxes[j]))
                            .saturating_sub(area(&boxes[i]) + area(&boxes[j]));
                        if extra < best.0 {
                            best = (extra, i, j);
                        }
                    }
                }
                let taken = boxes.swap_remove(best.2);
                boxes[best.1] = join(&boxes[best.1], &taken);
            }
        }
    }
    let px = |blocks: usize, most: u32| (blocks as u32 * BLOCK).min(most);
    boxes
        .iter()
        .map(|b| {
            let (x, y) = (px(b[0], width), px(b[1], height));
            Rect {
                x,
                y,
                w: px(b[2], width) - x,
                h: px(b[3], height) - y,
            }
        })
        .filter(|r| r.w > 0 && r.h > 0)
        .collect()
}

/// The smallest rectangle holding both.
pub fn union(a: Rect, b: Rect) -> Rect {
    let x0 = a.x.min(b.x);
    let y0 = a.y.min(b.y);
    let x1 = (a.x + a.w).max(b.x + b.w);
    let y1 = (a.y + a.h).max(b.y + b.h);
    Rect {
        x: x0,
        y: y0,
        w: x1 - x0,
        h: y1 - y0,
    }
}

/// Whether `outer` holds all of `inner`.
pub fn contains(outer: Rect, inner: Rect) -> bool {
    inner.x >= outer.x
        && inner.y >= outer.y
        && inner.x + inner.w <= outer.x + outer.w
        && inner.y + inner.h <= outer.y + outer.h
}

/// Whether the two share any pixel.
pub fn overlaps(a: Rect, b: Rect) -> bool {
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/// The bounding box of the macroblocks marked in `map` (16x16 each, `cols` to a row), inside a `width`x`height`
/// picture. None when none is.
pub fn bounding_box(map: &[u8], cols: usize, width: u32, height: u32) -> Option<Rect> {
    if cols == 0 {
        return None;
    }
    let (mut c0, mut r0, mut c1, mut r1) = (usize::MAX, usize::MAX, 0, 0);
    for (i, _) in map.iter().enumerate().filter(|(_, d)| **d != 0) {
        let (row, col) = (i / cols, i % cols);
        c0 = c0.min(col);
        r0 = r0.min(row);
        c1 = c1.max(col + 1);
        r1 = r1.max(row + 1);
    }
    if c1 == 0 {
        return None;
    }
    let x = (c0 * 16) as u32;
    let y = (r0 * 16) as u32;
    let x1 = ((c1 * 16) as u32).min(width);
    let y1 = ((r1 * 16) as u32).min(height);
    (x1 > x && y1 > y).then_some(Rect {
        x,
        y,
        w: x1 - x,
        h: y1 - y,
    })
}

/// When an exact copy is due: once the screen has been still for `wait`. A copy the screen moves under before it has
/// held that long (an animation that pauses between steps) was wasted, so the next one waits twice as long, up to
/// [`MAX_COPY_WAIT`]; one that holds brings the wait back to the base. Measured 2026-11-20 on a page of 60 animated
/// cards at 16-18 fps, whose frames now and then came 100 ms apart: without it castd sent a whole-screen copy every
/// 250 ms or so, 29 MB/s at 2560x1600, each drawn over by the next frame.
#[derive(Debug, Clone, Copy)]
pub struct CopyPace {
    base: std::time::Duration,
    wait: std::time::Duration,
    /// A copy went out and has not yet held for `wait`.
    unproven: bool,
}

/// The longest a copy waits for the screen to hold still after copies kept being drawn over.
pub const MAX_COPY_WAIT: std::time::Duration = std::time::Duration::from_secs(2);

impl CopyPace {
    pub fn new(base: std::time::Duration) -> Self {
        CopyPace {
            base,
            wait: base,
            unproven: false,
        }
    }

    /// How long the screen must be still before the next copy.
    pub fn wait(&self) -> std::time::Duration {
        self.wait
    }

    /// Whether a copy went out and has not yet held for `wait`: the moment it has is due a `still`, which brings the
    /// pace back.
    pub fn unproven(&self) -> bool {
        self.unproven
    }

    /// Notes a copy sent now.
    pub fn sent(&mut self) {
        self.unproven = true;
    }

    /// Notes that the screen moved, `since_copy` after the last copy.
    pub fn moved(&mut self, since_copy: std::time::Duration) {
        if self.unproven && since_copy < self.wait {
            self.wait = (self.wait * 2).min(MAX_COPY_WAIT);
        }
        self.unproven = false;
    }

    /// Notes that nothing moved for `since_copy` after the last copy: once that is its wait, the copy held.
    pub fn still(&mut self, since_copy: std::time::Duration) {
        if self.unproven && since_copy >= self.wait {
            self.wait = self.base;
            self.unproven = false;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(x: u32, y: u32, w: u32, h: u32) -> Rect {
        Rect { x, y, w, h }
    }

    /// A 320x176 picture (20 blocks by 11), and maps of it with some blocks marked.
    const COLS: usize = 20;

    fn picture() -> Exact {
        let mut st = Exact::default();
        st.start(320, 176);
        st
    }

    fn marked(blocks: &[(usize, usize)]) -> Vec<u8> {
        let mut map = vec![0; COLS * 11];
        for &(col, row) in blocks {
            map[row * COLS + col] = 1;
        }
        map
    }

    fn change(map: &[u8]) -> FrameBlocks<'_> {
        FrameBlocks {
            changed: Some(map),
            coded: Some(map),
        }
    }

    const WHOLE: Rect = Rect {
        x: 0,
        y: 0,
        w: 320,
        h: 176,
    };

    #[test]
    fn a_starting_keyframe_is_drawn_whole_and_leaves_all_of_it_lossy() {
        let mut st = Exact::default();
        assert!(!st.wants_copy() && !st.is_exact(), "nothing was drawn yet");
        st.start(320, 176);
        assert_eq!(st.frame(1, FrameBlocks::default(), 8), [WHOLE]);
        assert_eq!((st.lossy(), st.last_id), (Some(WHOLE), 1));
    }

    #[test]
    fn a_frame_draws_what_it_changed_and_what_it_sharpened_that_is_not_exact() {
        let mut st = picture();
        st.copied(WHOLE);
        assert!(st.is_exact());
        // Exact everywhere: only the typed glyph is drawn, then only the next one.
        let (a, b) = (marked(&[(2, 3)]), marked(&[(3, 3)]));
        assert_eq!(st.frame(7, change(&a), 8), [r(32, 48, 16, 16)]);
        assert_eq!(st.frame(8, change(&b), 8), [r(48, 48, 16, 16)]);
        assert_eq!(st.lossy(), Some(r(32, 48, 32, 16)));
        // A pass over them and over an exact block beside them draws the two glyphs.
        let pass = marked(&[(2, 3), (3, 3), (4, 3)]);
        let sharpened = FrameBlocks {
            changed: None,
            coded: Some(&pass),
        };
        assert_eq!(st.frame(9, sharpened, 8), [r(32, 48, 32, 16)]);
        assert_eq!(st.last_id, 9);
    }

    #[test]
    fn a_frame_on_a_track_uncovers_the_exact_tiles_it_changes_and_no_more() {
        let mut st = picture();
        st.copied(r(0, 0, 320, 80));
        // One tile it changes, and what no tile lies over.
        let map = marked(&[(2, 3), (4, 9)]);
        assert_eq!(st.uncovered(5, Some(&map), 8), [r(32, 48, 16, 16)]);
        assert_eq!((st.last_id, st.wants(r(32, 48, 16, 16))), (5, true));
        assert!(!st.wants(r(48, 48, 272, 16)));
        // Again before a copy came, or with nothing changed: nothing more goes.
        assert!(st.uncovered(6, Some(&map), 8).is_empty());
        assert!(st.uncovered(7, None, 8).is_empty());
        // Of more places than it may name, what lies between two goes with them, and is due again.
        st.copied(r(32, 48, 16, 16));
        let far = marked(&[(0, 0), (2, 0), (19, 4)]);
        assert_eq!(
            st.uncovered(8, Some(&far), 2),
            [r(0, 0, 48, 16), r(304, 64, 16, 16)]
        );
        assert!(st.wants(r(16, 0, 16, 16)));
    }

    #[test]
    fn a_frame_that_changes_nothing_on_an_exact_picture_draws_nothing() {
        let mut st = picture();
        st.copied(WHOLE);
        assert!(st.frame(3, FrameBlocks::default(), 8).is_empty());
        assert!(st.is_exact());
    }

    #[test]
    fn a_blinking_caret_leaves_what_is_exact_exact_and_what_waits_waiting() {
        let mut st = picture();
        // The top half was copied; the foot still waits.
        st.copied(r(0, 0, 320, 80));
        let caret = marked(&[(5, 1)]);
        assert_eq!(st.frame(4, change(&caret), 8), [r(80, 16, 16, 16)]);
        let mut due = vec![0; COLS * 11];
        st.add_due(&mut due);
        let expected = (0..COLS * 11)
            .map(|i| u8::from(i >= 5 * COLS || i == COLS + 5))
            .collect::<Vec<u8>>();
        assert_eq!(due, expected);
        // Where a viewer draws one rectangle a frame, two changes far apart lose what lies between them.
        st.copied(WHOLE);
        let both = marked(&[(5, 1), (9, 3)]);
        assert_eq!(st.frame(5, change(&both), 1), [r(80, 16, 80, 48)]);
        assert_eq!(st.lossy(), Some(r(80, 16, 80, 48)));
    }

    #[test]
    fn a_copy_makes_exact_the_blocks_it_covers_whole() {
        // 40x24: the last column and row of blocks are 8 pixels.
        let mut st = Exact::default();
        st.start(40, 24);
        assert!(st.wants(r(0, 0, 1, 1)));
        st.copied(r(0, 0, 40, 20));
        assert_eq!(st.lossy(), Some(r(0, 16, 40, 8)));
        assert!(!st.wants(r(0, 0, 40, 16)));
        assert!(st.exact_in(&[1, 1, 1, 0, 0, 0]) && !st.exact_in(&[0, 0, 1, 0, 0, 1]));
        st.copied(r(0, 16, 40, 8));
        assert!(st.is_exact());
    }

    #[test]
    fn a_photograph_keeps_its_video_and_its_sharpening_until_it_changes() {
        let mut st = picture();
        st.copied(WHOLE);
        let photo = marked(&[(0, 0), (1, 0)]);
        st.frame(2, change(&photo), 8);
        st.left(r(0, 0, 32, 16));
        assert!(!st.wants_copy() && !st.is_exact());
        // Sharpened where it stands, and still no copy due.
        assert_eq!(st.frame(3, FrameBlocks::default(), 8), [r(0, 0, 32, 16)]);
        assert!(!st.wants_copy());
        let one = marked(&[(1, 0)]);
        st.frame(4, change(&one), 8);
        assert_eq!(st.lossy(), Some(r(16, 0, 16, 16)));
    }

    #[test]
    fn marked_blocks_are_covered_by_few_rectangles_that_hold_little_else() {
        assert!(cover(&marked(&[]), COLS, 320, 176, 4).is_empty());
        // A block of text, a caret below it, and a clock in the corner that ends at the picture's edge.
        let map = marked(&[(0, 0), (1, 0), (0, 1), (1, 1), (4, 6), (19, 10)]);
        let three = [r(0, 0, 32, 32), r(64, 96, 16, 16), r(304, 160, 16, 16)];
        assert_eq!(cover(&map, COLS, 320, 176, 4), three);
        // One fewer: the two whose union wastes least.
        assert_eq!(
            cover(&map, COLS, 320, 176, 2),
            [r(0, 0, 80, 112), r(304, 160, 16, 16)]
        );
        assert_eq!(cover(&map, COLS, 320, 170, 1), [r(0, 0, 320, 170)]);
        // Scattered damage: never more than asked for, and every marked block inside one.
        let scattered: Vec<u8> = (0..COLS * 11).map(|i| u8::from(i * 7 % 5 == 0)).collect();
        let rects = cover(&scattered, COLS, 320, 176, 6);
        assert!(rects.len() <= 6);
        for (i, _) in scattered.iter().enumerate().filter(|(_, b)| **b != 0) {
            let block = r((i % COLS) as u32 * 16, (i / COLS) as u32 * 16, 16, 16);
            assert!(rects.iter().any(|&c| contains(c, block)), "{block:?}");
        }
    }

    #[test]
    fn the_damage_map_bounds_its_marked_blocks_inside_the_picture() {
        // 3 columns by 2 rows of blocks over a 40x20 picture: the last column and row are partial.
        let mut map = vec![0u8; 6];
        assert_eq!(bounding_box(&map, 3, 40, 20), None);
        map[1] = 1;
        assert_eq!(bounding_box(&map, 3, 40, 20), Some(r(16, 0, 16, 16)));
        map[5] = 1;
        assert_eq!(bounding_box(&map, 3, 40, 20), Some(r(16, 0, 24, 20)));
        assert_eq!(bounding_box(&map, 0, 40, 20), None);
    }

    #[test]
    fn copies_the_screen_draws_over_at_once_wait_longer_until_one_holds() {
        use std::time::Duration;
        let ms = Duration::from_millis;
        let mut pace = CopyPace::new(ms(100));
        assert_eq!(pace.wait(), ms(100));
        // A copy, then a frame 20 ms later: wasted, so the next waits twice as long.
        pace.sent();
        pace.moved(ms(20));
        assert_eq!(pace.wait(), ms(200));
        for _ in 0..10 {
            pace.sent();
            pace.moved(ms(30));
        }
        assert_eq!(pace.wait(), MAX_COPY_WAIT);
        // Motion with no copy out says nothing about copies.
        pace.moved(ms(5));
        assert_eq!(pace.wait(), MAX_COPY_WAIT);
        // A copy that held for its whole wait brings it back to the base, and until it has a still screen's capture
        // thread has that moment to wake for.
        assert!(!pace.unproven());
        pace.sent();
        assert!(pace.unproven());
        pace.still(ms(1999));
        assert_eq!(pace.wait(), MAX_COPY_WAIT);
        pace.still(MAX_COPY_WAIT);
        assert_eq!(pace.wait(), ms(100));
        assert!(!pace.unproven());
        // Motion long after a copy that held changes nothing (a caret's blink after a keystroke's copy).
        pace.sent();
        pace.moved(ms(430));
        assert_eq!(pace.wait(), ms(100));
    }

    #[test]
    fn rectangles_join_hold_and_meet_by_their_pixels() {
        assert_eq!(union(r(0, 0, 10, 10), r(20, 5, 5, 20)), r(0, 0, 25, 25));
        assert!(contains(r(0, 0, 10, 10), r(2, 2, 8, 8)));
        assert!(!contains(r(0, 0, 10, 10), r(2, 2, 9, 8)));
        assert!(overlaps(r(0, 0, 10, 10), r(9, 9, 5, 5)));
        assert!(!overlaps(r(0, 0, 10, 10), r(10, 0, 5, 5)));
    }
}
