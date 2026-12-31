//! THE FILES A PAGE ASKS FOR, picked by the person in the app's own picker, where this program sees too little of the
//! computer to show them any (the app's browser/engine/container.rs). It is started with `--picks` there. What would be
//! saved to a place of the person's choice, a PDF's form once it is filled in, is a download like any other there, and
//! where a page printed goes is the app's to say too (prints.rs). Elsewhere the engine asks by itself.

use crate::asks::ask;
use crate::client::of_page;
use crate::fetches;
use crate::ui::{lent, on_ui};
use crate::wire::About;
use cef::*;
use std::sync::atomic::{AtomicBool, Ordering};

static BY_THE_APP: AtomicBool = AtomicBool::new(false);

pub fn by_the_app() {
    BY_THE_APP.store(true, Ordering::Relaxed);
}

pub fn are_by_the_app() -> bool {
    BY_THE_APP.load(Ordering::Relaxed)
}

pub fn handler() -> Option<DialogHandler> {
    are_by_the_app().then(Dialogs::new)
}

/// Goes on with `files`, or as if the person had picked none.
fn go_on(callback: &FileDialogCallback, files: &[String]) {
    if files.is_empty() {
        return callback.cancel();
    }
    let mut list = CefStringList::new();
    for file in files {
        list.append(file);
    }
    callback.cont(Some(&mut list));
}

wrap_dialog_handler! {
    struct Dialogs;

    impl DialogHandler {
        fn on_file_dialog(
            &self,
            browser: Option<&mut Browser>,
            mode: FileDialogMode,
            _title: Option<&CefString>,
            default_file_path: Option<&CefString>,
            _accept_filters: Option<&mut CefStringList>,
            _accept_extensions: Option<&mut CefStringList>,
            _accept_descriptions: Option<&mut CefStringList>,
            callback: Option<&mut FileDialogCallback>,
        ) -> i32 {
            let (Some(page), Some(callback)) = (of_page(browser), callback.cloned()) else {
                return 0;
            };
            if mode == FileDialogMode::SAVE {
                let about = About::Download { page, url: String::new(), name: lent(default_file_path) };
                ask(about, Vec::new(), move |reply, _| {
                    on_ui(move || {
                        go_on(&callback, reply.text.as_slice());
                        if let Some(path) = reply.text {
                            fetches::written(path);
                        }
                    });
                });
                return 1;
            }
            let about = About::Files {
                page,
                many: mode == FileDialogMode::OPEN_MULTIPLE,
                folder: mode == FileDialogMode::OPEN_FOLDER,
            };
            ask(about, Vec::new(), move |reply, _| {
                on_ui(move || go_on(&callback, &reply.files));
            });
            1
        }
    }
}
