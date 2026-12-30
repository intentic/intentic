//! THE PRINT SCREEN KEY (2026-12-27). It takes what every monitor shows at the moment it is pressed, and lays that over the
//! screen, standing still, for the person to say which part of it they want: a frame that lands by itself on what is under the
//! pointer (a part of a page, a tab, a window), or one they draw. Let go, it is on the clipboard, and a small card says so.
//! With Ctrl held it goes into the sandbox on this computer too.
//!
//! That is all of it for whoever wants no more. From the same screen or the card: drawing on it, the whole of a page from its
//! top to its end, a recording with sound, the text on it, a chat about it.
//!
//! The image binds the keys to nops (sway.conf), which places.rs hears. What is drawn is the app's own page
//! (src/capture/), on layers of the compositor's (surface.rs). It is told that something changed, asks for the whole of what
//! it is to draw ([`capture_scene`]), and is shown once it has drawn it ([`capture_drawn`]).

mod clipboard;
mod delivery;
pub(super) mod frame;
mod names;
mod recorder;
pub(in crate::shell) mod surface;
mod targets;

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use gtk::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, WebviewWindow};

use self::delivery::Destination;
use self::frame::{Area, Frame};
use self::recorder::{Recorder, Sound};
use self::surface::{Keys, Spot};
use self::targets::{On, Target};
use super::programs::Rect;
use crate::browser::shots::{self, Pane};
use crate::sway as ipc;

/// The windows over the monitors, by number, the card in the corner, and the recording's few buttons.
const SCREEN: &str = "capture-screen-";
const CARD: &str = "capture-card";
const PILL: &str = "capture-pill";

/// The card and the buttons (src/capture/ draws them so large), without the room for their shadows.
const CARD_SIZE: (i32, i32) = (300, 288);
const PILL_SIZE: (i32, i32) = (216, 44);

/// How far the card is from the corner of the monitor.
const OFF_EDGE: i32 = 24;

/// The window that holds one: with that room, where a window can be clear.
fn with_room((width, height): (i32, i32)) -> (i32, i32) {
    let room = 2 * crate::windows::glass::gutter();
    (width + room, height + room)
}

/* WHAT IS PRESSED. */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Ask {
    /// A part of the screen, for the person to say which.
    Pick,
    /// The same, recorded from then on.
    Record,
    /// The whole of the monitor they are at.
    Screen,
    /// The window or the tab in front.
    Front,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Press {
    ask: Ask,
    /// Into the sandbox on this computer too.
    also: bool,
}

impl Press {
    /// As the image words it: `pick`, `screen sandbox`. Pure.
    pub fn of(words: &str) -> Option<Self> {
        let (ask, also) = match words.split_once(' ') {
            Some((ask, "sandbox")) => (ask, true),
            Some(_) => return None,
            None => (words, false),
        };
        let ask = match ask {
            "pick" => Ask::Pick,
            "record" => Ask::Record,
            "screen" => Ask::Screen,
            "front" => Ask::Front,
            _ => return None,
        };
        Some(Press { ask, also })
    }
}

/* WHAT IS HELD OF IT. */

/// A monitor as it was when the key was pressed.
#[derive(Clone)]
struct Shot {
    /// The screen's name for it.
    monitor: String,
    rect: Rect,
    frame: Arc<Frame>,
    targets: Vec<Target>,
    /// The tab in front whose page goes on past the screen, and where it is seen.
    tall: Option<(u32, Area)>,
    /// The person is at it.
    here: bool,
}

impl Shot {
    fn on(&self) -> On<'_> {
        On {
            rect: self.rect,
            frame: &self.frame,
        }
    }
}

/// What was drawn on a picture, to be gone on with: the page's own words, which nothing here reads.
#[derive(Debug, Clone, Default)]
struct Drawn {
    area: Option<Area>,
    marks: String,
}

/// The screen stands still for the person to choose from.
struct Picking {
    turn: u64,
    shots: Vec<Shot>,
    video: bool,
    also: bool,
    /// A picture taken before, opened again to be drawn on; the picture is a page's from top to end where `whole`.
    again: Option<Drawn>,
    whole: bool,
    /// The recording is about to begin: the screen moves again, and is the person's.
    counting: bool,
}

struct Recording {
    turn: u64,
    recorder: Recorder,
    shot: Shot,
    area: Area,
    also: bool,
    sound: Sound,
}

/// How far a picture is into a sandbox.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(tag = "is", rename_all = "lowercase")]
enum Sent {
    #[default]
    No,
    Going,
    Waking,
    There {
        path: String,
    },
    Failed {
        why: String,
    },
}

/// How far the reading of its text is.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(tag = "is", rename_all = "lowercase")]
enum Text {
    #[default]
    No,
    Going,
    Copied,
    /// There is none on it.
    Empty,
    Failed {
        why: String,
    },
    /// The sandbox has nothing to read with.
    Unable,
}

#[derive(Clone)]
struct Video {
    file: PathBuf,
    seconds: u64,
    bytes: u64,
}

/// The last picture or recording, for as long as its card is up.
#[derive(Clone)]
struct Taken {
    turn: u64,
    name: String,
    shot: Shot,
    whole: bool,
    /// All of a page was asked for, and the page gave none: it is what was seen of it.
    partly: bool,
    /// A recording that broke off, of which there is nothing to play.
    lost: bool,
    drawn: Drawn,
    png: Arc<Vec<u8>>,
    size: (u32, u32),
    video: Option<Video>,
    to: Option<Destination>,
    sent: Sent,
    text: Text,
    saved: Option<PathBuf>,
    /// Why the clipboard does not have it.
    failed: Option<String>,
}

#[derive(Default)]
struct Held {
    turns: u64,
    /// The screen is being taken: a second press on the way is the same one.
    taking: bool,
    picking: Option<Picking>,
    recording: Option<Recording>,
    taken: Option<Taken>,
    /// The person's sandboxes on this computer, the one it goes to first, as last read.
    sandboxes: Vec<Destination>,
    kept: Option<Kept>,
}

static HELD: Mutex<Option<Held>> = Mutex::new(None);

fn lock() -> MutexGuard<'static, Option<Held>> {
    HELD.lock().unwrap_or_else(PoisonError::into_inner)
}

fn with<T>(work: impl FnOnce(&mut Held) -> T) -> T {
    work(lock().get_or_insert_with(Held::default))
}

/// What the person chose, for the next time.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Kept {
    sandbox: Option<String>,
    sound: Sound,
}

const KEPT: &str = "capture.json";

fn kept(app: &AppHandle) -> Kept {
    if let Some(kept) = with(|held| held.kept.clone()) {
        return kept;
    }
    let folder = app.path().app_config_dir().ok();
    let kept: Kept = folder
        .and_then(|folder| std::fs::read_to_string(folder.join(KEPT)).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    with(|held| held.kept = Some(kept.clone()));
    kept
}

fn keep(app: &AppHandle, change: impl FnOnce(&mut Kept)) {
    let before = kept(app);
    let mut now = before.clone();
    change(&mut now);
    if now == before {
        return;
    }
    with(|held| held.kept = Some(now.clone()));
    if let Ok(folder) = app.path().app_config_dir() {
        crate::state::write_json(&folder.join(KEPT), &now);
    }
}

/* THE PRESS. */

/// Off the caller's thread, which hears everything else the screen does.
pub fn pressed(app: &AppHandle, press: Press) {
    let app = app.clone();
    std::thread::spawn(move || heard(&app, press));
}

/// What a press is while something of it is already going on.
enum Now {
    /// It ends the recording, whichever of the keys it was.
    Stop,
    /// The recording that was about to begin does not.
    Leave,
    /// Once more, it is the whole monitor.
    Whole(Box<Shot>, bool),
    /// The key that records: what is being chosen is recorded.
    Record,
    /// The first press is still being answered.
    Wait,
    Take,
}

fn heard(app: &AppHandle, press: Press) {
    let now = with(|held| {
        if held.recording.is_some() {
            return Now::Stop;
        }
        if held.taking {
            return Now::Wait;
        }
        if let Some(picking) = &mut held.picking {
            let is_still = !picking.counting && !picking.video && picking.again.is_none();
            if is_still && press.ask == Ask::Record {
                picking.video = true;
                picking.also |= press.also;
                return Now::Record;
            }
            let here = picking.shots.iter().find(|shot| shot.here);
            return match here {
                Some(shot) if is_still => {
                    Now::Whole(Box::new(shot.clone()), picking.also || press.also)
                }
                _ => Now::Leave,
            };
        }
        held.taking = true;
        Now::Take
    });
    match now {
        Now::Stop => stop(app, true),
        Now::Leave => {
            leave(app);
        }
        Now::Wait => {}
        Now::Record => tell_screens(app),
        Now::Whole(shot, also) => {
            leave(app);
            let area = shot.frame.all();
            finish(app, *shot, false, Drawn::default(), area, None, also);
        }
        Now::Take => {
            let taken = take_the_screen(app, press);
            with(|held| held.taking = false);
            if let Err(why) = taken {
                eprintln!("intentic: no screenshot: {why}");
            }
        }
    }
}

struct Monitor {
    name: String,
    rect: Rect,
    here: bool,
}

/// The monitors that are on. Pure.
fn monitors(outputs: &Value) -> Vec<Monitor> {
    let on = outputs.as_array().into_iter().flatten();
    on.filter(|output| output["active"] == true && output["dpms"] != false)
        .filter_map(|output| {
            Some(Monitor {
                name: output["name"].as_str()?.to_string(),
                rect: Rect::of(output)?,
                here: output["focused"] == true,
            })
        })
        .collect()
}

/// What monitor `name` shows, in its own pixels.
fn shoot(name: &str) -> Option<Frame> {
    let taken = std::process::Command::new("grim")
        .args(["-t", "ppm", "-o", name, "-"])
        .stderr(Stdio::null())
        .output()
        .ok()?;
    taken
        .status
        .success()
        .then(|| Frame::of_ppm(taken.stdout))?
}

/// The card of the picture before is on none after it: gone from the screen, as the screen itself knows it, before that is
/// taken.
fn without_the_card(app: &AppHandle) {
    if with(|held| held.taken.take()).is_none() {
        return;
    }
    let (say, gone) = std::sync::mpsc::channel();
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        put_down(&handle, CARD);
        if let Some(screen) = gtk::gdk::Display::default() {
            screen.sync();
        }
        let _ = say.send(());
    });
    let _ = gone.recv_timeout(Duration::from_millis(200));
}

fn take_the_screen(app: &AppHandle, press: Press) -> Result<(), String> {
    without_the_card(app);
    let outputs = ipc::request(ipc::GET_OUTPUTS, "").map_err(|error| error.to_string())?;
    let mut monitors = monitors(&outputs);
    if matches!(press.ask, Ask::Screen | Ask::Front) {
        monitors.retain(|monitor| monitor.here);
    }
    // All of them at once, before anything else: what counts is what was there as the key went down.
    let frames: Vec<Option<Frame>> = std::thread::scope(|scope| {
        let each = monitors
            .iter()
            .map(|monitor| scope.spawn(|| shoot(&monitor.name)));
        let running: Vec<_> = each.collect();
        let done = running.into_iter().map(|one| one.join().ok().flatten());
        done.collect()
    });
    let tree = ipc::tree().map_err(|error| error.to_string())?;
    let strips = super::places::strips_now();
    let mut panes: Vec<(Rect, Pane)> = Vec::new();
    for (label, _, rect) in &strips {
        let of = shots::panes(app, label, rect.width as f64);
        panes.extend(of.into_iter().map(|pane| (*rect, pane)));
    }
    let windows: Vec<i64> = strips.iter().map(|(_, window, _)| *window).collect();
    let mut shots: Vec<Shot> = monitors
        .into_iter()
        .zip(frames)
        .filter_map(|(monitor, frame)| {
            let frame = Arc::new(frame?);
            let on = On {
                rect: monitor.rect,
                frame: &frame,
            };
            Some(Shot {
                targets: targets::all(on, &tree, &windows, &panes),
                monitor: monitor.name,
                rect: monitor.rect,
                here: monitor.here,
                tall: None,
                frame,
            })
        })
        .collect();
    if !shots.iter().any(|shot| shot.here) {
        shots.first_mut().ok_or("Nothing is on the screen.")?.here = true;
    }
    let is_chosen = matches!(press.ask, Ask::Pick | Ask::Record) && surface::has_layers();
    if is_chosen {
        pick(app, shots, panes, press);
        return Ok(());
    }
    let shot = shots
        .into_iter()
        .find(|shot| shot.here)
        .ok_or("Nothing is on the screen.")?;
    let area = match press.ask {
        Ask::Front => {
            let tab = crate::browser::screen::front(app).map(|(_, tab)| tab);
            let tab = panes.iter().find(|(_, pane)| Some(pane.tab) == tab);
            targets::front(shot.on(), &tree, &windows, tab)
        }
        _ => shot.frame.all(),
    };
    let app = app.clone();
    read_sandboxes(&app);
    finish(&app, shot, false, Drawn::default(), area, None, press.also);
    Ok(())
}

/* CHOOSING. */

fn next_turn(held: &mut Held) -> u64 {
    held.turns += 1;
    held.turns
}

fn pick(app: &AppHandle, shots: Vec<Shot>, panes: Vec<(Rect, Pane)>, press: Press) {
    let turn = with(|held| {
        let turn = next_turn(held);
        held.picking = Some(Picking {
            turn,
            shots: shots.clone(),
            video: press.ask == Ask::Record,
            also: press.also,
            again: None,
            whole: false,
            counting: false,
        });
        turn
    });
    put_up_the_screens(app, &shots);
    // What takes longer to know is told as it comes: the frame lands on tabs and windows until then.
    let handle = app.clone();
    std::thread::spawn(move || {
        if read_sandboxes(&handle) {
            tell_screens(&handle);
        }
    });
    for (strip, pane) in panes {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let Some(parts) = shots::parts(&app, pane.tab).await else {
                return;
            };
            let on = with(|held| {
                let picking = held
                    .picking
                    .as_mut()
                    .filter(|picking| picking.turn == turn)?;
                let is_on =
                    |shot: &&mut Shot| shot.rect.has((strip.x as f64 + 1.0, strip.y as f64 + 1.0));
                let (nth, shot) = picking
                    .shots
                    .iter_mut()
                    .enumerate()
                    .find(|(_, shot)| is_on(shot))?;
                let found = targets::parts(shot.on(), strip, &pane, &parts);
                shot.targets.extend(found);
                if parts.tall && shot.tall.is_none() {
                    shot.tall = targets::tab(shot.on(), strip, &pane).map(|area| (pane.tab, area));
                }
                Some(nth)
            });
            if let Some(nth) = on {
                tell(&app, &format!("{SCREEN}{nth}"));
            }
        });
    }
}

fn put_up_the_screens(app: &AppHandle, shots: &[Shot]) {
    for (nth, shot) in shots.iter().enumerate() {
        let keys = if shot.here { Keys::All } else { Keys::None };
        put_up(app, format!("{SCREEN}{nth}"), shot.rect, Spot::Cover, keys);
    }
}

/// Reads which sandboxes on this computer it can go to. Whether that is other than was known.
fn read_sandboxes(app: &AppHandle) -> bool {
    let now = delivery::destinations(app, kept(app).sandbox.as_deref());
    with(|held| std::mem::replace(&mut held.sandboxes, now.clone()) != now)
}

/// The screen is the person's again, with nothing taken.
fn leave(app: &AppHandle) -> Option<Picking> {
    let picking = with(|held| held.picking.take())?;
    for nth in 0..picking.shots.len() {
        put_down(app, &format!("{SCREEN}{nth}"));
    }
    Some(picking)
}

/// The monitor window `label` is over.
fn nth_of(label: &str) -> Option<usize> {
    label.strip_prefix(SCREEN)?.parse().ok()
}

/// Leaves, with the shot of the monitor `window` is over.
fn chosen(app: &AppHandle, window: &WebviewWindow) -> Result<(Picking, Shot), String> {
    let nth = nth_of(window.label()).ok_or("That window has no monitor.")?;
    let picking = leave(app).ok_or("Nothing is being chosen.")?;
    let shot = picking.shots.get(nth).cloned();
    Ok((picking, shot.ok_or("That monitor is gone.")?))
}

/* TAKEN. */

/// `area` of `shot` is the picture, or `png` where the page drew on it: on the clipboard, with its card up, and on its way into
/// the sandbox where it is to go there too. Blocks for as long as packing it takes.
fn finish(
    app: &AppHandle,
    shot: Shot,
    whole: bool,
    drawn: Drawn,
    area: Area,
    png: Option<Vec<u8>>,
    also: bool,
) {
    let area = shot.frame.within(area).unwrap_or(shot.frame.all());
    let packed = match png {
        Some(png) => Ok(png),
        None => shot
            .frame
            .cut(area)
            .ok_or_else(|| "There is nothing there.".to_string())
            .and_then(|part| part.png()),
    };
    let png = match packed {
        Ok(png) => png,
        Err(why) => return eprintln!("intentic: no screenshot: {why}"),
    };
    let failed = clipboard::picture(&png).err();
    let drawn = Drawn {
        area: Some(area),
        ..drawn
    };
    let rect = shot.rect;
    with(|held| {
        let turn = next_turn(held);
        held.taken = Some(Taken {
            turn,
            name: names::moment(),
            size: (area.width, area.height),
            shot,
            whole,
            drawn,
            png: Arc::new(png),
            video: None,
            to: held.sandboxes.first().cloned(),
            sent: Sent::No,
            text: Text::No,
            saved: None,
            failed,
            partly: false,
            lost: false,
        });
    });
    put_up(
        app,
        CARD.into(),
        rect,
        Spot::Corner(OFF_EDGE - crate::windows::glass::gutter()),
        Keys::None,
    );
    if also {
        send(app);
    }
}

/// Changes what is held of the picture of `turn`, and tells the card; nothing where another took its place.
fn change(app: &AppHandle, turn: u64, work: impl FnOnce(&mut Taken)) {
    let is_it = with(|held| {
        let taken = held.taken.as_mut().filter(|taken| taken.turn == turn);
        taken.map(work).is_some()
    });
    if is_it {
        tell(app, CARD);
    }
}

fn taken() -> Option<Taken> {
    with(|held| held.taken.clone())
}

/// Into the sandbox on this computer.
fn send(app: &AppHandle) {
    let Some(taken) = taken() else {
        return;
    };
    let turn = taken.turn;
    let Some(to) = taken.to else {
        return change(app, turn, |taken| {
            taken.sent = Sent::Failed { why: String::new() };
        });
    };
    change(app, turn, |taken| taken.sent = Sent::Going);
    let app = app.clone();
    std::thread::spawn(move || {
        let waking = || change(&app, turn, |taken| taken.sent = Sent::Waking);
        let put = match &taken.video {
            Some(video) => delivery::put(
                &to.slug,
                &format!("{}.webm", taken.name),
                || std::fs::File::open(&video.file),
                waking,
            ),
            None => delivery::put(
                &to.slug,
                &format!("{}.png", taken.name),
                || Ok(std::io::Cursor::new(taken.png.as_slice())),
                waking,
            ),
        };
        let sent = match put {
            Ok(path) => Sent::There { path },
            Err(why) => {
                eprintln!("intentic: a screenshot did not go into {}: {why}", to.slug);
                Sent::Failed { why }
            }
        };
        change(&app, turn, |taken| taken.sent = sent);
    });
}

fn downloads(app: &AppHandle) -> Result<PathBuf, String> {
    let paths = app.path();
    let folder = paths
        .download_dir()
        .or_else(|_| paths.home_dir().map(|home| home.join("Downloads")))
        .map_err(|error| error.to_string())?;
    std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    Ok(folder)
}

/// Kept among the person's downloads, once.
fn save(app: &AppHandle, taken: &Taken) -> Result<PathBuf, String> {
    if let Some(saved) = &taken.saved {
        return Ok(saved.clone());
    }
    let stem = format!("Screenshot-{}", taken.name);
    let path = names::free(&downloads(app)?, &stem, "png", Path::exists);
    std::fs::write(&path, taken.png.as_slice()).map_err(|error| error.to_string())?;
    change(app, taken.turn, |taken| taken.saved = Some(path.clone()));
    Ok(path)
}

/// Its file, for as long as this session lasts: what is handed to a chat is read from a file.
fn file_of(taken: &Taken) -> Result<PathBuf, String> {
    if let Some(video) = &taken.video {
        return Ok(video.file.clone());
    }
    if let Some(saved) = &taken.saved {
        return Ok(saved.clone());
    }
    let folder = std::env::var_os("XDG_RUNTIME_DIR")
        .map(PathBuf::from)
        .ok_or("There is nowhere to keep it.")?
        .join("intentic-capture");
    let made = std::fs::create_dir_all(&folder);
    // Only the last one handed over is still read by anybody.
    for old in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
        let _ = std::fs::remove_file(old.path());
    }
    let path = folder.join(format!("Screenshot-{}.png", taken.name));
    made.and_then(|()| std::fs::write(&path, taken.png.as_slice()))
        .map_err(|error| error.to_string())?;
    Ok(path)
}

/// A new chat with it, in the sandbox on this computer. Nothing is sent: what to ask is the person's to write.
fn chat(app: &AppHandle, taken: &Taken) -> Result<(), String> {
    let to = taken.to.as_ref().ok_or("There is no sandbox to ask in.")?;
    let query = crate::local::handed(app, &file_of(taken)?)
        .map_err(|_| "The file could not be handed over.".to_string())?;
    crate::browser::screen::show_sandbox(app, &format!("/s/{}?{query}", to.id));
    Ok(())
}

fn read_text(app: &AppHandle, taken: Taken) {
    let turn = taken.turn;
    let Some(to) = taken.to else {
        return;
    };
    change(app, turn, |taken| taken.text = Text::Going);
    let read = delivery::read(&to.slug, &taken.png, || {});
    let text = match read {
        Ok(Some(text)) if text.is_empty() => Text::Empty,
        Ok(Some(text)) => match clipboard::text(&text) {
            Ok(()) => Text::Copied,
            Err(why) => Text::Failed { why },
        },
        Ok(None) => Text::Unable,
        Err(why) => Text::Failed { why },
    };
    change(app, turn, |taken| taken.text = text);
}

/// The picture back over its monitor, to be cut or drawn on again.
fn again(app: &AppHandle) {
    let shot = with(|held| {
        let taken = held.taken.take().filter(|taken| taken.video.is_none())?;
        let shot = Shot {
            here: true,
            ..taken.shot
        };
        let turn = next_turn(held);
        held.picking = Some(Picking {
            turn,
            shots: vec![shot.clone()],
            video: false,
            also: matches!(taken.sent, Sent::There { .. }),
            again: Some(taken.drawn),
            whole: taken.whole,
            counting: false,
        });
        Some(shot)
    });
    if let Some(shot) = shot {
        put_down(app, CARD);
        put_up_the_screens(app, &[shot]);
    }
}

/* A RECORDING. */

/// Room between what is recorded and the buttons.
const APART: i64 = 10;

/// Where the buttons go, from the monitor's corner: under what is recorded, over it, or beside it, wherever there is room, so
/// they are not on the recording. None where all of the monitor is. Pure.
fn beside(part: Rect, on: Rect, (width, height): (i32, i32)) -> Option<(i32, i32)> {
    let (width, height) = (i64::from(width), i64::from(height));
    let (x, y) = (part.x - on.x, part.y - on.y);
    let middle = (x + (part.width - width) / 2).clamp(0, (on.width - width).max(0));
    let level = (y + (part.height - height) / 2).clamp(0, (on.height - height).max(0));
    let spots = [
        (middle, y + part.height + APART),
        (middle, y - height - APART),
        (x + part.width + APART, level),
        (x - width - APART, level),
    ];
    let is_free = |(x, y): &(i64, i64)| {
        *x >= 0 && *y >= 0 && x + width <= on.width && y + height <= on.height
    };
    let (x, y) = spots.into_iter().find(is_free)?;
    Some((i32::try_from(x).ok()?, i32::try_from(y).ok()?))
}

fn record(
    app: &AppHandle,
    mut shot: Shot,
    area: Area,
    also: bool,
    sound: Sound,
) -> Result<(), String> {
    let area = shot.frame.within(area).ok_or("There is nothing there.")?;
    let part = shot.on().rect_of(area);
    let folder = app
        .path()
        .app_cache_dir()
        .map_err(|error| error.to_string())?;
    std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    let file = folder.join("recording.webm");
    let pixels = u64::from(area.width) * u64::from(area.height);
    // The screen it was chosen on is gone from the monitor by the first frame.
    std::thread::sleep(Duration::from_millis(60));
    let frames = recorder::frames(pixels);
    let pill = app.clone();
    let recorder = Recorder::start(&shot.monitor, part, sound, frames, file, move || {
        tell(&pill, PILL);
    })?;
    let end = recorder.end();
    // Its picture is of how it begins, which is not how the screen was before the count.
    let began = shoot(&shot.monitor).filter(|began| began.all() == shot.frame.all());
    if let Some(began) = began {
        shot.frame = Arc::new(began);
    }
    let on = shot.rect;
    let turn = with(|held| {
        let turn = next_turn(held);
        held.recording = Some(Recording {
            turn,
            recorder,
            shot,
            area,
            also,
            sound,
        });
        turn
    });
    let _ = app.run_on_main_thread(move || surface::outline(part, on, (0.87, 0.31, 0.27)));
    if let Some((x, y)) = beside(part, on, with_room(PILL_SIZE)) {
        put_up(app, PILL.into(), on, Spot::At(x, y), Keys::None);
    }
    // One that ends by itself, on a full disk say, is not left looking as if it went on.
    let app = app.clone();
    std::thread::spawn(move || {
        end.comes(None);
        let is_on = with(|held| held.recording.as_ref().is_some_and(|one| one.turn == turn));
        if is_on {
            stop(&app, true);
        }
    });
    Ok(())
}

/// Ends the recording: kept, it is a file among the downloads, on the clipboard. Blocks for a moment.
fn stop(app: &AppHandle, keeps: bool) {
    let Some(recording) = with(|held| held.recording.take()) else {
        return;
    };
    put_down(app, PILL);
    let _ = app.run_on_main_thread(surface::clear_outline);
    if !keeps {
        return recording.recorder.throw_away();
    }
    if let Err(why) = stopped(app, recording) {
        eprintln!("intentic: no recording: {why}");
    }
}

fn stopped(app: &AppHandle, recording: Recording) -> Result<(), String> {
    let Recording {
        recorder,
        shot,
        area,
        also,
        ..
    } = recording;
    let seconds = recorder.lasted().unwrap_or_default().as_secs();
    let name = names::moment();
    let kept = recorder.stop().and_then(|made| {
        let file = names::free(
            &downloads(app)?,
            &format!("Recording-{name}"),
            "webm",
            Path::exists,
        );
        if std::fs::rename(&made, &file).is_err() {
            // The two are not on one disk.
            std::fs::copy(&made, &file).map_err(|error| error.to_string())?;
            let _ = std::fs::remove_file(&made);
        }
        Ok(file)
    });
    if let Err(why) = &kept {
        eprintln!("intentic: a recording was lost: {why}");
    }
    let kept = kept.ok();
    let lost = kept.is_none();
    let failed = kept.as_deref().and_then(|file| clipboard::file(file).err());
    let first = shot.frame.cut(area).ok_or("There is nothing there.")?;
    let png = first.png()?;
    let rect = shot.rect;
    with(|held| {
        let turn = next_turn(held);
        held.taken = Some(Taken {
            turn,
            name,
            size: (area.width, area.height),
            shot,
            whole: false,
            drawn: Drawn::default(),
            png: Arc::new(png),
            video: kept.clone().map(|file| Video {
                bytes: std::fs::metadata(&file).map_or(0, |file| file.len()),
                file,
                seconds,
            }),
            to: held.sandboxes.first().filter(|_| !lost).cloned(),
            sent: Sent::No,
            text: Text::No,
            lost,
            saved: kept,
            failed,
            partly: false,
        });
    });
    put_up(
        app,
        CARD.into(),
        rect,
        Spot::Corner(OFF_EDGE - crate::windows::glass::gutter()),
        Keys::None,
    );
    if also && !lost {
        send(app);
    }
    Ok(())
}

/* ITS WINDOWS. */

/// Puts the window `label` where it goes, built if there is none. It is shown when it says it has drawn itself.
fn put_up(app: &AppHandle, label: String, on: Rect, spot: Spot, keys: Keys) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let window = match handle.get_webview_window(&label) {
            Some(window) => window,
            None => match build(&handle, &label) {
                Ok(window) => window,
                Err(why) => return eprintln!("intentic: no window for a screenshot: {why}"),
            },
        };
        // The last count was looked through (`capture_counts`).
        let _ = window.set_ignore_cursor_events(false);
        crate::windows::glass::wear(&window);
        if let Some(gtk) = surface::of(&window) {
            let own = match label.as_str() {
                CARD => Some(with_room(CARD_SIZE)),
                PILL => Some(with_room(PILL_SIZE)),
                _ => None,
            };
            if let Some((width, height)) = own {
                gtk.set_size_request(width, height);
            }
            surface::lay(&gtk, on, spot, keys);
            surface::fit(&gtk, own.unwrap_or((on.width as i32, on.height as i32)));
        }
        let _ = window.eval(CHANGED);
    });
}

/// How long after a tab strip is up the first window is built: after what the person came to see, not against it.
const WARM_AFTER: Duration = Duration::from_secs(2);

/// A tab strip is up. The screen is built, hidden, so that the first press finds it as quick as every other.
pub fn warm(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(WARM_AFTER).await;
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let label = format!("{SCREEN}0");
            if !surface::has_layers() || handle.get_webview_window(&label).is_some() {
                return;
            }
            if let Err(why) = build(&handle, &label) {
                eprintln!("intentic: no window for screenshots yet: {why}");
            }
        });
    });
}

/// Kept from then on, so that its page is on the screen at once the next time. All of them are drawn in the process of the
/// first, or of a tab strip where WebKit draws that: one of its own took up to three seconds to start on a busy PC, and
/// outlived its window.
fn build(app: &AppHandle, label: &str) -> Result<WebviewWindow, String> {
    let drawn = "window.__INTENTIC_CAPTURE__ = true;";
    let strips = crate::browser::screen::all().into_iter();
    let beside = std::iter::once(format!("{SCREEN}0"))
        .chain(strips.map(|(label, ..)| label))
        .find_map(|label| app.get_webview(&label));
    let window = crate::windows::glass::build(app, label, "Screenshot", drawn, beside.as_ref())?;
    if let Some(gtk) = surface::of(&window) {
        surface::raise(&gtk);
        surface::on_screen(&gtk, under_the_pointer);
    }
    Ok(window)
}

/// Has sway look again at what is under the pointer. It does so by itself as a window comes up, but before there is anything
/// to see of it (sway 1.12): a pointer that stood still was on the page behind it until it moved, and a drag begun there was
/// that page's.
fn under_the_pointer() {
    std::thread::spawn(|| {
        if let Err(error) = ipc::command("seat - cursor move 0 0") {
            eprintln!("intentic: the pointer may have to move first for a screenshot: {error}");
        }
    });
}

/// Told to a page as something of its scene changed.
const CHANGED: &str = "window.dispatchEvent(new Event('intentic-capture'));";

fn tell(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.eval(CHANGED);
    }
}

fn tell_screens(app: &AppHandle) {
    let count = with(|held| {
        held.picking
            .as_ref()
            .map_or(0, |picking| picking.shots.len())
    });
    for nth in 0..count {
        tell(app, &format!("{SCREEN}{nth}"));
    }
}

fn put_down(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.hide();
        // It lets go of what it drew.
        let _ = window.eval(CHANGED);
    }
}

/* WHAT THE PAGE ASKS. */

fn scene_of(app: &AppHandle, label: &str) -> Value {
    if let Some(nth) = nth_of(label) {
        return screen_scene(app, nth);
    }
    match label {
        CARD => card_scene(),
        PILL => with(|held| {
            held.recording.as_ref().map_or(Value::Null, |recording| {
                json!({
                    "is": "recording",
                    "turn": recording.turn,
                    "seconds": recording.recorder.lasted().map(|lasted| lasted.as_secs_f64()),
                    "sound": recording.sound,
                })
            })
        }),
        _ => Value::Null,
    }
}

fn screen_scene(app: &AppHandle, nth: usize) -> Value {
    let sound = kept(app).sound;
    with(|held| {
        let Some(picking) = &held.picking else {
            return Value::Null;
        };
        let Some(shot) = picking.shots.get(nth) else {
            return Value::Null;
        };
        json!({
            "is": "screen",
            "turn": picking.turn,
            "size": [shot.rect.width, shot.rect.height],
            "pixels": [shot.frame.width, shot.frame.height],
            "targets": shot.targets,
            "tall": shot.tall.is_some(),
            "here": shot.here,
            "video": picking.video,
            "also": picking.also,
            "sound": sound,
            "sandboxes": held.sandboxes,
            "whole": picking.whole,
            "again": picking.again.as_ref().map(|again| json!({ "area": again.area, "marks": again.marks })),
        })
    })
}

fn card_scene() -> Value {
    let Some(taken) = taken() else {
        return Value::Null;
    };
    json!({
        "is": "card",
        "turn": taken.turn,
        "size": [taken.size.0, taken.size.1],
        "video": taken.video.as_ref().map(|video| json!({ "seconds": video.seconds, "bytes": video.bytes })),
        "to": taken.to,
        "sent": taken.sent,
        "text": taken.text,
        "saved": taken.saved.is_some(),
        "failed": taken.failed,
        "partly": taken.partly,
        "lost": taken.lost,
    })
}

/// The whole of what the window is to draw now; null where that is nothing.
#[tauri::command]
pub fn capture_scene(app: AppHandle, window: WebviewWindow) -> Value {
    scene_of(&app, window.label())
}

/// Its picture: a screen's pixels, four bytes each, and the card's as a PNG.
#[tauri::command]
pub async fn capture_picture(window: WebviewWindow) -> Result<tauri::ipc::Response, String> {
    let label = window.label().to_string();
    if label == CARD {
        let taken = taken().ok_or("There is no picture.")?;
        return Ok(tauri::ipc::Response::new(taken.png.to_vec()));
    }
    let frame = nth_of(&label)
        .and_then(|nth| {
            with(|held| {
                let shot = held.picking.as_ref()?.shots.get(nth)?;
                Some(shot.frame.clone())
            })
        })
        .ok_or("There is no picture.")?;
    blocking(move || Ok(tauri::ipc::Response::new(frame.rgba()))).await
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

/// The page has drawn its scene of `turn`: it is shown, if that is still what there is.
#[tauri::command]
pub fn capture_drawn(app: AppHandle, window: WebviewWindow, turn: u64) {
    if scene_of(&app, window.label())["turn"].as_u64() != Some(turn) {
        return;
    }
    let _ = window.show();
    if nth_of(window.label()).is_some() {
        // The compositor hands the keyboard to the window, and GTK to whichever widget in it has asked.
        let _ = window.with_webview(|page| page.inner().grab_focus());
    }
}

#[tauri::command]
pub async fn capture_leave(app: AppHandle) -> Result<(), String> {
    leave(&app);
    Ok(())
}

/// A picture or a recording, into a sandbox too or not: one answer for every monitor's screen.
#[tauri::command]
pub fn capture_set(app: AppHandle, video: Option<bool>, also: Option<bool>) {
    with(|held| {
        if let Some(picking) = &mut held.picking {
            picking.video = video.unwrap_or(picking.video);
            picking.also = also.unwrap_or(picking.also);
        }
    });
    tell_screens(&app);
}

/// What is heard on recordings, and which sandbox it all goes to, from now on.
#[tauri::command]
pub async fn capture_choose(
    app: AppHandle,
    sound: Option<Sound>,
    sandbox: Option<String>,
) -> Result<(), String> {
    keep(&app, |kept| {
        kept.sound = sound.unwrap_or(kept.sound);
        if sandbox.is_some() {
            kept.sandbox = sandbox.clone();
        }
    });
    if let Some(id) = sandbox {
        with(|held| held.sandboxes.sort_by_key(|there| there.id != id));
    }
    tell_screens(&app);
    Ok(())
}

/// The part the person chose, as it was.
#[tauri::command]
pub async fn capture_take(
    app: AppHandle,
    window: WebviewWindow,
    area: Area,
    also: bool,
) -> Result<(), String> {
    let (picking, shot) = chosen(&app, &window)?;
    blocking(move || {
        finish(
            &app,
            shot,
            picking.whole,
            Drawn::default(),
            area,
            None,
            also,
        );
        Ok(())
    })
    .await
}

/// What the page drew on it, before the picture of that is handed over ([`capture_keep`]).
#[tauri::command]
pub fn capture_marks(area: Area, marks: String, also: bool) {
    with(|held| {
        if let Some(picking) = &mut held.picking {
            picking.also = also;
            picking.again = Some(Drawn {
                area: Some(area),
                marks,
            });
        }
    });
}

/// The picture as the page drew on it, a PNG.
#[tauri::command]
pub async fn capture_keep(
    app: AppHandle,
    window: WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(png) = request.body() else {
        return Err("That is no picture.".into());
    };
    let png = png.clone();
    if !png.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("That is no picture.".into());
    }
    let (mut picking, shot) = chosen(&app, &window)?;
    let drawn = picking.again.take().unwrap_or_default();
    let area = drawn.area.unwrap_or(shot.frame.all());
    blocking(move || {
        finish(
            &app,
            shot,
            picking.whole,
            drawn,
            area,
            Some(png),
            picking.also,
        );
        Ok(())
    })
    .await
}

/// The whole page of the tab in front there, from its top to its end. The screen stays still over it while it is drawn.
#[tauri::command]
pub async fn capture_page(app: AppHandle, window: WebviewWindow, also: bool) -> Result<(), String> {
    // First off the screen: a page that is covered is not drawn, and gives no picture.
    let (_, shot) = chosen(&app, &window)?;
    let (tab, seen) = shot.tall.ok_or("There is no page there.")?;
    let given = shots::whole(&app, tab).await;
    blocking(move || {
        let frame =
            given.and_then(|png| Frame::of_png(&png).ok_or("The page gave no picture.".into()));
        let frame = match frame {
            Ok(frame) => frame,
            Err(why) => {
                eprintln!("intentic: no picture of a whole page: {why}");
                finish(&app, shot, false, Drawn::default(), seen, None, also);
                if let Some(taken) = taken() {
                    change(&app, taken.turn, |taken| taken.partly = true);
                }
                return Ok(());
            }
        };
        let shot = Shot {
            frame: Arc::new(frame),
            targets: Vec::new(),
            tall: None,
            ..shot
        };
        let area = shot.frame.all();
        finish(&app, shot, true, Drawn::default(), area, None, also);
        Ok(())
    })
    .await
}

/// The recording is about to begin: the person has the screen back meanwhile, under the count.
#[tauri::command]
pub fn capture_counts(app: AppHandle, window: WebviewWindow) {
    let others = with(|held| {
        let picking = held.picking.as_mut()?;
        picking.counting = true;
        Some(picking.shots.len())
    });
    for nth in 0..others.unwrap_or(0) {
        let label = format!("{SCREEN}{nth}");
        if label != window.label() {
            put_down(&app, &label);
        }
    }
    let _ = window.set_ignore_cursor_events(true);
    let _ = app.run_on_main_thread(move || {
        if let Some(gtk) = surface::of(&window) {
            surface::hush(&gtk);
        }
    });
}

#[tauri::command]
pub async fn capture_record(
    app: AppHandle,
    window: WebviewWindow,
    area: Area,
    also: bool,
    sound: Sound,
) -> Result<(), String> {
    let (_, shot) = chosen(&app, &window)?;
    let _ = window.set_ignore_cursor_events(false);
    blocking(move || record(&app, shot, area, also, sound)).await
}

#[tauri::command]
pub async fn capture_stop(app: AppHandle, keeps: bool) -> Result<(), String> {
    blocking(move || {
        stop(&app, keeps);
        Ok(())
    })
    .await
}

/// A colour under the magnifier.
#[tauri::command]
pub async fn capture_colour(colour: String) -> Result<(), String> {
    let is_one = colour.len() == 7
        && colour.starts_with('#')
        && colour[1..].bytes().all(|byte| byte.is_ascii_hexdigit());
    if !is_one {
        return Err("That is no colour.".into());
    }
    blocking(move || clipboard::text(&colour)).await
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Act {
    Edit,
    Send,
    Chat,
    Save,
    /// The recording, in a tab.
    Open,
    Text,
    Close,
}

/// A press on the card.
#[tauri::command]
pub async fn capture_act(app: AppHandle, act: Act) -> Result<(), String> {
    blocking(move || {
        let Some(taken) = taken() else {
            return Ok(());
        };
        let closes = |app: &AppHandle| {
            with(|held| held.taken = None);
            put_down(app, CARD);
        };
        match act {
            Act::Edit => again(&app),
            Act::Send => send(&app),
            Act::Save => {
                save(&app, &taken)?;
            }
            Act::Text => read_text(&app, taken),
            Act::Chat => {
                chat(&app, &taken)?;
                closes(&app);
            }
            Act::Open => {
                let file = save(&app, &taken)?;
                crate::seams::browser().opens(&app, file);
                closes(&app);
            }
            Act::Close => closes(&app),
        }
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: i64, y: i64, width: i64, height: i64) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn every_key_the_image_binds_is_one_this_answers() {
        let conf =
            include_str!("../../../../../_hosts/os/image/desktop/usr/lib/os/desktop/sway.conf");
        let bound: Vec<&str> = conf
            .lines()
            .filter(|line| line.starts_with("bindsym"))
            .filter_map(|line| line.split_once("nop intentic-capture "))
            .map(|(_, words)| words)
            .collect();
        assert!(bound.len() >= 8, "{bound:?}");
        for words in bound {
            assert!(Press::of(words).is_some(), "{words}");
        }
        for bad in ["", "pick up", "sandbox", "pick  sandbox"] {
            assert_eq!(Press::of(bad), None, "{bad}");
        }
        let press = Press::of("front sandbox").unwrap();
        assert_eq!((press.ask, press.also), (Ask::Front, true));
    }

    #[test]
    fn a_monitor_that_is_off_is_not_taken() {
        let outputs = json!([
            { "name": "eDP-1", "active": true, "focused": true, "rect": { "x": 0, "y": 0, "width": 10, "height": 10 } },
            { "name": "DP-1", "active": false },
            { "name": "DP-2", "active": true, "dpms": false, "rect": { "x": 10, "y": 0, "width": 10, "height": 10 } },
        ]);
        let on = monitors(&outputs);
        let said: Vec<_> = on.iter().map(|on| (on.name.as_str(), on.here)).collect();
        assert_eq!(said, [("eDP-1", true)]);
    }

    #[test]
    fn the_buttons_of_a_recording_are_not_on_it() {
        let on = rect(1920, 0, 1920, 1080);
        let size = (264, 72);
        let under = beside(rect(2000, 100, 400, 300), on, size).unwrap();
        assert_eq!(under, (148, 410));
        // At the foot of the monitor it is over, and beside what is as high as the monitor.
        assert_eq!(beside(rect(2000, 700, 400, 380), on, size).unwrap().1, 618);
        assert_eq!(beside(rect(1920, 0, 960, 1080), on, size), Some((970, 504)));
        assert_eq!(beside(rect(2880, 0, 960, 1080), on, size), Some((686, 504)));
        assert_eq!(beside(on, on, size), None);
    }

    #[test]
    fn what_a_page_hears_is_worded_as_it_reads_it() {
        let said = |sent: Sent| serde_json::to_string(&sent).unwrap();
        assert_eq!(said(Sent::No), r#"{"is":"no"}"#);
        assert_eq!(
            said(Sent::There { path: "a".into() }),
            r#"{"is":"there","path":"a"}"#
        );
        assert_eq!(
            serde_json::to_string(&Text::Unable).unwrap(),
            r#"{"is":"unable"}"#
        );
        assert_eq!(
            serde_json::to_string(&Sound::Computer).unwrap(),
            r#""computer""#
        );
    }
}
