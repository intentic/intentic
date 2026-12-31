//! A window a page opened with a size of its own: a sign-in most often, which answers the page that opened it. The system
//! draws its frame, and its title says whose page is in it.

use crate::client::asked_area;
use crate::shades;
use crate::ui::{lent, text};
use crate::windows;
use crate::wire::Area;
use cef::*;
use std::cell::RefCell;

/// Smaller than this, nobody could sign in.
const SMALLEST: Size = Size {
    width: 360,
    height: 420,
};

wrap_window_delegate! {
    struct Popup {
        view: RefCell<Option<BrowserView>>,
        area: Area,
        is_shown: bool,
    }

    impl ViewDelegate {
        fn preferred_size(&self, _view: Option<&mut View>) -> Size {
            size(&self.area)
        }
    }

    impl PanelDelegate {}

    impl WindowDelegate {
        fn on_window_created(&self, window: Option<&mut Window>) {
            let (Some(window), Some(view)) = (window, self.view.borrow().clone()) else {
                return;
            };
            shades::opened(window);
            window.set_to_fill_layout();
            window.add_child_view(Some(&mut View::from(&view)));
            window.center_window(Some(&size(&self.area)));
            if self.is_shown {
                window.show();
                view.request_focus();
            }
        }

        fn on_window_destroyed(&self, window: Option<&mut Window>) {
            if let Some(window) = window {
                shades::closed(window);
            }
            self.view.take();
        }

        fn on_theme_colors_changed(&self, window: Option<&mut Window>, _chrome_theme: i32) {
            shades::colour(window);
        }

        fn can_close(&self, _window: Option<&mut Window>) -> i32 {
            let host = self.view.borrow().as_ref().and_then(|view| view.browser()?.host());
            host.map_or(1, |host| host.try_close_browser())
        }

        fn window_runtime_style(&self) -> RuntimeStyle {
            RuntimeStyle::ALLOY
        }

        fn linux_window_properties(&self, _window: Option<&mut Window>, properties: Option<&mut LinuxWindowProperties>) -> i32 {
            crate::name_window(properties)
        }
    }
}

fn size(area: &Area) -> Size {
    let or = |asked: f64, otherwise: i32, least: i32| {
        if asked > 0.0 {
            (asked as i32).max(least)
        } else {
            otherwise
        }
    };
    Size {
        width: or(area.width, 520, SMALLEST.width),
        height: or(area.height, 680, SMALLEST.height),
    }
}

/// Whether the windows page `page` opens are anybody's to see: one of the app's own pages opens none but to be printed (the
/// web's printRendered.ts).
pub fn are_seen(page: u32) -> bool {
    !windows::is_workspace(page) && !windows::is_file(page)
}

/// A window of `view`'s own, as large as the page asked for; or one nobody sees.
pub fn open(view: &BrowserView, is_shown: bool) {
    let area = asked_area().unwrap_or_default();
    window_create_top_level(Some(&mut Popup::new(
        RefCell::new(Some(view.clone())),
        area,
        is_shown,
    )));
}

/// The page in a popup is called `title` now. Whose it is stands before it: a window that asks for a password and has no
/// address bar has to say so somewhere no page can write.
pub fn titled(browser: &mut Browser, title: Option<&CefString>) {
    let site = browser
        .main_frame()
        .map(|frame| text(&frame.url()))
        .and_then(|url| {
            let (_, rest) = url.split_once("://")?;
            rest.split(['/', '?', '#']).next().map(str::to_string)
        })
        .unwrap_or_default();
    let window = browser_view_get_for_browser(Some(browser)).and_then(|view| view.window());
    if let Some(window) = window {
        let title = format!("{site} - {}", lent(title));
        window.set_title(Some(&CefString::from(title.as_str())));
    }
}
