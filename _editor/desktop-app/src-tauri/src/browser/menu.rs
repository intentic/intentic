//! A page's right-click menu: the engine's own, less what belongs to the engine's browser rather than to this one, with
//! what this one can do with a link, a picture or a selection put in. The engine draws it, so it opens at once, spells in
//! its own language and does its copying and saving itself.

use serde::Deserialize;

/// What was pressed on. A link or a picture is an address of the web, or it is not one a tab can open.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Under {
    pub link: Option<String>,
    pub image: Option<String>,
    /// What is selected; empty where the engine says that something is and not what.
    pub selected: Option<String>,
    pub field: bool,
}

/// What this browser's own rows say, in the language its page is read in, and where a search goes.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Words {
    open_tab: String,
    open_window: String,
    open_private: String,
    open_image: String,
    /// With `{text}` where what is searched for stands.
    search: String,
    /// The same with nothing to name.
    search_selection: String,
    /// The search engine's address, up to what is searched for.
    search_at: String,
    /// With `{account}` where the name stands of the one a link is opened with.
    open_as: String,
    /// The same with the usual one, which has none.
    open_usual: String,
    /// And with one that is still to be named, or chosen among more than one.
    open_other: String,
    /// The usual one among those.
    usual: String,
    /// What was pressed on is to go from this site's pages (hidden.rs).
    #[serde(default)]
    hide: String,
    /// What there is of these for the page pressed on, as it is filled in for each menu ([`Words::with`]).
    #[serde(skip)]
    accounts: Option<Vec<(u32, Option<String>)>>,
}

impl Words {
    /// The same for a page of no site's.
    pub fn hiding_nothing(mut self) -> Self {
        self.hide.clear();
        self
    }

    /// The same for a page whose links may open with `accounts` beside its own, each by its name, the usual one without.
    pub fn with(mut self, accounts: Vec<(u32, Option<String>)>) -> Self {
        self.accounts = Some(accounts);
        self
    }

    /// The row for opening `link` signed in otherwise: one, however many accounts there are. To name one is asked only
    /// where there is none yet: with one there, more of them are the tab's menu's to make.
    fn otherwise(&self, link: &str) -> Option<Row> {
        let as_one = |account: u32| Does::As {
            url: link.to_string(),
            account,
        };
        Some(match self.accounts.as_deref()? {
            [] => Row::Own(self.open_other.clone(), Does::Name(link.to_string())),
            [(account, None)] => Row::Own(self.open_usual.clone(), as_one(*account)),
            [(account, Some(name))] => {
                Row::Own(self.open_as.replace("{account}", name), as_one(*account))
            }
            several => Row::Under(
                self.open_other.clone(),
                several
                    .iter()
                    .map(|(account, name)| {
                        let label = name.as_ref().unwrap_or(&self.usual).clone();
                        (label, as_one(*account))
                    })
                    .collect(),
            ),
        })
    }
}

/// What choosing a row of this browser's own does.
#[derive(Debug, Clone, PartialEq)]
pub enum Does {
    /// In a tab beside this one, which stays in front.
    Tab(String),
    Window {
        url: String,
        private: bool,
    },
    /// In a tab like that, signed in with this account.
    As {
        url: String,
        account: u32,
    },
    /// With an account the person is asked to name.
    Name(String),
    /// In a tab that comes to the front; empty, for whatever is selected in the page.
    Search(String),
    Hide,
}

/// One of the engine's rows as it names it, whatever language it is written in.
#[derive(Debug, Clone, PartialEq)]
pub struct Theirs {
    pub name: String,
    pub line: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Row {
    /// The engine's, by its place in its menu.
    Theirs(usize),
    Own(String, Does),
    /// Several of this browser's own behind one.
    Under(String, Vec<(String, Does)>),
    Line,
}

/// Rows of Edge's that sell Edge, open what this browser has its own of, or repeat a key on the keyboard, by WebView2's
/// names for them, or its numbers for those it only calls `other`.
const DROPPED: &[&str] = &[
    // Bring in passwords, and the direction text is written in.
    "#52999",
    "#57328",
    "emoji",
    "extensionsMenuItem",
    "moreTools",
    "openLinkInNewWindow",
    "share",
    "webCapture",
    "webSelect",
];

/// Longest piece of a selection a row repeats.
const REPEATED: usize = 32;

fn shortened(text: &str) -> String {
    let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if words.chars().count() <= REPEATED {
        return words;
    }
    let cut: String = words.chars().take(REPEATED).collect();
    format!("{}…", cut.trim_end())
}

/// Where a search for `text` goes. Pure.
pub fn search(words: &Words, text: &str) -> String {
    let query: String = tauri::Url::parse_with_params("q:", [("", text.trim())])
        .map(|url| url.query().unwrap_or_default()[1..].to_string())
        .unwrap_or_default();
    format!("{}{query}", words.search_at)
}

/// The menu for what was pressed on. No words, no rows of this browser's own: the menu of a page of the app's. Pure.
pub fn rows(theirs: &[Theirs], under: &Under, words: Option<&Words>, private: bool) -> Vec<Row> {
    let mut rows = Vec::new();
    if let Some(words) = words {
        if let Some(link) = &under.link {
            rows.push(Row::Own(words.open_tab.clone(), Does::Tab(link.clone())));
            rows.extend(words.otherwise(link));
            // A private window's links stay private.
            if !private {
                rows.push(Row::Own(
                    words.open_window.clone(),
                    Does::Window {
                        url: link.clone(),
                        private: false,
                    },
                ));
            }
            rows.push(Row::Own(
                words.open_private.clone(),
                Does::Window {
                    url: link.clone(),
                    private: true,
                },
            ));
            rows.push(Row::Line);
        }
        if let Some(image) = &under.image {
            rows.push(Row::Own(words.open_image.clone(), Does::Tab(image.clone())));
        }
        if let (Some(text), None, false) = (&under.selected, &under.link, under.field) {
            let label = if text.trim().is_empty() {
                words.search_selection.clone()
            } else {
                words.search.replace("{text}", &shortened(text))
            };
            rows.push(Row::Own(label, Does::Search(text.clone())));
        }
    }
    for (at, item) in theirs.iter().enumerate() {
        if item.line {
            rows.push(Row::Line);
        } else if !DROPPED.contains(&item.name.as_str()) {
            rows.push(Row::Theirs(at));
        }
    }
    let is_text = under.field || under.selected.is_some();
    if let Some(words) = words.filter(|words| !words.hide.is_empty() && !is_text) {
        rows.push(Row::Line);
        rows.push(Row::Own(words.hide.clone(), Does::Hide));
    }
    // Lines stand between rows: none first, none last, no two together.
    let mut tidy: Vec<Row> = Vec::with_capacity(rows.len());
    for row in rows {
        if row != Row::Line || tidy.last().is_some_and(|last| *last != Row::Line) {
            tidy.push(row);
        }
    }
    if tidy.last() == Some(&Row::Line) {
        tidy.pop();
    }
    tidy
}

/// The menu of tab `page`'s, or with none, of a page of the app's own.
#[cfg(windows)]
pub fn watch(app: &tauri::AppHandle, webview: &tauri::Webview, page: Option<u32>) {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::{
        take_pwstr, ContextMenuRequestedEventHandler, CustomItemSelectedEventHandler,
    };
    use windows::core::{Interface, BOOL, HSTRING, PWSTR};

    // SAFETY, for both: calls on the menu the engine handed over, on the thread and within the event it did so on.
    unsafe fn under(target: &ICoreWebView2ContextMenuTarget) -> windows::core::Result<Under> {
        let said = |have: unsafe fn(
            &ICoreWebView2ContextMenuTarget,
            *mut BOOL,
        ) -> windows::core::Result<()>,
                    say: unsafe fn(
            &ICoreWebView2ContextMenuTarget,
            *mut PWSTR,
        ) -> windows::core::Result<()>|
         -> windows::core::Result<Option<String>> {
            let mut has = BOOL::default();
            have(target, &mut has)?;
            if !has.as_bool() {
                return Ok(None);
            }
            let mut text = PWSTR::null();
            say(target, &mut text)?;
            Ok(Some(take_pwstr(text)))
        };
        let mut kind = COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND::default();
        target.Kind(&mut kind)?;
        let mut field = BOOL::default();
        target.IsEditable(&mut field)?;
        let web = |url: String| super::address::web(&url).map(|url| url.to_string());
        let source = said(
            |target, has| target.HasSourceUri(has),
            |target, uri| target.SourceUri(uri),
        )?;
        Ok(Under {
            link: said(
                |target, has| target.HasLinkUri(has),
                |target, uri| target.LinkUri(uri),
            )?
            .and_then(web),
            image: source
                .filter(|_| kind == COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND_IMAGE)
                .and_then(web),
            selected: said(
                |target, has| target.HasSelection(has),
                |target, text| target.SelectionText(text),
            )?,
            field: field.as_bool(),
        })
    }

    unsafe fn own(
        app: &tauri::AppHandle,
        page: Option<u32>,
        maker: &ICoreWebView2Environment9,
        label: String,
        does: Does,
    ) -> windows::core::Result<ICoreWebView2ContextMenuItem> {
        let item = maker.CreateContextMenuItem(
            &HSTRING::from(label),
            None,
            COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND,
        )?;
        let (app, mut token) = (app.clone(), 0i64);
        item.add_CustomItemSelected(
            &CustomItemSelectedEventHandler::create(Box::new(move |_, _| {
                if let Some(id) = page {
                    super::chosen(&app, id, does.clone());
                }
                Ok(())
            })),
            &mut token,
        )?;
        Ok(item)
    }

    unsafe fn fill(
        app: &tauri::AppHandle,
        page: Option<u32>,
        maker: &ICoreWebView2Environment9,
        args: &ICoreWebView2ContextMenuRequestedEventArgs,
    ) -> windows::core::Result<()> {
        let menu = args.MenuItems()?;
        let mut count = 0u32;
        menu.Count(&mut count)?;
        let mut items = Vec::new();
        let mut theirs = Vec::new();
        for at in 0..count {
            let item = menu.GetValueAtIndex(at)?;
            let mut name = PWSTR::null();
            item.Name(&mut name)?;
            let mut kind = COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND::default();
            item.Kind(&mut kind)?;
            let mut command = 0i32;
            item.CommandId(&mut command)?;
            let name = match take_pwstr(name) {
                name if name == "other" => format!("#{command}"),
                name => name,
            };
            theirs.push(Theirs {
                name,
                line: kind == COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR,
            });
            items.push(item);
        }
        let under = under(&args.ContextMenuTarget()?)?;
        let (words, private) = page.map_or((None, false), |id| super::menu_words(app, id));
        let rows = rows(&theirs, &under, words.as_ref(), private);
        for at in (0..count).rev() {
            menu.RemoveValueAtIndex(at)?;
        }
        for (at, row) in rows.into_iter().enumerate() {
            let item = match row {
                Row::Theirs(own) => items[own].clone(),
                Row::Line => maker.CreateContextMenuItem(
                    &HSTRING::new(),
                    None,
                    COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR,
                )?,
                Row::Own(label, does) => own(app, page, maker, label, does)?,
                Row::Under(label, rows) => {
                    let item = maker.CreateContextMenuItem(
                        &HSTRING::from(label),
                        None,
                        COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SUBMENU,
                    )?;
                    let within = item.Children()?;
                    for (at, (label, does)) in rows.into_iter().enumerate() {
                        let row = own(app, page, maker, label, does)?;
                        within.InsertValueAtIndex(at as u32, &row)?;
                    }
                    item
                }
            };
            menu.InsertValueAtIndex(at as u32, &item)?;
        }
        Ok(())
    }

    let app = app.clone();
    let _ = webview.with_webview(move |view| unsafe {
        let (Ok(core), Ok(maker)) = (
            view.controller()
                .CoreWebView2()
                .and_then(|core| core.cast::<ICoreWebView2_11>()),
            view.environment().cast::<ICoreWebView2Environment9>(),
        ) else {
            return;
        };
        let mut token = 0i64;
        let _ = core.add_ContextMenuRequested(
            &ContextMenuRequestedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    if let Err(error) = fill(&app, page, &maker, &args) {
                        // Whatever is in it by then is still a menu, and the engine shows it.
                        eprintln!("intentic: a page's menu could not be changed: {error}");
                    }
                }
                Ok(())
            })),
            &mut token,
        );
    });
}

/// As on Windows. WebKit says that something is selected and not what: the page is asked once the row is chosen.
#[cfg(target_os = "linux")]
pub fn watch(app: &tauri::AppHandle, webview: &tauri::Webview, page: Option<u32>) {
    use gtk::gio;
    use webkit2gtk::{
        ContextMenu, ContextMenuAction, ContextMenuExt, ContextMenuItem, ContextMenuItemExt,
        HitTestResultExt, WebViewExt,
    };

    /// What WebKit offers that this browser does itself, or never.
    const STOCK: &[(ContextMenuAction, &str)] = &[
        (
            ContextMenuAction::OpenLinkInNewWindow,
            "openLinkInNewWindow",
        ),
        (
            ContextMenuAction::OpenImageInNewWindow,
            "openLinkInNewWindow",
        ),
        (ContextMenuAction::InsertEmoji, "emoji"),
        (ContextMenuAction::Unicode, "emoji"),
        (ContextMenuAction::InputMethods, "emoji"),
    ];

    let app = app.clone();
    let _ = webview.with_webview(move |view| {
        view.inner().connect_context_menu(move |_, menu, _, hit| {
            let items = menu.items();
            let theirs: Vec<Theirs> = items
                .iter()
                .map(|item| {
                    let stock = item.stock_action();
                    Theirs {
                        name: STOCK
                            .iter()
                            .find(|(action, _)| *action == stock)
                            .map_or_else(String::new, |(_, name)| (*name).to_string()),
                        line: item.is_separator(),
                    }
                })
                .collect();
            let web =
                |uri: gtk::glib::GString| super::address::web(&uri).map(|url| url.to_string());
            let under = Under {
                link: hit
                    .link_uri()
                    .filter(|_| hit.context_is_link())
                    .and_then(web),
                image: hit
                    .image_uri()
                    .filter(|_| hit.context_is_image())
                    .and_then(web),
                selected: hit.context_is_selection().then(String::new),
                field: hit.context_is_editable(),
            };
            let (words, private) = page.map_or((None, false), |id| super::menu_words(&app, id));
            menu.remove_all();
            let own = |label: &str, does: Does| {
                let action = gio::SimpleAction::new("intentic", None);
                let app = app.clone();
                action.connect_activate(move |_, _| {
                    if let Some(id) = page {
                        super::chosen(&app, id, does.clone());
                    }
                });
                ContextMenuItem::from_gaction(&action, label, None)
            };
            for row in rows(&theirs, &under, words.as_ref(), private) {
                menu.append(&match row {
                    Row::Theirs(own) => items[own].clone(),
                    Row::Line => ContextMenuItem::new_separator(),
                    Row::Own(label, does) => own(&label, does),
                    Row::Under(label, rows) => {
                        let within = ContextMenu::new();
                        for (label, does) in rows {
                            within.append(&own(&label, does));
                        }
                        ContextMenuItem::with_submenu(&label, &within)
                    }
                });
            }
            false
        });
    });
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn watch(_app: &tauri::AppHandle, _webview: &tauri::Webview, _page: Option<u32>) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn words() -> Words {
        Words {
            open_tab: "tab".into(),
            open_window: "window".into(),
            open_private: "private".into(),
            open_image: "image".into(),
            search: "Search for “{text}”".into(),
            search_selection: "Search".into(),
            search_at: "https://find.test/?q=".into(),
            open_as: "as {account}".into(),
            open_usual: "as usual".into(),
            open_other: "as another".into(),
            usual: "usual".into(),
            hide: String::new(),
            accounts: None,
        }
    }

    fn theirs(names: &[&str]) -> Vec<Theirs> {
        names
            .iter()
            .map(|name| Theirs {
                name: (*name).to_string(),
                line: *name == "-",
            })
            .collect()
    }

    /// Each row as a word, for a menu to be read at a glance.
    fn read(theirs: &[Theirs], rows: &[Row]) -> Vec<String> {
        rows.iter()
            .map(|row| match row {
                Row::Theirs(at) => theirs[*at].name.clone(),
                Row::Own(label, _) => format!("*{label}"),
                Row::Under(label, _) => format!("*{label} >"),
                Row::Line => "-".to_string(),
            })
            .collect()
    }

    #[test]
    fn a_link_opens_with_the_other_account_one_of_them_or_one_that_is_named_first() {
        let menu = theirs(&["copyLinkLocation"]);
        let under = Under {
            link: Some("https://a.test/".into()),
            ..Under::default()
        };
        let own = |words: &Words| {
            let rows = rows(&menu, &under, Some(words), false);
            let rows = rows.into_iter().filter(|row| {
                matches!(
                    row,
                    Row::Own(_, Does::As { .. } | Does::Name(_)) | Row::Under(..)
                )
            });
            rows.collect::<Vec<_>>()
        };
        let url = || "https://a.test/".to_string();
        assert_eq!(own(&words()), [], "where none is offered");
        assert_eq!(
            own(&words().with(vec![])),
            [Row::Own("as another".into(), Does::Name(url()))]
        );
        let with = |label: &str, account| {
            (
                label.to_string(),
                Does::As {
                    url: url(),
                    account,
                },
            )
        };
        let one = |label: &str, account| {
            let (label, does) = with(label, account);
            [Row::Own(label, does)]
        };
        let work = || (3, Some("Work".to_string()));
        assert_eq!(own(&words().with(vec![work()])), one("as Work", 3));
        assert_eq!(own(&words().with(vec![(0, None)])), one("as usual", 0));
        assert_eq!(
            own(&words().with(vec![(0, None), work()])),
            [Row::Under(
                "as another".into(),
                vec![with("usual", 0), with("Work", 3)]
            )]
        );
    }

    #[test]
    fn what_was_pressed_on_can_go_unless_it_is_text_selected_or_written() {
        let menu = theirs(&["back", "-"]);
        let words = Words {
            hide: "hide".into(),
            ..words()
        };
        let shown =
            |under: &Under, words: &Words| read(&menu, &rows(&menu, under, Some(words), false));
        assert_eq!(shown(&Under::default(), &words), ["back", "-", "*hide"]);
        let none = words.clone().hiding_nothing();
        assert_eq!(shown(&Under::default(), &none), ["back"]);
        let field = Under {
            field: true,
            ..Under::default()
        };
        assert_eq!(shown(&field, &words), ["back"]);
        let selected = Under {
            selected: Some("text".into()),
            ..Under::default()
        };
        assert!(!shown(&selected, &words).contains(&"*hide".to_string()));
    }

    #[test]
    fn a_link_opens_beside_in_a_window_or_in_private_and_edges_own_rows_are_gone() {
        let menu = theirs(&[
            "openLinkInNewWindow",
            "-",
            "saveLinkAs",
            "copyLinkLocation",
            "-",
            "share",
            "webCapture",
            "-",
            "inspectElement",
        ]);
        let under = Under {
            link: Some("https://a.test/".into()),
            ..Under::default()
        };
        assert_eq!(
            read(&menu, &rows(&menu, &under, Some(&words()), false)),
            [
                "*tab",
                "*window",
                "*private",
                "-",
                "saveLinkAs",
                "copyLinkLocation",
                "-",
                "inspectElement"
            ]
        );
        let private = rows(&menu, &under, Some(&words()), true);
        assert!(!read(&menu, &private).contains(&"*window".to_string()));
    }

    #[test]
    fn a_selection_is_searched_for_by_its_own_first_words() {
        let menu = theirs(&["copy", "print"]);
        let selected = |text: &str, field: bool| Under {
            selected: Some(text.into()),
            field,
            ..Under::default()
        };
        let long = "a  sentence\nthat goes on for longer than a menu is wide";
        assert_eq!(
            rows(&menu, &selected(long, false), Some(&words()), false)[0],
            Row::Own(
                "Search for “a sentence that goes on for long…”".into(),
                Does::Search(long.into())
            )
        );
        assert_eq!(
            read(
                &menu,
                &rows(&menu, &selected("", false), Some(&words()), false)
            ),
            ["*Search", "copy", "print"]
        );
        // What is typed in a field is not looked up from there.
        assert_eq!(
            read(
                &menu,
                &rows(&menu, &selected("word", true), Some(&words()), false)
            ),
            ["copy", "print"]
        );
        assert_eq!(
            search(&words(), " salt & vinegar "),
            "https://find.test/?q=salt+%26+vinegar"
        );
    }

    #[test]
    fn a_page_of_the_apps_keeps_the_engines_rows_and_no_loose_lines() {
        let menu = theirs(&["emoji", "-", "undo", "-", "-", "paste", "-", "#57328"]);
        let field = Under {
            field: true,
            ..Under::default()
        };
        assert_eq!(
            read(&menu, &rows(&menu, &field, None, false)),
            ["undo", "-", "paste"]
        );
    }
}
