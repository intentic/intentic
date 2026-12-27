//! GTK paints a page's menu, a list's choices and a tip by its own sheets, in the app's webviews and in the engine alike.
//! Each side lays this one over them.

use crate::Shades;

impl Shades {
    /// As a sheet of GTK 3's. Pure.
    pub fn gtk(&self) -> String {
        let css = |colour: u32| format!("#{:06x}", colour & 0x00FF_FFFF);
        let (plate, picked, line) = (css(self.plate), css(self.picked), css(self.line));
        let (ink, faint) = (css(self.ink), css(self.faint));
        format!(
            "menu, .context-menu {{ background: {plate}; color: {ink}; border: 1px solid {line}; }}
             menu menuitem {{ background: none; color: {ink}; }}
             menu menuitem:hover {{ background: {picked}; color: {ink}; }}
             menu menuitem:disabled, menu menuitem:disabled label, menu menuitem accelerator {{ color: {faint}; }}
             menu separator {{ background: {line}; }}
             window.popup treeview.view {{ background: {plate}; color: {ink}; }}
             window.popup treeview.view:selected {{ background: {picked}; color: {ink}; }}
             tooltip, tooltip.background {{ background: {plate}; color: {ink}; border: 1px solid {line}; }}
             tooltip label {{ color: {ink}; }}"
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sheet_says_its_colours_without_how_clear_they_are() {
        let shades = Shades {
            plate: 0xFF1E_2433,
            picked: 0xFF2F_3649,
            ink: 0xFFEF_E3CD,
            faint: 0xFF8D_816E,
            line: 0xFF00_0050,
            main: 0,
            on_main: 0,
        };
        let sheet = shades.gtk();
        assert!(sheet.contains("menu, .context-menu { background: #1e2433; color: #efe3cd; border: 1px solid #000050; }"));
        assert!(!sheet.contains("ff1e2433"));
    }
}
