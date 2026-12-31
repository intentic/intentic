//! A page's right-click menu. Its rows are the engine's own, in the engine's words for them, and the app's among them: it is
//! told what was pressed on and what there is to offer, and says which rows there are.

use crate::asks::ask_now;
use crate::client::inspect;
use crate::prints;
use crate::ui::{some, text};
use crate::windows::Who;
use crate::wire::{About, Row, Theirs, Under, Word, say};
use cef::sys::cef_menu_id_t as ids;
use cef::*;
use std::cell::RefCell;
use std::ffi::{CStr, c_char, c_int};

unsafe extern "C" {
    /// A text of the engine's by its name, which stays while its number does not. The bindings leave it out.
    fn cef_id_for_pack_string_name(name: *const c_char) -> c_int;
}

/// Where the app's own rows begin among the numbers a menu may use, and the engine's that it has no command for.
const OWN: i32 = ids::MENU_ID_USER_FIRST as i32;
const EXTRA: i32 = OWN + 1000;
/// Those that only open others.
const UNDER: i32 = OWN + 1500;

type Fits = fn(&Under) -> bool;

/// What the engine can do with a page and has in no menu by itself: its name here, what it is called there, and what it is for.
const EXTRAS: [(&str, &CStr, Fits); 6] = [
    (
        "copyLink",
        c"IDS_CONTENT_CONTEXT_COPYLINKLOCATION",
        |under| under.link.is_some(),
    ),
    ("saveLink", c"IDS_CONTENT_CONTEXT_SAVELINKAS", |under| {
        under.link.is_some()
    }),
    (
        "copyImageAddress",
        c"IDS_CONTENT_CONTEXT_COPYIMAGELOCATION",
        |under| under.image.is_some(),
    ),
    ("saveImage", c"IDS_CONTENT_CONTEXT_SAVEIMAGEAS", |under| {
        under.image.is_some()
    }),
    ("reload", c"IDS_CONTENT_CONTEXT_RELOAD", is_bare),
    ("inspect", c"IDS_CONTENT_CONTEXT_INSPECTELEMENT", |_| true),
];

/// The page itself, and nothing on it.
fn is_bare(under: &Under) -> bool {
    under.link.is_none() && under.image.is_none() && under.selected.is_none() && !under.field
}

fn said(name: &CStr) -> Option<String> {
    // SAFETY: a plain question, with a text that ends where it says.
    let id = unsafe { cef_id_for_pack_string_name(name.as_ptr()) };
    let bundle = resource_bundle_get_global()?;
    // `&` marks the letter that chooses it, and is only written twice where it is one.
    some(text(&bundle.localized_string(id)))
}

/// The engine's command `id` as the app knows it.
fn name(id: i32) -> &'static str {
    match id {
        id if id == ids::MENU_ID_BACK as i32 => "back",
        id if id == ids::MENU_ID_FORWARD as i32 => "forward",
        id if id == ids::MENU_ID_PRINT as i32 => "print",
        id if id == ids::MENU_ID_UNDO as i32 => "undo",
        id if id == ids::MENU_ID_REDO as i32 => "redo",
        id if id == ids::MENU_ID_CUT as i32 => "cut",
        id if id == ids::MENU_ID_COPY as i32 => "copy",
        id if id == ids::MENU_ID_PASTE as i32 => "paste",
        id if id == ids::MENU_ID_PASTE_MATCH_STYLE as i32 => "pasteAsText",
        id if id == ids::MENU_ID_DELETE as i32 => "delete",
        id if id == ids::MENU_ID_SELECT_ALL as i32 => "selectAll",
        _ => "other",
    }
}

fn under(params: &ContextMenuParams) -> Under {
    let is_image = params.media_type() == ContextMenuMediaType::IMAGE;
    Under {
        link: some(text(&params.link_url())),
        image: some(text(&params.source_url())).filter(|_| is_image),
        selected: some(text(&params.selection_text())),
        field: params.is_editable() == 1,
        x: params.xcoord(),
        y: params.ycoord(),
    }
}

/// One row as it was in the engine's menu.
struct Item {
    id: i32,
    label: String,
    enabled: bool,
}

/// The menu that is up, for what is chosen in it.
struct Up {
    page: u32,
    ask: u64,
    under: Under,
}

thread_local! {
    static UP: RefCell<Option<Up>> = const { RefCell::new(None) };
}

fn fill(page: u32, params: &ContextMenuParams, menu: &MenuModel) {
    let under = under(params);
    let mut rows: Vec<Option<Item>> = (0..menu.count())
        .map(|at| {
            (menu.type_at(at) != MenuItemType::SEPARATOR).then(|| Item {
                id: menu.command_id_at(at),
                label: text(&menu.label_at(at)),
                enabled: menu.is_enabled_at(at) == 1,
            })
        })
        .collect();
    // The engine has its own way to the source of a page, which goes to a program of the system's.
    rows.retain(|row| {
        row.as_ref()
            .is_none_or(|row| row.id != ids::MENU_ID_VIEW_SOURCE as i32)
    });
    for (at, (extra, label, offers)) in EXTRAS.iter().enumerate() {
        if let (true, Some(label)) = (offers(&under), said(label)) {
            if *extra == "inspect" || *extra == "saveImage" {
                rows.push(None);
            }
            rows.push(Some(Item {
                id: EXTRA + at as i32,
                label,
                enabled: true,
            }));
        }
    }
    let theirs = rows
        .iter()
        .map(|row| Theirs {
            name: row
                .as_ref()
                .map_or("line", |row| match row.id - EXTRA {
                    at @ 0.. => EXTRAS.get(at as usize).map_or("other", |extra| extra.0),
                    _ => name(row.id),
                })
                .into(),
            line: row.is_none(),
        })
        .collect();
    let answer = ask_now(About::Menu {
        page,
        under: under.clone(),
        theirs,
    });
    let ask = answer.as_ref().map_or(0, |(ask, _)| *ask);
    let chosen = answer
        .and_then(|(_, reply)| reply.rows)
        .unwrap_or_else(|| (0..rows.len()).map(Row::Theirs).collect());
    menu.clear();
    let own = |menu: &MenuModel, label: &str, number: i32| {
        menu.add_item(OWN + number, Some(&CefString::from(label)));
    };
    for (row, under) in chosen.into_iter().zip(UNDER..) {
        match row {
            Row::Line => {
                menu.add_separator();
            }
            Row::Own(label, number) => {
                own(menu, &label, number);
            }
            Row::Under(label, rows) => {
                if let Some(within) =
                    menu.add_sub_menu(under, Some(&CefString::from(label.as_str())))
                {
                    for (label, number) in rows {
                        own(&within, &label, number);
                    }
                }
            }
            Row::Theirs(at) => match rows.get(at) {
                Some(Some(row)) => {
                    menu.add_item(row.id, Some(&CefString::from(row.label.as_str())));
                    menu.set_enabled(row.id, i32::from(row.enabled));
                }
                Some(None) => {
                    menu.add_separator();
                }
                None => {}
            },
        }
    }
    UP.set(Some(Up { page, ask, under }));
}

/// A text field of the browser's own page has the engine's menu, and nothing else of it has any.
fn fill_own(params: &ContextMenuParams, menu: &MenuModel) {
    if params.is_editable() == 0 {
        menu.clear();
    }
}

wrap_context_menu_handler! {
    pub struct Menus {
        whose: Who,
    }

    impl ContextMenuHandler {
        fn on_before_context_menu(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            params: Option<&mut ContextMenuParams>,
            model: Option<&mut MenuModel>,
        ) {
            let (Some(params), Some(model)) = (params, model) else {
                return;
            };
            match self.whose {
                Who::Page(page) => fill(page, params, model),
                Who::Window(_) => fill_own(params, model),
                Who::Popup(_) | Who::Gone => {}
            }
        }

        fn on_context_menu_command(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            _params: Option<&mut ContextMenuParams>,
            command_id: i32,
            _event_flags: EventFlags,
        ) -> i32 {
            let Some(browser) = browser else {
                return 0;
            };
            if command_id == ids::MENU_ID_PRINT as i32 {
                // The engine does it by itself.
                prints::by_hand(browser);
            }
            let Some(extra) = (command_id >= OWN).then(|| command_id - EXTRA) else {
                return 0;
            };
            let Some(Up { page, ask, under }) = UP.take() else {
                return 1;
            };
            match usize::try_from(extra).ok().and_then(|at| EXTRAS.get(at)) {
                None => say(Word::Chosen { page, ask, row: command_id - OWN }),
                Some((name, ..)) => does(browser, page, name, &under),
            }
            1
        }
    }
}

/// Does what the engine's row `name` says. What is copied is copied by the page, which has the clipboard while it has the
/// keyboard.
fn does(browser: &Browser, page: u32, name: &str, under: &Under) {
    let save = |url: &Option<String>| {
        if let (Some(url), Some(host)) = (url, browser.host()) {
            host.start_download(Some(&CefString::from(url.as_str())));
        }
    };
    match name {
        "saveLink" => save(&under.link),
        "saveImage" => save(&under.image),
        "reload" => browser.reload(),
        "inspect" => inspect(
            browser,
            Some(Point {
                x: under.x,
                y: under.y,
            }),
        ),
        "copyLink" => copy(page, under.link.as_deref()),
        "copyImageAddress" => copy(page, under.image.as_deref()),
        _ => {}
    }
}

fn copy(page: u32, what: Option<&str>) {
    if let Some(text) = what {
        say(Word::Copy {
            page,
            text: text.to_string(),
        });
    }
}
