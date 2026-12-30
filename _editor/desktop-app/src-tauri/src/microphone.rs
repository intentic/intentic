/* THE MICROPHONE, THE CAMERA AND THE SCREEN, FOR THE WORKSPACE'S OWN PAGE AND NOTHING ELSE (2026-10-13; the camera and the
 * screen 2026-12-27, for calls between sandboxes).
 *
 * The workspace's page can listen for the names its roles are called by and do everything about it itself: the microphone
 * through getUserMedia, the transcription in an AudioWorklet (wake.rs has the rest). It holds a call the same way, over
 * WebRTC.
 * What the page cannot do is answer the webview's question about either. WebView2 asks the reader in a prompt of its own,
 * once per origin, over a window that is often hidden in the tray, where nobody answers it; WebKitGTK refuses every such
 * request outright unless the app answers it. So the app answers, for the workspace face alone (windows.rs
 * `build_workspace`): yes to the microphone and the camera, asked by a page of the app's own origin, and nothing said about
 * anything else, which leaves every other request (a frame of another origin, a floating panel's or a local window's
 * request) to the webview's own default: WebView2's prompt, WebKitGTK's no.
 *
 * THE SCREEN is the reader's to pick each time, and the picker is not the app's: WebView2 shows its own for every
 * getDisplayMedia and raises no permission for it, so there is nothing to answer there; WebKitGTK asks the app first and
 * then the desktop's portal, whose dialog is the question. The app's yes there only lets the dialog come.
 *
 * WHETHER THERE CAN BE A CALL IS ANOTHER MATTER ON LINUX. WebKitGTK leaves WebRTC out as it is built, unless its
 * experimental features are asked for, and neither the one the image carries (2.54.3) nor the distributions' have it: the
 * setting is turned on for the day one has, and until then such a page has a camera and no RTCPeerConnection.
 *
 * Tauri 2.11 has no hook of its own for this on either system, so each is reached through its webview (`with_webview`),
 * as offline.rs reaches WebView2's navigation event. */
#![cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]

/// Whether a request is one the app grants: for what a call uses (`capture`), asked by a page at `page` whose origin is
/// the app's. Pure, and the same rule on both systems.
pub fn granted(capture: bool, page: &str, origin: &url::Origin) -> bool {
    capture && url::Url::parse(page).is_ok_and(|page| page.origin() == *origin)
}

/// WebView2 raises PermissionRequested before it would prompt, once for each kind a page asks for together. A microphone
/// or a camera asked for by the app's own origin is allowed there and then, for this request alone (`SavesInProfile` off:
/// the profile is shared with every window of the app, and a grant kept in it would answer a floating panel of the same
/// origin too), and marked handled so no later handler revisits it. Everything else is left untouched, so the prompt
/// WebView2 would have shown still shows.
#[cfg(windows)]
pub fn allow(window: &tauri::Webview, app_origin: &url::Url) {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::PermissionRequestedEventHandler;
    use windows::core::Interface;

    let origin = app_origin.origin();
    let _ = window.with_webview(move |webview| {
        let Ok(core) = (unsafe { webview.controller().CoreWebView2() }) else {
            return;
        };
        let mut token = 0i64;
        let handler = PermissionRequestedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            unsafe { args.PermissionKind(&mut kind)? };
            let mut uri = windows::core::PWSTR::null();
            unsafe { args.Uri(&mut uri)? };
            let uri = webview2_com::take_pwstr(uri);
            let capture = kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                || kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA;
            if !granted(capture, &uri, &origin) {
                return Ok(());
            }
            unsafe {
                args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                // Both are later versions of the event's arguments; a runtime without them still has the grant above.
                if let Ok(args) = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                    let _ = args.SetSavesInProfile(false);
                }
                if let Ok(args) = args.cast::<ICoreWebView2PermissionRequestedEventArgs2>() {
                    let _ = args.SetHandled(true);
                }
            }
            Ok(())
        }));
        unsafe {
            let _ = core.add_PermissionRequested(&handler, &mut token);
        }
    });
}

/// WebKitGTK exposes `navigator.mediaDevices` only with its media stream setting on (off by default), WebRTC only with
/// another (and only where it was built with it, see above), and refuses every permission request nobody handles. The
/// settings are turned on for this webview alone, and its `permission-request` signal answers yes to a request for a
/// microphone, a camera or the screen, and to one for the names of the devices to pick from, while the page is the app's;
/// anything else returns unhandled, to WebKitGTK's own refusal. The page is the window's: a frame of another origin in it
/// is refused these by WebKit itself, as no frame of the editor's is lent them (`allow`, HtmlPreview.vue).
///
/// The settings land before the page can read them: the window's first load was sent to the web process as it was built,
/// this change is sent after it on the same connection, and the document that reads it is made only once the network
/// has answered that load.
#[cfg(target_os = "linux")]
pub fn allow(window: &tauri::Webview, app_origin: &url::Url) {
    use webkit2gtk::glib::prelude::*;
    use webkit2gtk::{
        DeviceInfoPermissionRequest, PermissionRequestExt, SettingsExt, UserMediaPermissionRequest,
        WebViewExt,
    };

    let origin = app_origin.origin();
    let _ = window.with_webview(move |webview| {
        let webview = webview.inner();
        if let Some(settings) = WebViewExt::settings(&webview) {
            settings.set_enable_media_stream(true);
            settings.set_enable_webrtc(true);
            // wry turns this on for every webview; said here too, since the wake word needs it.
            if !settings.enables_webaudio() {
                settings.set_enable_webaudio(true);
            }
        }
        webview.connect_permission_request(move |view, request| {
            let capture = request.is::<UserMediaPermissionRequest>()
                || request.is::<DeviceInfoPermissionRequest>();
            let page = view.uri().map(|uri| uri.to_string()).unwrap_or_default();
            if !granted(capture, &page, &origin) {
                return false;
            }
            request.allow();
            true
        });
    });
}

/// Nowhere else does this app build.
#[cfg(not(any(windows, target_os = "linux")))]
pub fn allow(_window: &tauri::Webview, _app_origin: &url::Url) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn origin(url: &str) -> url::Origin {
        url::Url::parse(url).unwrap().origin()
    }

    #[test]
    fn the_workspace_page_gets_the_microphone_and_the_camera() {
        let app = origin("https://app.intentic.dev");
        assert!(granted(true, "https://app.intentic.dev/?sandbox=abc", &app));
        // A development origin is its own app origin.
        assert!(granted(
            true,
            "http://localhost:5173/workspace",
            &origin("http://localhost:5173")
        ));
    }

    /// Anything else is never the app's to give, even to its own page, nor is any of it to any other origin: another host,
    /// another port, another scheme, a frame of somebody else's, or no page at all.
    #[test]
    fn nothing_else_and_nobody_else_gets_anything() {
        let app = origin("https://app.intentic.dev");
        assert!(!granted(false, "https://app.intentic.dev/", &app));
        for page in [
            "https://evil.example/",
            "https://app.intentic.dev.evil.example/",
            "http://app.intentic.dev/",
            "https://app.intentic.dev:8443/",
            "http://tauri.localhost/offline.html",
            "about:blank",
            "",
        ] {
            assert!(!granted(true, page, &app), "{page}");
        }
    }
}
