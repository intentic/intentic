//! WHAT TELLS THE ENGINE'S PROCESSES APART, for the app, which counts what each page uses (its `engine/usage.rs`): a process
//! says in its command line what it is and which number the engine gave it, and a page's frames say which numbers it is in.
//!
//! CEF has a task manager for this, and it is not asked. It says how busy a process was in the last second and not what a
//! minute took, names no process, and for as long as anybody holds it, it measures all of them every second
//! (`libcef/browser/task_manager_impl.cc`). What the system counts by itself costs nothing until it is read.

use crate::ui::text;
use crate::windows::{self, Who};
use crate::wire::Runs;
use cef::*;
use std::collections::BTreeMap;
use std::ffi::{c_char, c_int};
use std::sync::atomic::{AtomicI32, AtomicPtr, Ordering};

static COUNT: AtomicI32 = AtomicI32::new(0);
static WORDS: AtomicPtr<*mut c_char> = AtomicPtr::new(std::ptr::null_mut());

extern "C" fn keep(count: c_int, words: *mut *mut c_char, _vars: *mut *mut c_char) {
    COUNT.store(count, Ordering::Relaxed);
    WORDS.store(words, Ordering::Relaxed);
}

// SAFETY: glibc calls what is in here before `main`, with what `main` is given.
#[used]
#[unsafe(link_section = ".init_array")]
static KEEP: extern "C" fn(c_int, *mut *mut c_char, *mut *mut c_char) = keep;

/// The arguments where the system put them, for the engine's own processes. It writes over them what each has become: nearly
/// all begin as a copy of one that waits for them (`--type=zygote`), and would be called that for good. Handed a copy, as the
/// bindings do, the engine leaves them alone (`base/process/set_process_title_linux.cc`).
pub fn arguments() -> MainArgs {
    MainArgs {
        argc: COUNT.load(Ordering::Relaxed),
        argv: WORDS.load(Ordering::Relaxed),
    }
}

/// Room for that, in every process started from here on: a command line is written over the arguments and the variables, and
/// what is longer than both is cut off. A page's number stands some 400 bytes down in it, and Intentic OS hands the engine
/// few variables.
pub fn make_room() {
    // SAFETY: nothing else runs yet that could read them.
    unsafe { std::env::set_var("INTENTIC_BROWSER_ROOM", " ".repeat(2048)) };
}

/// The processes every page is in by now.
pub fn of_pages() -> Vec<Runs> {
    let mut all: BTreeMap<Option<u32>, Vec<u32>> = BTreeMap::new();
    let mut browsers = windows::everyone();
    // What a page opened in a window of its own is on its bill, after its own document.
    browsers.sort_by_key(|(_, whose)| matches!(whose, Who::Popup(_)));
    for (browser, whose) in browsers {
        let page = match whose {
            Who::Page(page) | Who::Popup(page) => Some(page),
            Who::Window(_) => None,
            Who::Gone => continue,
        };
        let Some(browser) = browser_host_get_browser_by_identifier(browser) else {
            continue;
        };
        let mut frames = CefStringList::new();
        browser.frame_identifiers(Some(&mut frames));
        let own = browser.main_frame().map(|frame| text(&frame.identifier()));
        let processes = all.entry(page).or_default();
        for frame in own.into_iter().chain(frames) {
            if let Some(process) = number(&frame).filter(|process| !processes.contains(process)) {
                processes.push(process);
            }
        }
    }
    all.into_iter()
        .map(|(page, processes)| Runs { page, processes })
        .collect()
}

/// The process a frame is in, which its name begins with (CEF's `MakeFrameIdentifier`). Pure.
fn number(frame: &str) -> Option<u32> {
    u32::from_str_radix(frame.split_once('-')?.0, 16).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_frames_name_begins_with_its_process() {
        assert_eq!(number("1A-5F0C6B4E9D8A7F3210FEDCBA98765432"), Some(26));
        for other in ["", "-", "1A", "-5F0C", "page-5F0C"] {
            assert_eq!(number(other), None, "{other}");
        }
    }

    #[test]
    fn the_arguments_are_where_the_system_put_them() {
        let given = arguments();
        assert_eq!(usize::try_from(given.argc), Ok(std::env::args().count()));
        // SAFETY: both are the system's own, and there is a first argument.
        let first = unsafe { std::ffi::CStr::from_ptr(*given.argv) };
        assert_eq!(first.to_str().ok(), std::env::args().next().as_deref());
    }
}
