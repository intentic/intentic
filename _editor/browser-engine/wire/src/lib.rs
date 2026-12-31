//! WHAT THE APP AND THE BROWSER'S WINDOWS SAY TO EACH OTHER, over the one socket the app starts them with. The app decides
//! and the windows' program shows: an [`Order`] is what to do, a [`Word`] what happened, and an ask one of the words that
//! waits for an answer. Both sides are made on this file, and as an update can be put under an app that runs, the windows'
//! program begins with which [`SPEAKS`] it was made on.
//!
//! A frame is two lengths (little endian, four bytes each), a line of JSON, and bytes that are not worth being JSON: a
//! file, a picture, a message of the DevTools protocol.

mod gtk;

use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::io::{self, Read, Write};

/// Counted up with every change to what is said here: an app and a program that differ in it do not go together, and the
/// app then uses the system's engine.
pub const SPEAKS: u32 = 17;

/// Longest frame taken: a file of the app's, or a picture of a large screen.
const LONGEST: usize = 256 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Step {
    Back,
    Forward,
    Reload,
    Stop,
}

/// Whose cookies and storage a page has.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Profile {
    /// The browser's own page round every other: the app's.
    App,
    /// The web, as the person is signed in to it.
    Web,
    /// The person's sandboxes.
    Workspace,
    /// The private windows', in memory, gone with the last of their pages.
    Private,
    /// The app's own pages on a file or a folder of this computer. What they show is anybody's, so they share nothing with
    /// the browser's own page.
    Files,
    /// The same in a private window, as in memory as the rest of it.
    FilesPrivate,
    /// The web once more, as the person is signed in to it with another account: the one the app calls by this number.
    Account(u32),
}

/// A rectangle of a window, in the pixels its own page has.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct Area {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Where a page goes: by its four margins, which stay as they are while the window is resized and until its own
/// page has laid itself out again and said otherwise.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Place {
    #[serde(flatten)]
    pub area: Area,
    /// How wide and high the window's own page was as it said so.
    pub viewport: f64,
    pub tall: f64,
}

/// A page to show, where, and whether it has drawn yet: until it has, it lies under everything and draws. Two or three stand
/// side by side.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Pane {
    pub page: u32,
    pub seen: bool,
    pub place: Place,
    /// Once seen it lies over the window's own page as well, whatever of that hangs over the others.
    pub over: bool,
}

/// A key as the engine numbers it, with what is held.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Press {
    pub code: i32,
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
}

/// What the engine draws of its own wears, its menus and its dialogs: each as `0xAARRGGBB`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Shades {
    pub plate: u32,
    /// A row that is pointed at, and a button.
    pub picked: u32,
    pub ink: u32,
    /// Words no press does anything on.
    pub faint: u32,
    pub line: u32,
    /// The button that is pressed by Return, and its words.
    pub main: u32,
    pub on_main: u32,
}

/// A row of a page's menu, as the app puts it together.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Row {
    /// One of the engine's, by its place in what was offered.
    Theirs(usize),
    /// One of the app's, by the number it knows it by.
    Own(String, i32),
    /// Several of the app's behind one, each by its number.
    Under(String, Vec<(String, i32)>),
    Line,
}

/// The engine's processes one page is in, by the numbers it gave them: its own document's first, then those of what other
/// sites have in it. No page's, those of the windows' own.
///
/// Whoever reads what this computer was used for reads what is made of this, so it is numbers and nothing else.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Runs {
    pub page: Option<u32>,
    pub processes: Vec<u32>,
}

/// What a printed page is laid out on.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Sheet {
    /// In millimetres, as the paper stands upright.
    pub width: f64,
    pub height: f64,
    /// The page lies on its side on it.
    pub across: bool,
    /// The colours and pictures behind its words come along, which a page is printed without otherwise.
    pub ground: bool,
}

/// What an ask is answered with. Each kind reads what it asked for and nothing else.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Reply {
    pub yes: bool,
    /// A response of the web's: its status and its headers, with the frame's bytes for a body. A request that may go takes
    /// the headers along.
    pub status: i32,
    pub mime: String,
    pub headers: Vec<(String, String)>,
    pub rows: Option<Vec<Row>>,
    /// Text typed, or the file a download goes to.
    pub text: Option<String>,
    pub password: Option<String>,
    /// What the person picked for a page.
    pub files: Vec<String>,
    /// What a printed page is laid out on; none said, A4.
    pub sheet: Option<Sheet>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Order {
    /// A window on `url`, a page of the app's own. It comes up when it is told to (`Show`).
    Open {
        window: String,
        url: String,
        title: String,
        area: Option<Area>,
        maximized: bool,
        /// What is seen of it before its page has drawn, as `0xAARRGGBB`.
        ground: u32,
    },
    /// On screen; `quiet`, the keyboard stays with the window that has it.
    Show {
        window: String,
        quiet: bool,
    },
    Focus {
        window: String,
    },
    Close {
        window: String,
    },
    Minimize {
        window: String,
    },
    Maximize {
        window: String,
        on: Option<bool>,
    },
    Fullscreen {
        window: String,
        on: Option<bool>,
    },
    Title {
        window: String,
        title: String,
    },
    /// The window's own page is told something, by a line of script.
    Tell {
        window: String,
        script: String,
    },
    /// The keyboard to the window's own page.
    Keyboard {
        window: String,
    },
    Lay {
        window: String,
        panes: Vec<Pane>,
        /// The pages that stay where they are until those have drawn.
        keep: Vec<u32>,
        /// What of the window's own page lies over the web's.
        cuts: Vec<Area>,
    },
    /// A page of `window`'s, on nothing until it is sent somewhere (`Go`). Its number may be that of one that was closed:
    /// from its [`Word::Ready`] on, nothing said under it is the other's.
    Page {
        window: String,
        page: u32,
        profile: Profile,
        ground: u32,
        /// The one site it may be on: whatever leaves it is a [`Word::Link`].
        keeps: Option<String>,
    },
    /// The page to another window, as it stands.
    Rehost {
        page: u32,
        window: String,
    },
    Go {
        page: u32,
        url: String,
    },
    Step {
        page: u32,
        step: Step,
    },
    /// The keyboard to a page.
    KeysTo {
        page: u32,
    },
    ClosePage {
        page: u32,
    },
    /// A message of the DevTools protocol to a page, in the frame's bytes.
    Protocol {
        page: u32,
    },
    /// Fetches `url` as the page would, into a file the app is asked for.
    Save {
        page: u32,
        url: String,
    },
    /// The download that goes to this file is not wanted any more, and nothing of it is left there.
    StopFetch {
        path: String,
    },
    /// The page is printed, as by the keys for it: an [`About::Print`].
    Print {
        page: u32,
    },
    /// What `print` asked to have printed is laid out once more, on this `sheet` and into this file, whatever sheet the page
    /// says for itself. Not once the page has gone on to another address: it is said to have failed, and what there was of
    /// it stays.
    LayOut {
        print: u64,
        path: String,
        sheet: Sheet,
    },
    /// Nothing more is laid out of `print`, printed or not.
    PrintEnds {
        print: u64,
    },
    /// The page's developer tools, on what is at this point of it.
    Inspect {
        page: u32,
        x: i32,
        y: i32,
    },
    Answer {
        ask: u64,
        #[serde(flatten)]
        reply: Reply,
    },
    /// In every window there is and each that comes.
    Wear {
        shades: Shades,
    },
    /// Whether the app is asked about each thing a web page asks for. About the page itself it always is.
    Judge {
        on: bool,
    },
    /// The sites whose pages may have other sites' cookies, with this profile; none, every site's may.
    Others {
        profile: Profile,
        open: Option<Vec<String>>,
    },
    /// The person has done with this profile: once its pages are gone, so is all they kept, from the disk too.
    Forget {
        profile: Profile,
    },
    /// The presses that are the browser's while a web page has the keyboard, and while a sandbox does; and `after`, those
    /// a web page may have a use of its own for, which are the browser's once it had none.
    Keys {
        web: Vec<Press>,
        workspace: Vec<Press>,
        after: Vec<Press>,
    },
    /// Marks every `text` in a page and goes to one of them: from what is selected there, or, being what was looked for last,
    /// on from the one it was at. `back` is towards the start of the page.
    Find {
        page: u32,
        text: String,
        back: bool,
    },
    /// No more of it. The one it was at last stays selected.
    FindEnd {
        page: u32,
    },
    /// The page as large as it was made, after the keys or the wheel made it larger or smaller.
    ResetZoom {
        page: u32,
    },
    /// The page stays on `site`, a host and all that is under it: a link pressed in it that goes to another is a
    /// [`Word::Link`]. Not one that takes the way back along, as a sign-in does, nor where the site itself sends it. None,
    /// it goes where it likes.
    Hold {
        page: u32,
        site: Option<String>,
    },
    /// Which processes the pages are in, once: a [`Word::Processes`].
    Processes,
    Quit,
}

/// What became of a download so far.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Fetch {
    Going,
    /// Its file is whole.
    Done,
    Failed,
    Stopped,
}

/// What was pressed on with the other button.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Under {
    pub link: Option<String>,
    pub image: Option<String>,
    pub selected: Option<String>,
    pub field: bool,
    pub x: i32,
    pub y: i32,
}

/// One of the engine's own rows: its name, whatever language it is written in.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Theirs {
    pub name: Cow<'static, str>,
    pub line: bool,
}

/// What an ask is about.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    tag = "about",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum About {
    /// A file of the app's, for a window's own page.
    Asset { window: String, path: String },
    /// One for a page on a file of this computer.
    File { page: u32, path: String },
    /// A command of the app's, called by a window's own page; its arguments are the frame's bytes.
    Call { window: String, command: String },
    /// A window with a size of its own, a sign-in most often, that a page is about to open.
    Popup {
        page: u32,
        url: String,
        size: Option<(f64, f64)>,
    },
    Menu {
        page: u32,
        under: Under,
        theirs: Vec<Theirs>,
    },
    /// Something a web page asks for, before it leaves; of a window it opened (`popup`), only the documents in it.
    Request {
        page: u32,
        popup: bool,
        url: String,
        /// The document that asks.
        from: String,
        kind: Cow<'static, str>,
        method: String,
        origin: Option<String>,
    },
    Permission {
        page: u32,
        origin: String,
        wants: Vec<Cow<'static, str>>,
    },
    /// Something a page hands over to keep; of no address where the engine made it, a form of a PDF filled in.
    Download {
        page: u32,
        url: String,
        name: String,
    },
    /// The page is to be printed, by the person or by its own script. Only where the program was started with `--picks`;
    /// elsewhere the engine asks by itself. Answered with a file, it is laid out into that ([`Word::Fetched`] says when),
    /// and with a yes besides it is kept as it is for [`Order::LayOut`] until [`Order::PrintEnds`]. Of a `pdf` nothing is
    /// laid out: a yes fetches it as it is, a download like any other. Answered with neither, it was not asked for.
    Print {
        page: u32,
        /// Counted by the engine, so that one page's are told apart.
        print: u64,
        /// It is the window's that page opened, and not the page's own.
        popup: bool,
        title: String,
        /// The address of the PDF that is all of it.
        pdf: Option<String>,
        /// The person pressed the keys for it.
        by_hand: bool,
    },
    /// Files a page asks the person for: one, `many`, or all in a `folder`. Only where the program was started with
    /// `--picks`; elsewhere the engine asks by itself.
    Files { page: u32, many: bool, folder: bool },
    /// A name and a password for a site that asks for them itself.
    Login {
        page: u32,
        /// The site's address, or the proxy's host and port.
        host: String,
        realm: String,
        proxy: bool,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "say", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Word {
    /// The engine is up, and what it is.
    Up {
        chromium: String,
        #[serde(default)]
        speaks: u32,
    },
    Window {
        window: String,
        area: Area,
        /// How many of the screen's pixels one of these is there.
        scale: f64,
        visible: bool,
        maximized: bool,
        minimized: bool,
        fullscreen: bool,
        active: bool,
    },
    WindowGone {
        window: String,
    },
    Address {
        page: u32,
        url: String,
    },
    Title {
        page: u32,
        title: String,
    },
    /// Its icon as a PNG, in the frame's bytes; none of them, no icon.
    Icon {
        page: u32,
    },
    /// It set out for another address, which has not answered yet.
    Going {
        page: u32,
        url: String,
    },
    /// The page came, or is read to its end.
    Loading {
        page: u32,
        loading: bool,
    },
    Steps {
        page: u32,
        back: bool,
        forward: bool,
    },
    /// No page came of `url`.
    Failed {
        page: u32,
        url: String,
        code: i32,
        name: String,
    },
    Crashed {
        page: u32,
    },
    /// A page is about to be made: its browser is there, and hears the DevTools protocol.
    Ready {
        page: u32,
    },
    PageGone {
        page: u32,
    },
    /// It is heard, having been silent. When that ends is not said.
    Sounds {
        page: u32,
    },
    /// It is given a picture of what is outside it, by the camera or of the screen, or by neither any more.
    Watches {
        page: u32,
        on: bool,
    },
    /// A message of the DevTools protocol from a page, in the frame's bytes.
    Protocol {
        page: u32,
    },
    /// A page goes to an address that is no web page's.
    Link {
        page: u32,
        url: String,
    },
    /// The same of a window's own page.
    WindowLink {
        window: String,
        url: String,
    },
    /// A page asks for a tab.
    Opens {
        page: u32,
        url: String,
        front: bool,
    },
    /// A page out of sight is to be seen: its site's worker asks for it, once a notification of the site's was pressed.
    Wants {
        page: u32,
    },
    /// The engine was about to open a window of its own on `url`, which no page asked for: a site's notification was pressed
    /// whose page is gone, or the site's worker opens it. An address of Chrome's own is where that has its settings.
    Stray {
        profile: Option<Profile>,
        url: String,
    },
    /// Files let go on a page that had no use for them: where each is.
    Dropped {
        page: u32,
        files: Vec<String>,
    },
    /// The same on a window's own page.
    WindowDropped {
        window: String,
        files: Vec<String>,
    },
    Key {
        page: u32,
        press: Press,
    },
    /// The keyboard came to it: the person pressed into it, most often.
    Keyboard {
        page: u32,
    },
    /// How many of what is looked for a page has, and at which of them it is, the first being 1; 0 where that is not known
    /// yet. More may be said of the same search until it is said `whole`.
    Found {
        page: u32,
        count: u32,
        at: u32,
        whole: bool,
    },
    /// The app's row `row` was chosen in the menu it answered `ask` with.
    Chosen {
        page: u32,
        ask: u64,
        row: i32,
    },
    /// How far a download is, by the file it goes to, which no two of them have at once. Its page may be long gone.
    Fetched {
        path: String,
        received: u64,
        /// Where the site says how much there is.
        total: Option<u64>,
        state: Fetch,
    },
    /// Every page there is, and the windows' own.
    Processes {
        pages: Vec<Runs>,
    },
    /// This is to be on the clipboard, by the page's own hand.
    Copy {
        page: u32,
        text: String,
    },
    Ask {
        ask: u64,
        #[serde(flatten)]
        about: About,
    },
}

/// Reads one frame; none at the other side's end of the socket.
pub fn read(from: &mut impl Read) -> io::Result<Option<(Vec<u8>, Vec<u8>)>> {
    let mut head = [0u8; 8];
    match from.read_exact(&mut head) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(error) => return Err(error),
    }
    let length = |at: usize| {
        let mut bytes = [0u8; 4];
        bytes.copy_from_slice(&head[at..at + 4]);
        u32::from_le_bytes(bytes) as usize
    };
    let (line, bytes) = (length(0), length(4));
    if line > LONGEST || bytes > LONGEST {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "a frame too long",
        ));
    }
    let mut frame = (vec![0u8; line], vec![0u8; bytes]);
    from.read_exact(&mut frame.0)?;
    from.read_exact(&mut frame.1)?;
    Ok(Some(frame))
}

pub fn write(to: &mut impl Write, line: &[u8], bytes: &[u8]) -> io::Result<()> {
    let length = |of: &[u8]| {
        u32::try_from(of.len())
            .map(u32::to_le_bytes)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "a frame too long"))
    };
    let mut frame = Vec::with_capacity(8 + line.len() + bytes.len());
    frame.extend(length(line)?);
    frame.extend(length(bytes)?);
    frame.extend(line);
    frame.extend(bytes);
    to.write_all(&frame)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_frame_comes_out_as_it_went_in() {
        let mut wire = Vec::new();
        write(&mut wire, b"{}", b"\0\x01").unwrap();
        write(&mut wire, b"[1]", b"").unwrap();
        let mut from = wire.as_slice();
        assert_eq!(
            read(&mut from).unwrap(),
            Some((b"{}".to_vec(), b"\0\x01".to_vec()))
        );
        assert_eq!(
            read(&mut from).unwrap(),
            Some((b"[1]".to_vec(), Vec::new()))
        );
        assert_eq!(read(&mut from).unwrap(), None);
    }

    /// Failing, it asks for a higher [`SPEAKS`] and for what it prints to be put here.
    #[test]
    fn what_is_said_has_the_number_it_was_given() {
        let said = include_str!("lib.rs").split("#[cfg(test)]").next().unwrap();
        let code = said
            .lines()
            .map(|line| line.trim())
            .filter(|line| !line.starts_with("//"));
        let mark = code
            .flat_map(str::bytes)
            .fold(0xcbf2_9ce4_8422_2325_u64, |mark, byte| {
                (mark ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
            });
        assert_eq!(
            (SPEAKS, format!("{mark:x}").as_str()),
            (17, "3c59284b1ddd947e")
        );
    }

    /// What is made of it leaves the computer (the app's `engine/usage.rs`): no title, address or name of anything may be in it.
    #[test]
    fn where_the_pages_run_is_said_in_numbers_alone() {
        let word = Word::Processes {
            pages: vec![
                Runs {
                    page: None,
                    processes: vec![7],
                },
                Runs {
                    page: Some(4),
                    processes: vec![9, 12],
                },
            ],
        };
        assert_eq!(
            serde_json::to_string(&word).unwrap(),
            r#"{"say":"processes","pages":[{"page":null,"processes":[7]},{"page":4,"processes":[9,12]}]}"#
        );
    }

    #[test]
    fn a_length_nobody_would_send_is_refused() {
        let mut wire = u32::MAX.to_le_bytes().to_vec();
        wire.extend([0, 0, 0, 0]);
        assert!(read(&mut wire.as_slice()).is_err());
    }

    #[test]
    fn an_answer_says_only_what_it_was_asked() {
        let order = serde_json::from_str(r#"{"do":"answer","ask":7,"yes":true}"#).unwrap();
        let Order::Answer { ask: 7, reply } = order else {
            panic!("{order:?}");
        };
        assert!(reply.yes && reply.rows.is_none());
        let menu = r#"{"do":"answer","ask":8,"rows":[{"own":["Open",3]},{"under":["With",[["Work",4]]]},"line",{"theirs":0}]}"#;
        let Order::Answer { reply, .. } = serde_json::from_str(menu).unwrap() else {
            panic!("no answer");
        };
        assert_eq!(
            reply.rows,
            Some(vec![
                Row::Own("Open".into(), 3),
                Row::Under("With".into(), vec![("Work".into(), 4)]),
                Row::Line,
                Row::Theirs(0)
            ])
        );
    }
}
