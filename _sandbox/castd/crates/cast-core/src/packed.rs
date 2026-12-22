//! Exact copies for a viewer across a network (browser-wire's `packed`): the pixels of what has gone still, as PNG tiles
//! sent at the pace the viewer's link has room for. A video pass alone leaves coloured text blurred for good, since H.264
//! here carries one colour sample for every four pixels, however low its quantizer goes; the raw pixels a viewer on this
//! computer is sent (`lossless`) are 16 MB a 2560x1600 screen, where the same screen of an application is 1 to 2 MB
//! packed (2026-12-22, cast-core's README).
//!
//! Three rules keep a copy from costing the picture anything:
//!
//! - It goes behind the video. A copy waits until its blocks have been still ([`STILL`]) and the paint-over has run;
//!   only a change small enough to cross the link in a moment ([`SMALL_MS`]: a typed letter, a caret) is copied at once,
//!   and not where the same blocks keep changing ([`HOT`]).
//! - It never fills the link. What is sent and not yet answered stays inside a window ([`CopyLink`]) that closes as the
//!   answers come later than the round trip, as LEDBAT's does (RFC 6817), so a keystroke's frame finds at most
//!   [`QUEUE_MS`] of copies ahead of it; and from a press until the screen has answered it, no copy is sent at all
//!   ([`CLEAR`]).
//! - It is worth its bytes. A tile that packs to more than [`WORTH_BPP`] bits a pixel is a photograph or a film's still,
//!   where the paint-over's picture cannot be told from the screen's: it keeps that.

use crate::exact::BLOCK;
use crate::geometry::Rect;
use crate::hub::{CLIP_LEN, rect_bytes};
use std::collections::VecDeque;
use std::time::{Duration, Instant};

/// How long a block must have been still before it is copied: past the paint-over's delay and its burst.
pub const STILL: Duration = Duration::from_millis(250);

/// A change whose copy takes the link less than this is copied at once.
pub const SMALL_MS: f64 = 3.0;

/// How many times in a row a block may change, each within [`STILL`] of the last, and still be copied at once: typing
/// changes a block of two letters twice or three times, an animation goes on.
pub const HOT: u8 = 3;

/// How long after a press no copy larger than a letter's goes out: what is on its way has crossed by the time the screen
/// answers, and the frame with the answer finds the link empty. A program draws a key's letter within a display frame or
/// two.
pub const CLEAR: Duration = Duration::from_millis(50);

/// The most bits a pixel a tile may pack to. Of 2560x1600 screens of an application, 86 to 100% of the tiles pack below
/// it, at 2.5 to 5 bits a pixel; those of a photograph mostly above.
pub const WORTH_BPP: f64 = 8.0;

/// Tiles smaller than this are sent whatever they pack to: a PNG's own 60 bytes are most of a letter's.
const JUDGED_PX: u64 = 4096;

/// The largest tile: sixteen blocks by four. A change inside one leaves the rest of the picture's tiles alone, and PNG
/// packs it as well as a whole row of them.
pub const TILE_W: u32 = 16 * BLOCK;
pub const TILE_H: u32 = 4 * BLOCK;

/// The tiles to copy next, for about `px` pixels in all but one at least: the boxes around the blocks marked in `due`
/// (`cols` to a row) in each [`TILE_W`]x[`TILE_H`] cell of the topmost row of cells that has any, left to right. Of a
/// cell that alone is more than twice `px`, only its top rows of blocks.
pub fn tiles(due: &[u8], cols: usize, width: u32, height: u32, px: u64) -> Vec<Rect> {
    let mut out = Vec::new();
    let mut taken = 0;
    let (across, down) = ((TILE_W / BLOCK) as usize, (TILE_H / BLOCK) as usize);
    let rows: Vec<&[u8]> = due.chunks_exact(cols.max(1)).collect();
    for (cell_row, group) in rows.chunks(down).enumerate() {
        for cell in 0..cols.div_ceil(across) {
            let (from, to) = (cell * across, ((cell + 1) * across).min(cols));
            let mut span: Option<(usize, usize, usize, usize)> = None;
            for (row, blocks) in group.iter().enumerate() {
                let Some(first) = blocks[from..to].iter().position(|&b| b != 0) else {
                    continue;
                };
                let last = blocks[from..to]
                    .iter()
                    .rposition(|&b| b != 0)
                    .unwrap_or(first);
                let wide = span.map_or((last + 1 - first) as u64, |(a, _, b, _)| {
                    (b.max(last + 1) - a.min(first)) as u64
                });
                let tall = span.map_or(1, |(_, top, _, _)| row + 1 - top) as u64;
                if span.is_some() && wide * tall * u64::from(BLOCK * BLOCK) > px.saturating_mul(2) {
                    break;
                }
                span = Some(
                    span.map_or((first, row, last + 1, row + 1), |(a, top, b, _)| {
                        (a.min(first), top, b.max(last + 1), row + 1)
                    }),
                );
            }
            let Some((x0, y0, x1, y1)) = span else {
                continue;
            };
            let x = (from + x0) as u32 * BLOCK;
            let y = (cell_row * down + y0) as u32 * BLOCK;
            let tile = Rect {
                x,
                y,
                w: ((from + x1) as u32 * BLOCK).min(width) - x,
                h: ((cell_row * down + y1) as u32 * BLOCK).min(height) - y,
            };
            taken += area(tile);
            out.push(tile);
            if taken >= px {
                return out;
            }
        }
        if !out.is_empty() {
            return out;
        }
    }
    out
}

fn area(r: Rect) -> u64 {
    u64::from(r.w) * u64::from(r.h)
}

/// Whether a tile of `r` that packed to `bytes` is worth them.
pub fn worth(r: Rect, bytes: usize) -> bool {
    area(r) < JUDGED_PX || bytes as f64 * 8.0 <= area(r) as f64 * WORTH_BPP
}

/// `tile` of the BGRX pixels of `within`, as the PNG a `packed` message carries: 8-bit RGB, no colour profile.
pub fn png(pixels: &[u8], within: Rect, tile: Rect) -> Result<Vec<u8>, String> {
    let stride = within.w as usize * 4;
    let (x, y) = (
        (tile.x - within.x) as usize * 4,
        (tile.y - within.y) as usize,
    );
    let mut rgb = Vec::with_capacity(area(tile) as usize * 3);
    for row in 0..tile.h as usize {
        let at = (y + row) * stride + x;
        let line = pixels
            .get(at..at + tile.w as usize * 4)
            .ok_or("fewer pixels than the copy's rectangle")?;
        rgb.extend(
            line.as_chunks::<4>()
                .0
                .iter()
                .flat_map(|p| [p[2], p[1], p[0]]),
        );
    }
    let mut out = Vec::with_capacity(rgb.len() / 6 + 128);
    let mut enc = png::Encoder::new(&mut out, tile.w, tile.h);
    enc.set_color(png::ColorType::Rgb);
    enc.set_depth(png::BitDepth::Eight);
    enc.set_compression(png::Compression::Fast);
    enc.set_filter(png::Filter::Adaptive);
    let mut writer = enc.write_header().map_err(|e| e.to_string())?;
    writer.write_image_data(&rgb).map_err(|e| e.to_string())?;
    writer.finish().map_err(|e| e.to_string())?;
    Ok(out)
}

/// A `packed` message's payload: each tile's rectangle, its PNG's length and the PNG.
pub fn payload<'a>(tiles: impl Iterator<Item = &'a (Rect, Vec<u8>)>) -> Vec<u8> {
    let mut out = Vec::new();
    for (rect, png) in tiles {
        out.extend_from_slice(&rect_bytes(*rect));
        out.extend_from_slice(&(png.len() as u32).to_be_bytes());
        out.extend_from_slice(png);
    }
    out
}

/// The tiles a payload carries; what is cut short is left out.
pub fn read_payload(mut payload: &[u8]) -> Vec<(Rect, Vec<u8>)> {
    let mut out = Vec::new();
    while payload.len() >= CLIP_LEN + 4 {
        let n = |i: usize| u32::from(u16::from_be_bytes([payload[i], payload[i + 1]]));
        let rect = Rect {
            x: n(0),
            y: n(2),
            w: n(4),
            h: n(6),
        };
        let len = u32::from_be_bytes([
            payload[CLIP_LEN],
            payload[CLIP_LEN + 1],
            payload[CLIP_LEN + 2],
            payload[CLIP_LEN + 3],
        ]) as usize;
        let Some(png) = payload.get(CLIP_LEN + 4..CLIP_LEN + 4 + len) else {
            break;
        };
        out.push((rect, png.to_vec()));
        payload = &payload[CLIP_LEN + 4 + len..];
    }
    out
}

/// The most copies may hold a link up: how much later than its round trip an answer may come before the window closes.
pub const QUEUE_MS: f64 = 25.0;

/// The window's bounds, and what it first opens at: [`QUEUE_MS`] of the stream's bitrate, inside these. The bitrate of a
/// screen that has been still is what the link was last seen to carry, or a guess never tried: the most it opens at is
/// about what TCP starts a connection with (RFC 6928).
const WINDOW_MIN: f64 = 6_000.0;
const WINDOW_START_MAX: f64 = 16_000.0;
const WINDOW_MAX: f64 = 2_000_000.0;
/// With no copy sent for this long, what the last ones said of the link is old: it opens at half of it (RFC 7661 keeps
/// all of TCP's through a pause, where nothing waits behind it).
const IDLE: Duration = Duration::from_secs(1);
/// A copy unanswered this long is taken for lost (the viewer froze, or let its picture go).
pub const LOST: Duration = Duration::from_secs(4);
/// How much of the way to the size an answer asks for the window goes, by the time a whole window of them came.
const STEP: f64 = 0.5;
/// A copy is this part of the window, and at least [`COPY_MIN`]: of one that fills it, all of it is answered at once,
/// and between the answer and the next copy the link has nothing to carry.
const PART: f64 = 8.0;
const COPY_MIN: f64 = 4_000.0;

/// One copy on its way.
#[derive(Debug, Clone, Copy)]
struct OnItsWay {
    /// The video frame it follows.
    id: u32,
    at: Instant,
    bytes: usize,
    /// The window it went out in.
    window: f64,
}

/// How much of one viewer's link copies may use: a window of bytes sent and not yet answered (`copied`). It doubles each
/// round trip until answers come half of [`QUEUE_MS`] later than the round trip explains. From there each answer tells
/// it the size whose answers would come exactly [`QUEUE_MS`] late, and it moves toward that, as FAST TCP's does: at once
/// far from it and in small steps near it, where a step of one size is too small for one and too large for the other.
/// The video's own queueing makes answers late too, so copies give way to motion.
#[derive(Debug, Default)]
pub struct CopyLink {
    window: f64,
    /// It has seen the link full, and doubles no more.
    found: bool,
    /// The copies out, oldest first.
    out: VecDeque<OnItsWay>,
    /// When the last answers came, and how late (ms).
    late: VecDeque<(Instant, f64)>,
    /// When a copy last went out, and when the window last held one back.
    last: Option<Instant>,
    full: Option<Instant>,
}

impl CopyLink {
    /// How many bytes the next copy may be: 0 while the link has all it should. The stream aims to fill the link with
    /// `target_kbps`.
    pub fn room(&mut self, target_kbps: f64, now: Instant) -> usize {
        if self
            .out
            .front()
            .is_some_and(|copy| now.saturating_duration_since(copy.at) > LOST)
        {
            self.out.clear();
            self.window = WINDOW_MIN;
            self.found = true;
            self.last = None;
        }
        // kbit/s times ms is bits.
        let start = (target_kbps * QUEUE_MS / 8.0).clamp(WINDOW_MIN, WINDOW_START_MAX);
        let idle = self
            .last
            .is_some_and(|at| now.saturating_duration_since(at) > IDLE);
        if self.window == 0.0 {
            self.window = start;
        } else if idle && self.out.is_empty() {
            self.window = (self.window / 2.0).max(start);
            self.late.clear();
            // Once for each pause.
            self.last = None;
        }
        let copy = (self.window / PART).max(COPY_MIN) as usize;
        let room = (self.window as usize).saturating_sub(self.bytes_out());
        if room < copy {
            self.full = Some(now);
            return 0;
        }
        copy
    }

    fn bytes_out(&self) -> usize {
        self.out.iter().map(|copy| copy.bytes).sum()
    }

    /// A copy of `bytes` goes out now, after video frame `id`.
    pub fn sent(&mut self, id: u32, bytes: usize, now: Instant) {
        self.out.push_back(OnItsWay {
            id,
            at: now,
            bytes,
            window: self.window,
        });
        self.last = Some(now);
    }

    /// The viewer answered the oldest copy that followed frame `id`, `held_ms` after it got it, on a link whose round
    /// trip is `rtt_ms`.
    pub fn copied(&mut self, id: u32, held_ms: f64, rtt_ms: f64, now: Instant) {
        // Answers come in order: one that is not the oldest's is of a stream that has since started over.
        let Some(copy) = self.out.pop_front_if(|copy| copy.id == id) else {
            return;
        };
        let ms = now.saturating_duration_since(copy.at).as_secs_f64() * 1000.0;
        // `max` drops a NaN.
        self.late
            .push_back((now, (ms - held_ms.max(0.0) - rtt_ms).max(0.0)));
        // The least of the last round trip's, as Copa's standing delay: what stays queued, where one answer held up on
        // its way back does not, nor do copies that went out in a burst and waited for each other.
        let round = Duration::from_secs_f64(rtt_ms / 1000.0);
        while self.late.len() > 3 && now.saturating_duration_since(self.late[0].0) > round {
            self.late.pop_front();
        }
        let late = self
            .late
            .iter()
            .fold(f64::INFINITY, |least, &(_, late)| least.min(late));
        let bytes = copy.bytes as f64;
        // What went out into a window that held nothing back says nothing of what a wider one would do.
        let filled = self.full.is_some_and(|at| at >= copy.at);
        // One late answer is not yet a full link: the first copy after a pause waited behind the paint-over it follows.
        if !self.found && !(late >= QUEUE_MS / 2.0 && self.late.len() > 1) {
            self.window += if filled { bytes } else { 0.0 };
        } else {
            self.found = true;
            // A window took the round trip and `late` to be answered, so this much would take `QUEUE_MS` past it.
            let wants = copy.window * ((rtt_ms + QUEUE_MS) / (rtt_ms + late)).min(2.0);
            if wants < self.window || filled {
                self.window += (wants - self.window) * STEP * (bytes / copy.window).min(1.0);
            }
        }
        self.window = self.window.clamp(WINDOW_MIN, WINDOW_MAX);
    }

    /// The stream started over: nothing sent before counts.
    pub fn reset(&mut self) {
        *self = CopyLink::default();
    }

    /// Whether any copy is out, unanswered.
    pub fn busy(&self) -> bool {
        !self.out.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(x: u32, y: u32, w: u32, h: u32) -> Rect {
        Rect { x, y, w, h }
    }

    #[test]
    fn tiles_box_the_due_blocks_of_the_topmost_cells_that_have_any() {
        // 640x200: 40 blocks by 13, the last row of blocks 8 pixels.
        let mut due = vec![0u8; 40 * 13];
        assert!(tiles(&due, 40, 640, 200, 1 << 20).is_empty());
        due[4 * 40 + 2] = 1;
        due[5 * 40 + 3] = 1;
        due[5 * 40 + 39] = 1;
        due[12 * 40 + 1] = 1;
        assert_eq!(
            tiles(&due, 40, 640, 200, 1 << 20),
            [r(32, 64, 32, 32), r(624, 80, 16, 16)]
        );
        // For a link with little room, the first alone, and of a whole cell only its top.
        assert_eq!(tiles(&due, 40, 640, 200, 100), [r(32, 64, 16, 16)]);
        assert_eq!(
            tiles(&vec![1; 40 * 13], 40, 640, 200, 4096),
            [r(0, 0, 256, 32)]
        );
        due.fill(0);
        due[12 * 40 + 1] = 1;
        assert_eq!(tiles(&due, 40, 640, 200, 100), [r(16, 192, 16, 8)]);
    }

    #[test]
    fn every_due_block_is_in_a_tile_once_the_tiles_before_it_are_copied() {
        let (cols, w, h) = (40, 640, 200);
        let mut due: Vec<u8> = (0..cols * 13).map(|i| u8::from(i % 7 < 3)).collect();
        let mut rounds = 0;
        while due.contains(&1) {
            let now = tiles(&due, cols, w, h, 9000);
            assert!(!now.is_empty());
            for t in now {
                for (i, d) in due.iter_mut().enumerate() {
                    let (x, y) = ((i % cols) as u32 * 16, (i / cols) as u32 * 16);
                    if x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.h {
                        *d = 0;
                    }
                }
            }
            rounds += 1;
            assert!(rounds < 200);
        }
    }

    #[test]
    fn a_tile_packs_to_the_pixels_it_was_cut_from() {
        let within = r(16, 32, 48, 20);
        let pixels: Vec<u8> = (0..48 * 20)
            .flat_map(|i| [(i % 251) as u8, (i / 7) as u8, (i % 13 * 9) as u8, 0xaa])
            .collect();
        let tile = r(32, 40, 16, 12);
        let packed = png(&pixels, within, tile).unwrap();
        let mut reader = png::Decoder::new(std::io::Cursor::new(&packed))
            .read_info()
            .unwrap();
        let mut rgb = vec![0; reader.output_buffer_size().unwrap()];
        let info = reader.next_frame(&mut rgb).unwrap();
        assert_eq!(
            (info.width, info.height, info.color_type),
            (16, 12, png::ColorType::Rgb)
        );
        for (i, px) in rgb.as_chunks::<3>().0.iter().enumerate() {
            let at = ((8 + i / 16) * 48 + 16 + i % 16) * 4;
            assert_eq!(*px, [pixels[at + 2], pixels[at + 1], pixels[at]], "{i}");
        }
        assert!(png(&pixels[..100], within, tile).is_err());
        let sent = [(tile, packed), (r(0, 0, 16, 16), vec![1, 2, 3])];
        let bytes = payload(sent.iter());
        assert_eq!(read_payload(&bytes), sent);
        assert_eq!(read_payload(&bytes[..bytes.len() - 1]), sent[..1]);
    }

    #[test]
    fn a_photograph_is_not_worth_its_bytes_and_a_letter_always_is() {
        let tile = r(0, 0, 256, 64);
        assert!(worth(tile, 256 * 64));
        assert!(!worth(tile, 256 * 64 + 1));
        assert!(worth(r(0, 0, 16, 32), 900));
    }

    /// Sends copies as the window allows for `secs` over a link of `kbps` and `rtt_ms`, beside video taking `video_kbps`
    /// of it: the longest a frame would have waited behind them once the window settled, the share of what the video
    /// leaves that they used from then on, and when the first `first` bytes had arrived (ms). `stall`: the link carries
    /// nothing for this long, a third of the way in.
    fn over(
        (kbps, rtt_ms, video_kbps): (f64, f64, f64),
        secs: f64,
        first: usize,
        stall: f64,
    ) -> (f64, f64, f64) {
        let t0 = Instant::now();
        let at = |ms: f64| t0 + Duration::from_secs_f64(ms / 1000.0);
        let mut link = CopyLink::default();
        let left = kbps - video_kbps;
        let (mut free, mut sent, mut worst) = (0.0f64, 0usize, 0.0f64);
        let (mut total, mut arrived) = (0, f64::INFINITY);
        let mut answers: VecDeque<f64> = VecDeque::new();
        let mut stall = Some(stall);
        for step in 0..(secs * 1000.0) as u32 {
            let now = f64::from(step);
            if now > secs * 333.0 {
                free = free.max(now) + stall.take().unwrap_or(0.0);
            }
            while answers.front().is_some_and(|&a| a <= now) {
                answers.pop_front();
                link.copied(7, 0.0, rtt_ms, at(now));
            }
            while let size @ 1.. = link.room(20_000.0, at(now)) {
                free = free.max(now) + size as f64 * 8.0 / left;
                link.sent(7, size, at(now));
                answers.push_back(free + rtt_ms);
                total += size;
                if total >= first {
                    arrived = arrived.min(free + rtt_ms / 2.0);
                }
                if now > secs * 500.0 {
                    worst = worst.max(free - now);
                    sent += size;
                }
            }
        }
        (worst, sent as f64 * 8.0 / (secs * 500.0) / left, arrived)
    }

    const LINKS: [(f64, f64, f64); 7] = [
        (1_000_000.0, 1.0, 0.0),
        (100_000.0, 5.0, 0.0),
        (50_000.0, 40.0, 0.0),
        (20_000.0, 50.0, 0.0),
        (20_000.0, 100.0, 5_000.0),
        (4_000.0, 60.0, 1_000.0),
        (4_000.0, 60.0, 0.0),
    ];

    #[test]
    fn copies_use_the_link_and_hold_a_frame_up_for_no_more_than_their_share() {
        for link in LINKS {
            for stall in [0.0, 150.0] {
                let (wait, used, _) = over(link, 9.0, 0, stall);
                assert!(
                    wait <= QUEUE_MS * 1.6,
                    "{link:?}: a frame waits {wait:.0} ms"
                );
                assert!(used > 0.95, "{link:?}: {used:.2} of the link used");
            }
        }
    }

    #[test]
    fn a_screen_of_text_crosses_in_not_much_more_than_the_link_needs() {
        for link @ (kbps, rtt_ms, video) in LINKS {
            let screen = 1_700_000;
            let (.., ms) = over(link, 9.0, screen, 0.0);
            let needs = screen as f64 * 8.0 / (kbps - video) + rtt_ms / 2.0;
            assert!(
                ms <= needs + 4.0 * rtt_ms + 10.0,
                "{link:?}: {ms:.0} ms, where the link needs {needs:.0}"
            );
        }
    }

    #[test]
    fn a_pause_halves_a_wide_window_and_a_lost_answer_closes_it() {
        let t0 = Instant::now();
        let at = |ms: u64| t0 + Duration::from_millis(ms);
        let mut link = CopyLink::default();
        // How many bytes go out at once, in copies of what each may be.
        let fill = |link: &mut CopyLink, id: u32, ms: u64| {
            let mut copies = Vec::new();
            while let size @ 1.. = link.room(20_000.0, at(ms)) {
                link.sent(id, size, at(ms));
                copies.push(size);
            }
            copies
        };
        let start = fill(&mut link, 1, 0);
        assert_eq!(start.iter().sum::<usize>(), WINDOW_START_MAX as usize);
        // Answered at the round trip: twice as much the next time.
        link.copied(2, 0.0, 40.0, at(39));
        assert!(link.busy(), "an answer to another frame's copy is not its");
        let answer = |link: &mut CopyLink, id: u32, copies: &[usize], ms: u64, held: f64| {
            for _ in copies {
                link.copied(id, held, 40.0, at(ms));
            }
        };
        // The viewer's own time with them is not the link's.
        answer(&mut link, 1, &start, 90, 50.0);
        assert!(!link.busy());
        let wide = fill(&mut link, 2, 91);
        let sum: usize = wide.iter().sum();
        // All but a part of the window that a copy would not fit.
        assert!(sum > 26_000 && sum <= 32_000, "{sum}");
        answer(&mut link, 2, &wide, 131, 0.0);
        let wide = link.window;
        assert!(wide > 50_000.0, "{wide}");
        // A pause halves it, once.
        for ms in [2000, 2001] {
            link.room(20_000.0, at(ms));
            assert_eq!(link.window, wide / 2.0);
        }
        // A letter's copy, which filled nothing, widens nothing.
        link.sent(3, 300, at(2002));
        link.copied(3, 0.0, 40.0, at(2042));
        assert_eq!(link.window, wide / 2.0);
        link.sent(4, 10_000, at(2100));
        assert_eq!(link.room(20_000.0, at(6200)), COPY_MIN as usize);
        assert_eq!((link.window, link.busy()), (WINDOW_MIN, false));
        link.reset();
        assert_eq!(link.room(1_000.0, at(6300)), COPY_MIN as usize);
    }
}
