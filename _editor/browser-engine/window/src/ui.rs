//! The engine's own thread, the only one that may touch a window or a page.

use cef::*;
use std::sync::{Arc, Mutex, PoisonError};

type Work = Arc<Mutex<Option<Box<dyn FnOnce() + Send>>>>;

wrap_task! {
    struct Once {
        work: Work,
    }

    impl Task {
        fn execute(&self) {
            let work = self.work.lock().unwrap_or_else(PoisonError::into_inner).take();
            if let Some(work) = work {
                work();
            }
        }
    }
}

/// `work` on the engine's own thread, in the order it was handed over.
pub fn on_ui(work: impl FnOnce() + Send + 'static) {
    let mut task = Once::new(Arc::new(Mutex::new(Some(Box::new(work)))));
    post_task(ThreadId::UI, Some(&mut task));
}

/// The same, `after` milliseconds.
pub fn later(after: i64, work: impl FnOnce() + Send + 'static) {
    let mut task = Once::new(Arc::new(Mutex::new(Some(Box::new(work)))));
    post_delayed_task(ThreadId::UI, Some(&mut task), after);
}

/// What the engine said, as text.
pub fn text(said: &CefStringUserfree) -> String {
    CefString::from(said).to_string()
}

/// The same of what it lends for a call.
pub fn lent(said: Option<&CefString>) -> String {
    said.map(CefString::to_string).unwrap_or_default()
}

/// The same, where nothing said is nothing.
pub fn some(said: String) -> Option<String> {
    (!said.is_empty()).then_some(said)
}

/// `text` for a structure of the engine's own, which lets go of it: the bindings put no other into one.
pub fn given(text: &str) -> CefString {
    // SAFETY: all zeros is the empty text, and the engine writes a copy of `text` over it.
    let raw = unsafe {
        let mut raw: sys::_cef_string_utf16_t = std::mem::zeroed();
        sys::cef_string_utf8_to_utf16(text.as_ptr().cast(), text.len(), &raw mut raw);
        raw
    };
    CefString::from(raw)
}
