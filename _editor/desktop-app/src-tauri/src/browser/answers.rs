//! What the browser answers the layers under it (seams.rs), which know nothing of it.

use super::{
    agent_access, asking, bar, downloads, editor, looks, pinned, programs, room, sandboxes, screen,
    view, view::View,
};
use crate::seams::Page;
use crate::setup_link::bar::Item;
use crate::setup_link::{RoomWord, WindowVerb};
use crate::windows::prefs::Values;
use tauri::{AppHandle, LogicalSize, Manager, Url, Window};

/// Intentic Browser, as the desktop app asks for it.
pub struct Answers;

fn a_page(view: View) -> Box<dyn Page> {
    Box::new(view)
}

impl crate::seams::Browser for Answers {
    fn account_changed(&self, app: &AppHandle) {
        editor::account_changed(app, None);
        editor::retell(app);
    }

    fn sandboxes_changed(&self, app: &AppHandle) {
        editor::retell(app);
    }

    fn own_sandbox_coming(&self, app: &AppHandle) {
        pinned::own_coming(app);
    }

    fn show_own_sandbox(&self, app: &AppHandle) {
        screen::show_own(app);
    }

    fn own_tab_shows(&self, app: &AppHandle, page: &str, title: &str) {
        programs::own_shows(app, page, title);
    }

    fn own_tab_done(&self, app: &AppHandle) {
        programs::own_done(app);
    }

    fn own_sandbox_made(&self, app: &AppHandle) {
        pinned::own_made(app);
    }

    fn faces_changed(&self, app: &AppHandle) {
        super::faces_changed(app);
    }

    fn look_changed(&self, app: &AppHandle) {
        looks::app_changed(app);
        #[cfg(target_os = "linux")]
        super::engine::tell_shades(app);
    }

    fn prefs_changed(&self, app: &AppHandle, before: &Values, changed: &Values) {
        if let Some(is) = changed.get(pinned::KEY) {
            let was = before.get(pinned::KEY).and_then(Option::as_deref);
            pinned::changed(app, was, is.as_deref());
        }
    }

    fn before_update(&self, app: &AppHandle, again: bool) {
        super::before_update(app, again);
    }

    #[cfg(windows)]
    fn rebuild(&self, app: &AppHandle) {
        super::rebuild(app);
    }

    fn loads(&self, app: &AppHandle, label: &str, loading: bool) {
        editor::loads(app, label, loading);
    }

    fn is_at(&self, app: &AppHandle, label: &str, sandbox: Option<String>) {
        editor::at(app, label, sandbox);
    }

    fn has_on_bar(&self, app: &AppHandle, label: &str, items: Vec<Item>) {
        editor::has_on_bar(app, label, items);
    }

    fn wants_bar_keys(&self, app: &AppHandle, label: &str, item: &str) {
        bar::wants_keys(app, label, item);
    }

    fn says_of_room(&self, app: &AppHandle, label: &str, word: RoomWord) {
        room::said(app, label, word);
    }

    fn works(&self, app: &AppHandle, label: &str, verb: WindowVerb) -> Option<WindowVerb> {
        view::work(app, label, verb)
    }

    fn awaits(&self, app: &AppHandle, label: &str, on: bool) {
        editor::awaits(app, label, on);
    }

    fn closes(&self, app: &AppHandle, label: &str) -> bool {
        editor::closes(app, label) || screen::is(label)
    }

    fn leaves(&self, app: &AppHandle, label: &str, url: &Url) -> bool {
        editor::leaves(app, label, url)
    }

    fn floats(&self, app: &AppHandle, label: &str, url: &Url) -> bool {
        editor::floats(app, label, url)
    }

    fn sign_in_ends(&self, app: &AppHandle, label: &str) {
        editor::sign_in_ends(app, label);
    }

    fn signed_in(&self, app: &AppHandle, label: &str, path: &str) -> bool {
        editor::signed_in(app, label, path)
    }

    fn is_in_front(&self, app: &AppHandle, label: &str) -> bool {
        editor::drawn(app, label)
    }

    fn page(&self, app: &AppHandle, label: &str) -> Option<Box<dyn Page>> {
        view::of(app, label).map(a_page)
    }

    fn editors(&self, app: &AppHandle) -> Vec<Box<dyn Page>> {
        editor::pages_up(app).into_iter().map(a_page).collect()
    }

    #[cfg(target_os = "linux")]
    fn jar(&self, app: &AppHandle) -> Option<Box<dyn crate::seams::Jar>> {
        let mut pages = editor::pages_up(app).into_iter();
        let drawn = pages.find(|page| matches!(page, View::Engine(_)))?;
        Some(Box::new(super::cookies::Kept(drawn)))
    }

    #[cfg(target_os = "linux")]
    fn is_apart(&self, app: &AppHandle, label: &str) -> bool {
        super::engine::container::is_wanted() && super::engine::sheet(app, label).is_some()
    }

    fn reader(&self, app: &AppHandle) -> Option<String> {
        editor::reader(app)
    }

    fn any_up(&self, app: &AppHandle) -> bool {
        view::any_up(app)
    }

    fn any_seen(&self, app: &AppHandle, gone: Option<&str>) -> bool {
        view::any_seen(app, gone)
    }

    fn asks(&self, app: &AppHandle) {
        asking::bring(app);
    }

    fn opens(&self, app: &AppHandle, file: std::path::PathBuf) {
        downloads::open(app, file);
    }

    fn takes(&self, app: &AppHandle, path: &str) -> bool {
        editor::takes(app, path)
    }

    fn show(&self, app: &AppHandle, path: Option<&str>) {
        match path {
            Some(path) => screen::show_sandbox(app, path),
            None => screen::show(app),
        }
    }

    #[cfg(target_os = "linux")]
    fn strip(&self, app: &AppHandle) -> Option<Box<dyn Page>> {
        view::of(app, &screen::label()?).map(a_page)
    }

    fn window(&self, app: &AppHandle) -> Option<Window> {
        app.get_window(&screen::label()?)
    }

    fn room(&self, app: &AppHandle) -> Option<LogicalSize<f64>> {
        let stood = view::stood(app, &screen::label()?)?;
        let across = |pixels: u32| f64::from(pixels) / stood.scale;
        Some(LogicalSize::new(across(stood.size.0), across(stood.size.1)))
    }

    fn sidecar_line(&self, app: &AppHandle) -> Option<String> {
        sandboxes::first_line(app)
    }

    fn needs_sidecar(&self, app: &AppHandle) -> bool {
        sandboxes::any(app)
    }

    fn agent_asks(
        &self,
        app: &AppHandle,
        body: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        agent_access::answer(app, body)
    }
}
