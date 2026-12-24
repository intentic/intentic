//! A terminal's screen as it is held here: every byte the program wrote goes through a vt100 parser, so a viewer joining
//! (or one that fell behind) is drawn the screen as it stands, history included, instead of being sent everything since
//! the start. This is also the terminal the program talks to: it answers the program's status and cursor-position
//! queries itself and keeps them from the viewers, so an answer is typed once whether nobody or five people are watching.
//! ConPTY asks for the cursor position as it starts (portable-pty opens it with PSEUDOCONSOLE_INHERIT_CURSOR) and holds
//! the program's output until it is answered, so a terminal with no viewer yet would otherwise hang.

use std::num::NonZeroU16;

/// Lines of history a terminal keeps for the snapshot.
pub const HISTORY_LINES: usize = 5000;

// What the parser hands back besides the screen: the window title, and the answers owed to the program.
#[derive(Default)]
struct Heard {
    title: Option<String>,
    replies: Vec<u8>,
}

impl vt100::Callbacks for Heard {
    fn set_window_title(&mut self, _: &mut vt100::Screen, title: &[u8]) {
        self.title = Some(String::from_utf8_lossy(title).replace(EMOJI_KEPT, EMOJI));
    }

    // vte cuts a string at each semicolon, and vt100 takes no title of more than one part.
    fn unhandled_osc(&mut self, screen: &mut vt100::Screen, params: &[&[u8]]) {
        if let [b"0" | b"2", title @ ..] = params
            && title.len() > 1
        {
            self.set_window_title(screen, &title.join(&b';'));
        }
    }

    fn unhandled_csi(
        &mut self,
        screen: &mut vt100::Screen,
        i1: Option<u8>,
        _i2: Option<u8>,
        params: &[&[u16]],
        c: char,
    ) {
        if c != 'n' || i1.is_some() {
            return;
        }
        match params.first().and_then(|param| param.first()) {
            // Device status: OK.
            Some(5) => self.replies.extend_from_slice(b"\x1b[0n"),
            // Cursor position, 1-based.
            Some(6) => {
                let (row, col) = screen.cursor_position();
                self.replies
                    .extend_from_slice(format!("\x1b[{};{}R", row + 1, col + 1).as_bytes());
            }
            _ => {}
        }
    }
}

/// One terminal's screen.
pub struct Screen {
    parser: vt100::Parser<Heard>,
    queries: QueryFilter,
    // The beginning of a character the last read ended in.
    cut: Vec<u8>,
}

// A screen has a row and a column at least.
fn cells(count: u16) -> NonZeroU16 {
    NonZeroU16::new(count).unwrap_or(NonZeroU16::MIN)
}

// How many bytes at the end are the beginning of a character whose rest is yet to come.
fn unfinished(bytes: &[u8]) -> usize {
    let tail = &bytes[bytes.len().saturating_sub(3)..];
    (0..tail.len())
        .find(|at| {
            std::str::from_utf8(&tail[*at..])
                .is_err_and(|error| error.valid_up_to() == 0 && error.error_len().is_none())
        })
        .map_or(0, |at| tail.len() - at)
}

// What asks for the character before it to be drawn as an emoji, and what stands for it inside the parser: vt100 0.18
// makes that character a wide one, where xterm.js gives it the width it had, so a snapshot would come out shifted. (It
// also panics after doing so at the end of the last line.) The stand-in has no width and no meaning of its own.
const EMOJI: &str = "\u{fe0f}";
const EMOJI_KEPT: &str = "\u{e01ef}";

fn replaced(bytes: &[u8], from: &str, to: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(bytes.len());
    let mut rest = bytes;
    while let Some(at) = rest
        .windows(from.len())
        .position(|part| part == from.as_bytes())
    {
        out.extend_from_slice(&rest[..at]);
        out.extend_from_slice(to.as_bytes());
        rest = &rest[at + from.len()..];
    }
    out.extend_from_slice(rest);
    out
}

impl Screen {
    pub fn new(cols: u16, rows: u16) -> Self {
        Self {
            parser: vt100::Parser::new_with_callbacks(
                cells(rows),
                cells(cols),
                HISTORY_LINES,
                Heard::default(),
            ),
            queries: QueryFilter::default(),
            cut: Vec::new(),
        }
    }

    /// Takes the program's output: what the viewers are sent (its queries taken out), and what the program is owed.
    pub fn output(&mut self, bytes: &[u8]) -> (Vec<u8>, Vec<u8>) {
        // The parser gets whole characters: vte 0.15 loses text that follows one it is given in two parts.
        self.cut.extend_from_slice(bytes);
        let whole = self.cut.len() - unfinished(&self.cut);
        self.parser
            .process(&replaced(&self.cut[..whole], EMOJI, EMOJI_KEPT));
        self.cut.drain(..whole);
        let replies = std::mem::take(&mut self.parser.callbacks_mut().replies);
        (self.queries.strip(bytes), replies)
    }

    pub fn resize(&mut self, cols: u16, rows: u16) {
        self.parser.set_size(cells(rows), cells(cols));
    }

    pub fn size(&self) -> (u16, u16) {
        let (rows, cols) = self.parser.screen().size();
        (cols.get(), rows.get())
    }

    /// The title the program last set, if it set one.
    pub fn title(&self) -> Option<&str> {
        self.parser.callbacks().title.as_deref()
    }

    /// Bytes that leave an xterm of this size holding what this screen holds: a reset, the history scrolled into its
    /// scrollback, the screen, then the cursor and the input modes.
    pub fn snapshot(&mut self) -> Vec<u8> {
        let (cols, rows) = self.size();
        // RIS: whatever the viewer's terminal held is gone, its modes with it.
        let mut out = b"\x1bc".to_vec();
        if !self.parser.screen().alternate_screen() {
            let history = self.history(rows, cols);
            if !history.is_empty() {
                for line in &history {
                    out.extend_from_slice(line.as_bytes());
                    out.extend_from_slice(b"\x1b[0m\r\n");
                }
                // Whatever of the history still shows is scrolled off: rows - 1 more lines, wherever the cursor is.
                out.extend(std::iter::repeat_n(
                    b'\n',
                    usize::from(rows.saturating_sub(1)),
                ));
            }
        } else {
            out.extend_from_slice(b"\x1b[?1049h");
        }
        // Clears the screen, draws it, and puts the cursor and its visibility back.
        out.extend_from_slice(self.parser.screen().state_formatted().as_bytes());
        replaced(&out, EMOJI_KEPT, EMOJI)
    }

    // The scrollback, oldest line first, each as formatted text.
    fn history(&mut self, rows: u16, cols: u16) -> Vec<String> {
        let screen = self.parser.screen_mut();
        screen.set_scrollback(usize::MAX);
        let kept = screen.scrollback();
        let mut lines = Vec::with_capacity(kept);
        let mut offset = kept;
        while offset > 0 {
            screen.set_scrollback(offset);
            let take = offset.min(usize::from(rows));
            lines.extend(screen.rows_formatted(0, cols).take(take));
            offset -= take;
        }
        screen.set_scrollback(0);
        lines
    }
}

/// Takes the status and cursor-position queries (`ESC [ 5 n`, `ESC [ 6 n`) out of a byte stream, across reads.
#[derive(Default)]
pub struct QueryFilter {
    held: Vec<u8>,
}

impl QueryFilter {
    pub fn strip(&mut self, bytes: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(bytes.len() + self.held.len());
        let mut input = std::mem::take(&mut self.held);
        input.extend_from_slice(bytes);
        let mut at = 0;
        while at < input.len() {
            if input[at] != 0x1b {
                out.push(input[at]);
                at += 1;
                continue;
            }
            let rest = &input[at..];
            // A query cut by the read's end is held for the next.
            if rest.len() < 4 && b"\x1b[5n".starts_with(rest)
                || rest.len() < 4 && b"\x1b[6n".starts_with(rest)
            {
                self.held = rest.to_vec();
                break;
            }
            if rest.starts_with(b"\x1b[5n") || rest.starts_with(b"\x1b[6n") {
                at += 4;
                continue;
            }
            out.push(0x1b);
            at += 1;
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // What an xterm shows after `bytes`, as plain rows: the snapshot's proof is that a fresh terminal fed it shows the same.
    fn shown(cols: u16, rows: u16, bytes: &[u8]) -> (String, (u16, u16)) {
        let mut parser = vt100::Parser::new(cells(rows), cells(cols), 0);
        // It gives an emoji the width xterm.js does.
        parser.process(&replaced(bytes, EMOJI, EMOJI_KEPT));
        (
            parser.screen().contents().replace(EMOJI_KEPT, EMOJI),
            parser.screen().cursor_position(),
        )
    }

    #[test]
    fn a_snapshot_draws_a_fresh_terminal_into_the_same_screen_and_cursor() {
        let mut screen = Screen::new(40, 5);
        let (forwarded, _) = screen.output(b"first\r\n\x1b[31mred\x1b[0m line\r\n$ ech");
        assert_eq!(forwarded, b"first\r\n\x1b[31mred\x1b[0m line\r\n$ ech");
        let (contents, cursor) = shown(40, 5, &screen.snapshot());
        assert_eq!(contents, "first\nred line\n$ ech");
        assert_eq!(cursor, (2, 5));
    }

    #[test]
    fn a_snapshot_carries_the_history_into_the_viewers_scrollback() {
        let mut screen = Screen::new(20, 3);
        for line in 0..10 {
            screen.output(format!("line {line}\r\n").as_bytes());
        }
        let snapshot = screen.snapshot();
        let mut viewer = vt100::Parser::new(cells(3), cells(20), 100);
        viewer.process(&snapshot);
        assert_eq!(viewer.screen().contents(), "line 8\nline 9");
        viewer.screen_mut().set_scrollback(usize::MAX);
        let scrolled = viewer.screen().scrollback();
        assert!(scrolled >= 8, "only {scrolled} lines of history arrived");
        viewer.screen_mut().set_scrollback(scrolled);
        assert_eq!(viewer.screen().contents().lines().next(), Some("line 0"));
    }

    #[test]
    fn the_alternate_screen_is_drawn_as_the_alternate_screen() {
        let mut screen = Screen::new(20, 3);
        screen.output(b"prompt$ vim\r\n\x1b[?1049h\x1b[H~ editing");
        let snapshot = screen.snapshot();
        let mut viewer = vt100::Parser::new(cells(3), cells(20), 0);
        viewer.process(&snapshot);
        assert!(viewer.screen().alternate_screen());
        assert_eq!(viewer.screen().contents(), "~ editing");
    }

    #[test]
    fn the_cursor_position_and_status_queries_are_answered_here_and_kept_from_viewers() {
        let mut screen = Screen::new(80, 24);
        let (forwarded, replies) = screen.output(b"ab\x1b[6ncd\x1b[5n");
        assert_eq!(forwarded, b"abcd");
        assert_eq!(replies, b"\x1b[1;3R\x1b[0n");
    }

    #[test]
    fn a_query_cut_between_two_reads_is_still_taken_out_and_anything_else_passes() {
        let mut filter = QueryFilter::default();
        assert_eq!(filter.strip(b"x\x1b["), b"x");
        assert_eq!(filter.strip(b"6ny"), b"y");
        assert_eq!(filter.strip(b"\x1b"), b"");
        assert_eq!(filter.strip(b"[31m"), b"\x1b[31m");
        assert_eq!(filter.strip(b"\x1b[6"), b"");
        assert_eq!(filter.strip(b"0n"), b"\x1b[60n");
    }

    #[test]
    fn the_title_the_program_set_is_kept() {
        let mut screen = Screen::new(80, 24);
        screen.output(b"\x1b]2;build: running\x07");
        assert_eq!(screen.title(), Some("build: running"));
    }

    // What a fresh terminal of its size shows after its snapshot.
    fn redrawn(screen: &mut Screen) -> String {
        let (cols, rows) = screen.size();
        shown(cols, rows, &screen.snapshot()).0
    }

    #[test]
    fn a_character_made_an_emoji_is_as_wide_as_it_was_and_stays_an_emoji() {
        let mut screen = Screen::new(7, 3);
        screen.output("\x1b]2;\u{2714}\u{fe0f} built\x07a#\u{fe0f}".as_bytes());
        assert_eq!(screen.title(), Some("\u{2714}\u{fe0f} built"));
        assert_eq!(screen.output(b"\x1b[6n").1, b"\x1b[1;3R");
        screen.output(b"b");
        let drawn = String::from_utf8(screen.snapshot()).unwrap();
        assert!(drawn.contains("a#\u{fe0f}b"), "{drawn:?}");
    }

    #[test]
    fn a_character_made_an_emoji_at_the_end_of_the_last_line_holds_up() {
        let mut screen = Screen::new(7, 3);
        screen.output("\r\n\r\nabcdef#\u{fe0f}".as_bytes());
        screen.output(b"\x1b[2;7Hx\x1b[3;7Hy");
        assert_eq!(redrawn(&mut screen), "\n      x\nabcdefy");
        let mut narrow = Screen::new(1, 2);
        narrow.output("#\u{fe0f}#\u{fe0f}\x1b[1;1Hx".as_bytes());
        assert_eq!(redrawn(&mut narrow), "x#\u{fe0f}");
    }

    #[test]
    fn a_wide_character_cut_by_a_narrower_window_goes_as_a_whole() {
        let mut screen = Screen::new(6, 3);
        screen.output("ab漢字".as_bytes());
        screen.resize(5, 3);
        assert_eq!(redrawn(&mut screen), "ab漢");
        screen.output(b"\x1b[1;5H\x1b[X\x1b[1;5Hx");
        assert_eq!(redrawn(&mut screen), "ab漢x");
    }

    #[test]
    fn a_window_of_one_row_or_one_column_holds_up() {
        let mut row = Screen::new(5, 1);
        row.output(b"a line that is too long");
        assert_eq!(redrawn(&mut row), "ong");
        let mut column = Screen::new(1, 3);
        column.output("a漢b".as_bytes());
        assert_eq!(redrawn(&mut column), "ab");
        let mut none = Screen::new(0, 0);
        none.output("a漢b\r\n\x1b[2;2r\x1b[9;9H".as_bytes());
        assert_eq!(none.size(), (1, 1));
    }

    #[test]
    fn a_lower_window_keeps_the_lines_at_the_cursor_and_scrolls_the_ones_above_away() {
        let mut screen = Screen::new(20, 6);
        for line in 0..5 {
            screen.output(format!("line {line}\r\n").as_bytes());
        }
        screen.output(b"$ ");
        screen.resize(20, 3);
        assert_eq!(redrawn(&mut screen), "line 3\nline 4\n$ ");
        let mut viewer = vt100::Parser::new(cells(3), cells(20), 100);
        viewer.process(&screen.snapshot());
        assert!(viewer.screen().scrollback_len() >= 3);
    }

    #[test]
    fn a_character_cut_between_two_reads_costs_none_of_what_follows_it() {
        let mut screen = Screen::new(20, 2);
        screen.output(b"\xc3");
        screen.output(b"\xa9a\xffb \xe6");
        screen.output(b"\xbc");
        screen.output(b"\xa2!");
        assert_eq!(redrawn(&mut screen), "éab 漢!");
        // One that never comes to its end is nothing.
        screen.output(b"\xf0\x9f");
        screen.output(b"?");
        assert_eq!(redrawn(&mut screen), "éab 漢!?");
    }

    #[test]
    fn a_title_may_hold_semicolons() {
        let mut screen = Screen::new(80, 24);
        screen.output(b"\x1b]2;make; make install\x07");
        assert_eq!(screen.title(), Some("make; make install"));
        screen.output(b"\x1b]1;icon; only\x07\x1b]8;;http://x\x07");
        assert_eq!(screen.title(), Some("make; make install"));
    }

    #[test]
    fn a_title_that_never_ends_is_bounded() {
        let mut screen = Screen::new(80, 24);
        screen.output(b"\x1b]2;");
        for _ in 0..100 {
            screen.output(&[b'x'; 4096]);
        }
        screen.output(b"\x07ok");
        assert!(screen.title().is_some_and(|title| title.len() <= 64 * 1024));
        assert_eq!(redrawn(&mut screen), "ok");
    }

    #[test]
    fn a_count_far_past_the_screen_takes_no_longer_than_the_screen_does() {
        let mut screen = Screen::new(80, 24);
        let started = std::time::Instant::now();
        for _ in 0..20 {
            screen.output(b"\x1b[65535@\x1b[65535L\x1b[65535T");
        }
        assert!(started.elapsed() < std::time::Duration::from_secs(2));
    }
}
