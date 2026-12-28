//! A WINDOW THE ENGINE OPENS BY ITSELF, one of Chrome's own beside the browser's: for a site's notification that was pressed
//! after its page had gone, for what a site's worker opens, for that notification's settings. It is closed as it is made,
//! before anything is drawn in it, and the app hears where it was to go. One that stayed would hold the program up as it
//! ends, too.

use crate::profiles;
use crate::ui::text;
use crate::wire::{Word, say};
use cef::*;

// Has every browser that came with nobody's client.
wrap_client! {
    pub struct Strays;

    impl Client {
        fn life_span_handler(&self) -> Option<LifeSpanHandler> {
            Some(Lives::new())
        }

        fn request_handler(&self) -> Option<RequestHandler> {
            Some(Requests::new())
        }
    }
}

wrap_life_span_handler! {
    struct Lives;

    impl LifeSpanHandler {
        fn on_after_created(&self, browser: Option<&mut Browser>) {
            // The engine does it later, once it has sent the window on its way.
            if let Some(host) = browser.and_then(|browser| browser.host()) {
                host.close_browser(1);
            }
        }
    }
}

wrap_request_handler! {
    struct Requests;

    impl RequestHandler {
        fn on_before_browse(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            request: Option<&mut Request>,
            _user_gesture: i32,
            _is_redirect: i32,
        ) -> i32 {
            let context = browser.and_then(|browser| browser.host()?.request_context());
            let is_main = frame.is_some_and(|frame| frame.is_main() == 1);
            if let (true, Some(context), Some(request)) = (is_main, context, request) {
                let profile = profiles::of(&context);
                say(Word::Stray { profile, url: text(&request.url()) });
            }
            1
        }
    }
}

// The developer tools' window is Chrome's own as well, and stays.
wrap_client! {
    pub struct Tools;

    impl Client {}
}
