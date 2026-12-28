//! The library this computer's shells are in (`_editor/desktop-app/terminals`, written in Blood): its calls, and the one
//! set of terminals the app has in it. src/exports.blood there says what each call does.

use std::ffi::{c_char, CStr};
use std::path::Path;
use std::sync::OnceLock;

/// One message's bytes at most, and what goes before them: a viewer's number and the kind.
const FRAME_MAX: usize = 256 * 1024;
const HEAD: usize = 9;

/// What a refusal takes at most.
const WORDS_MAX: usize = 4096;

struct Calls {
    start: unsafe extern "C" fn(*mut u64, usize) -> u64,
    attach: unsafe extern "C" fn(u64, *const u8, usize, *mut u8, usize) -> u64,
    say: unsafe extern "C" fn(u64, u64, *const u8, usize) -> bool,
    end: unsafe extern "C" fn(u64, *const u8, usize),
    list: unsafe extern "C" fn(u64, *const u8, usize, *mut u8, usize) -> u64,
    running: unsafe extern "C" fn(u64) -> u64,
    quit: unsafe extern "C" fn(u64),
    next: unsafe extern "C" fn(u64, *mut u8, usize) -> u64,
    trap_code: unsafe extern "C" fn() -> i32,
    trap_words: unsafe extern "C" fn() -> *const c_char,
}

/// Loaded once, and never let go of: its threads' memory is freed by code of its own as they end.
static CALLS: OnceLock<Result<Calls, String>> = OnceLock::new();

fn load(file: &Path) -> Result<Calls, String> {
    let said = |error: libloading::Error| format!("{}: {error}", file.display());
    // SAFETY: the library is the app's own, installed beside it, and the types are those of its src/exports.blood.
    unsafe {
        let library = libloading::Library::new(file).map_err(said)?;
        let calls = Calls {
            start: *library.get(b"intentic_terminals_start\0").map_err(said)?,
            attach: *library.get(b"intentic_terminals_attach\0").map_err(said)?,
            say: *library.get(b"intentic_terminals_say\0").map_err(said)?,
            end: *library.get(b"intentic_terminals_end\0").map_err(said)?,
            list: *library.get(b"intentic_terminals_list\0").map_err(said)?,
            running: *library.get(b"intentic_terminals_running\0").map_err(said)?,
            quit: *library.get(b"intentic_terminals_quit\0").map_err(said)?,
            next: *library.get(b"intentic_terminals_next\0").map_err(said)?,
            trap_code: *library.get(b"blood_last_trap_code\0").map_err(said)?,
            trap_words: *library.get(b"blood_last_trap_msg\0").map_err(said)?,
        };
        std::mem::forget(library);
        Ok(calls)
    }
}

impl Calls {
    /// Why the call this thread just made ended early, if it did: a mistake in the library ends the call and not the app.
    fn trapped(&self) -> Option<String> {
        // SAFETY: both read what the library keeps for this thread; the words are a NUL-terminated string of its own.
        unsafe {
            if (self.trap_code)() == 0 {
                return None;
            }
            let words = (self.trap_words)();
            Some(if words.is_null() {
                "it said nothing".into()
            } else {
                CStr::from_ptr(words).to_string_lossy().into_owned()
            })
        }
    }

    fn check(&self, call: &str) {
        if let Some(why) = self.trapped() {
            eprintln!("intentic: the terminals' {call} failed: {why}");
        }
    }
}

/// The app's terminals, for any thread.
#[derive(Clone, Copy)]
pub struct Shells {
    calls: &'static Calls,
    hold: u64,
}

/// What the terminals have to pass on, for one thread.
pub struct Passing {
    calls: &'static Calls,
    runs: u64,
    room: Vec<u8>,
}

/// One thing to pass on.
#[derive(Debug, PartialEq, Eq)]
pub enum Passed {
    /// The terminal's output, for a viewer.
    Bytes(u64, Vec<u8>),
    /// JSON for a viewer: `TerminalServerMessage`, or `closed` when its terminal runs on without it.
    Told(u64, String),
    /// The last a viewer is told, if anything: it is gone.
    Last(u64, Option<String>),
    /// A terminal ended.
    Ended,
}

/// No terminals yet. The library is loaded from `file` the first time.
pub fn start(file: &Path) -> Result<(Shells, Passing), String> {
    let calls = CALLS
        .get_or_init(|| load(file))
        .as_ref()
        .map_err(Clone::clone)?;
    let mut runs = [0_u64];
    // SAFETY: the one place it writes to is as long as it is told.
    let hold = unsafe { (calls.start)(runs.as_mut_ptr(), runs.len()) };
    if hold == 0 {
        return Err(calls
            .trapped()
            .unwrap_or_else(|| "the system gives no more".into()));
    }
    let passing = Passing {
        calls,
        runs: runs[0],
        room: vec![0; HEAD + FRAME_MAX],
    };
    Ok((Shells { calls, hold }, passing))
}

impl Shells {
    /// Draws a terminal for a viewer (`Attach` of src/wire.blood, as JSON), and starts its shell when there is none. It
    /// waits for that.
    pub fn attach(&self, asked: &str) -> Result<(), String> {
        let mut why = vec![0_u8; WORDS_MAX];
        // SAFETY: both are as long as said, and it keeps neither.
        let length = unsafe {
            (self.calls.attach)(
                self.hold,
                asked.as_ptr(),
                asked.len(),
                why.as_mut_ptr(),
                why.len(),
            )
        } as usize;
        if let Some(why) = self.calls.trapped() {
            return Err(why);
        }
        if length == 0 {
            return Ok(());
        }
        why.truncate(length);
        Err(String::from_utf8_lossy(&why).into_owned())
    }

    /// What a viewer says, a JSON array of `Said`. False when it is none.
    pub fn say(&self, viewer: u64, said: &str) -> bool {
        // SAFETY: as long as said, and not kept.
        let heard = unsafe { (self.calls.say)(self.hold, viewer, said.as_ptr(), said.len()) };
        self.calls.check("ear");
        heard
    }

    /// Ends a terminal by its `Key`, with everything its shell started.
    pub fn end(&self, key: &str) {
        // SAFETY: as long as said, and not kept.
        unsafe { (self.calls.end)(self.hold, key.as_ptr(), key.len()) };
        self.calls.check("end");
    }

    /// The terminals of a folder as a JSON array of `Listed`, the oldest first.
    pub fn list(&self, folder: &str) -> Vec<u8> {
        let mut out = vec![0_u8; 16 * 1024];
        loop {
            // SAFETY: both are as long as said, and it keeps neither.
            let length = unsafe {
                (self.calls.list)(
                    self.hold,
                    folder.as_ptr(),
                    folder.len(),
                    out.as_mut_ptr(),
                    out.len(),
                )
            } as usize;
            self.calls.check("list");
            if length <= out.len() {
                out.truncate(length);
                return out;
            }
            out.resize(length, 0);
        }
    }

    /// How many are running something. A distro may take two seconds to say so.
    pub fn running(&self) -> usize {
        // SAFETY: nothing is passed but the hold.
        let running = unsafe { (self.calls.running)(self.hold) } as usize;
        self.calls.check("count");
        running
    }

    /// Ends all of them, kills what is left after a moment, and waits for that.
    pub fn quit(&self) {
        // SAFETY: nothing is passed but the hold.
        unsafe { (self.calls.quit)(self.hold) };
        self.calls.check("quit");
    }
}

impl Passing {
    /// Waits for the next there is to pass on. The terminals stand still while nobody does. Once it failed, why: they are
    /// gone, and there is no more.
    pub fn next(&mut self) -> Result<Passed, String> {
        // SAFETY: the room is as long as said.
        let length =
            unsafe { (self.calls.next)(self.runs, self.room.as_mut_ptr(), self.room.len()) }
                as usize;
        if let Some(why) = self.calls.trapped() {
            return Err(why);
        }
        self.room
            .get(..length)
            .and_then(read)
            .ok_or_else(|| "it passed nothing on".into())
    }
}

fn read(frame: &[u8]) -> Option<Passed> {
    let (viewer, rest) = frame.split_first_chunk::<8>()?;
    let viewer = u64::from_le_bytes(*viewer);
    let (kind, rest) = rest.split_first()?;
    let words = || String::from_utf8_lossy(rest).into_owned();
    match kind {
        0 => Some(Passed::Bytes(viewer, rest.to_vec())),
        1 => Some(Passed::Told(viewer, words())),
        2 => Some(Passed::Last(viewer, (!rest.is_empty()).then(words))),
        3 => Some(Passed::Ended),
        _ => None,
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;

    /// As stage-local-files.sh stages it, which the app's build needs in place anyway.
    fn staged() -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("binaries/terminals/linux")
            .join(super::super::FILE)
    }

    #[test]
    fn a_shell_runs_what_is_typed_and_ends_with_the_app() {
        let (shells, mut passing) = start(&staged()).expect("the library starts");
        // As the app has it: one thread that passes on, whatever the others do.
        let (tell, told) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            while let Ok(passed) = passing.next() {
                if tell.send(passed).is_err() {
                    return;
                }
            }
        });
        let next = || {
            told.recv_timeout(std::time::Duration::from_secs(20))
                .expect("the terminals go on")
        };
        let asked = |viewer: u64, name: &str| {
            serde_json::json!({
                "viewer": viewer, "terminal": { "folder": "/usr", "name": name }, "cols": 80, "rows": 24, "away": false,
                "variables": [
                    { "name": "HOME", "value": "/nowhere" },
                    { "name": "HISTFILE", "value": "" },
                    { "name": "GONE", "value": null },
                ],
            })
            .to_string()
        };
        assert_eq!(
            shells.attach(&asked(1, "../x")),
            Err("A terminal's name is letters, digits, - and _.".into())
        );
        assert!(shells.attach("{}").is_err());
        assert_eq!(shells.attach(&asked(7, "web-1")), Ok(()));
        assert!(shells.say(
            7,
            r#"[{"type":"input","data":"echo $((6*7))-in-$PWD\r"},{"type":"ping"}]"#
        ));
        assert!(!shells.say(7, r#"[{"type":"format"}]"#));
        let (mut text, mut words) = (String::new(), Vec::new());
        while !text.contains("42-in-/usr") {
            match next() {
                Passed::Bytes(7, bytes) => text.push_str(&String::from_utf8_lossy(&bytes)),
                Passed::Told(7, json) => words.push(json),
                other => panic!("{other:?} came before the shell answered"),
            }
        }
        assert!(words.contains(&r#"{"type":"grid","cols":80,"rows":24}"#.to_string()));
        assert!(words.contains(&r#"{"type":"pong"}"#.to_string()));
        let listed = String::from_utf8(shells.list("/usr")).unwrap();
        assert!(listed.contains(r#""name":"web-1""#), "{listed}");
        assert_eq!(shells.list("/"), b"[]");
        assert_eq!(shells.running(), 0);
        shells.quit();
        assert_eq!(shells.list("/usr"), b"[]");
        let last = loop {
            if let Passed::Last(7, last) = next() {
                break last;
            }
        };
        assert!(
            last.as_deref()
                .is_some_and(|json| json.contains(r#""reason":"Intentic quit""#)),
            "{last:?}"
        );
    }

    #[test]
    fn what_is_passed_on_reads_as_the_library_writes_it() {
        assert_eq!(
            read(b"\x07\x01\0\0\0\0\0\0\0\xff\0"),
            Some(Passed::Bytes(263, vec![0xff, 0]))
        );
        assert_eq!(read(b"\x07\0\0\0\0\0\0\0\x02"), Some(Passed::Last(7, None)));
        assert_eq!(read(&[0; 8]), None);
        assert_eq!(read(b""), None);
    }
}
