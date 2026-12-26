//! WHAT A PAGE'S LABEL SAYS IT IS. Every page and window of the app's has a label, and one of Intentic Browser's says so by
//! how it begins. Read by every layer, so that telling the browser's pages from the app's own needs none of the browser.

/// What a window of Intentic Browser's is called, to the person and to the system.
pub const BROWSER: &str = "Intentic Browser";

/// The window of Intentic OS's own settings (windows/system_settings.rs).
pub const SYSTEM_SETTINGS: &str = "system-settings";

/// The window of the dock along the bottom of Intentic OS's screen (dock.rs).
pub const DOCK: &str = "dock";

/// The label prefix of a window of the browser's own.
pub const BROWSER_WINDOW: &str = "browser-";

/// The label prefix of a tab's page that a site draws.
pub const SITE: &str = "page-";

/// The label prefix of a tab's page that the editor draws.
pub const EDITOR: &str = "editor-";

/// The label prefix of a tab's page that shows a file of this computer's.
pub const DOCUMENT: &str = "document-";

/// Whether `label` is a window of the browser's own.
pub fn is_browser_window(label: &str) -> bool {
    label.starts_with(BROWSER_WINDOW)
}

/// Whether `label` is a tab's page: a site's, never one of the app's own.
pub fn is_site(label: &str) -> bool {
    label.starts_with(SITE)
}

/// Whether the editor draws page `label` in a tab.
pub fn is_editor_tab(label: &str) -> bool {
    editor_tab(label).is_some()
}

/// The tab whose page the editor draws as `label`.
pub fn editor_tab(label: &str) -> Option<u32> {
    label.strip_prefix(EDITOR)?.parse().ok()
}

/// Whether page `label` is a tab that shows a file.
pub fn is_document(label: &str) -> bool {
    label.starts_with(DOCUMENT)
}

/// The label of tab `id`'s page where it shows a file.
pub fn document(id: u32) -> String {
    format!("{DOCUMENT}{id}")
}
