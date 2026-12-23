//! What the engine is told about extensions. WebView2 keeps them with a profile and loads each from its folder; WebKitGTK
//! has none a store's would run in, so nothing here is offered on Linux.

use tauri::Webview;

/// Whether this system's engine runs extensions.
pub const RUNS: bool = cfg!(windows);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Loaded {
    pub id: String,
    pub on: bool,
}

/// What the profile `page` is on has loaded, the engine's own among them.
pub async fn loaded(page: &Webview) -> Result<Vec<Loaded>, String> {
    let (said, heard) = tokio::sync::oneshot::channel();
    native::loaded(page, said);
    heard.await.unwrap_or_else(|_| Err(GONE.into()))
}

/// Loads the one in `folder`, in place of an older version of it, whose data it takes over.
pub async fn add(page: &Webview, folder: &std::path::Path) -> Result<(), String> {
    let (said, heard) = tokio::sync::oneshot::channel();
    native::add(page, folder, said);
    heard.await.unwrap_or_else(|_| Err(GONE.into()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(windows), allow(dead_code))]
pub enum Turn {
    On,
    Off,
    /// Taken away with what it kept.
    Away,
}

pub async fn turn(page: &Webview, id: &str, turn: Turn) -> Result<(), String> {
    let (said, heard) = tokio::sync::oneshot::channel();
    native::turn(page, id.to_string(), turn, said);
    heard.await.unwrap_or_else(|_| Err(GONE.into()))
}

const GONE: &str = "The browser's engine did not answer.";

type Said<T> = tokio::sync::oneshot::Sender<Result<T, String>>;

#[cfg(windows)]
mod native {
    use super::*;
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::{
        take_pwstr, BrowserExtensionEnableCompletedHandler, BrowserExtensionRemoveCompletedHandler,
        ProfileAddBrowserExtensionCompletedHandler, ProfileGetBrowserExtensionsCompletedHandler,
    };
    use windows::core::{Interface, BOOL, HSTRING, PWSTR};

    // SAFETY, for every unsafe block here: calls on the controller this webview owns, on the thread that created it, which
    // is where `with_webview` runs its closure and where WebView2 calls back.

    fn said_by(error: windows::core::Error) -> String {
        format!("The browser's engine refused it: {error}")
    }

    /// Tells who asked, and ends the engine's callback well: a call that is no longer waiting is no error of its own.
    fn answer<T>(said: Said<T>, what: Result<T, String>) -> windows::core::Result<()> {
        let _ = said.send(what);
        Ok(())
    }

    fn profile(
        view: &tauri::webview::PlatformWebview,
    ) -> windows::core::Result<ICoreWebView2Profile7> {
        unsafe {
            view.controller()
                .CoreWebView2()?
                .cast::<ICoreWebView2_13>()?
                .Profile()?
                .cast()
        }
    }

    /// Asks the engine with `ask`, which owns `said` once it has: an ask that fails there answers itself.
    fn asking<T: Send + 'static>(
        page: &Webview,
        said: Said<T>,
        ask: impl FnOnce(ICoreWebView2Profile7, Said<T>) -> windows::core::Result<()> + Send + 'static,
    ) {
        let _ = page.with_webview(move |view| match profile(&view) {
            Ok(profile) => {
                if let Err(error) = ask(profile, said) {
                    eprintln!("intentic: an extension could not be asked about: {error}");
                }
            }
            Err(error) => {
                let _ = said.send(Err(said_by(error)));
            }
        });
    }

    fn each(
        list: Option<ICoreWebView2BrowserExtensionList>,
    ) -> windows::core::Result<Vec<(String, bool, ICoreWebView2BrowserExtension)>> {
        let mut found = Vec::new();
        let Some(list) = list else {
            return Ok(found);
        };
        unsafe {
            let mut count = 0u32;
            list.Count(&mut count)?;
            for at in 0..count {
                let extension = list.GetValueAtIndex(at)?;
                let mut id = PWSTR::null();
                extension.Id(&mut id)?;
                let mut on = BOOL(0);
                extension.IsEnabled(&mut on)?;
                found.push((take_pwstr(id), on.as_bool(), extension));
            }
        }
        Ok(found)
    }

    pub fn loaded(page: &Webview, said: Said<Vec<Loaded>>) {
        asking(page, said, |profile, said| unsafe {
            profile.GetBrowserExtensions(&ProfileGetBrowserExtensionsCompletedHandler::create(
                Box::new(move |done, list| {
                    let answer = done.and_then(|()| each(list)).map_err(said_by).map(|list| {
                        list.into_iter()
                            .map(|(id, on, _)| Loaded { id, on })
                            .collect()
                    });
                    let _ = said.send(answer);
                    Ok(())
                }),
            ))
        });
    }

    pub fn add(page: &Webview, folder: &std::path::Path, said: Said<()>) {
        let folder = HSTRING::from(folder.as_os_str());
        asking(page, said, move |profile, said| unsafe {
            profile.AddBrowserExtension(
                &folder,
                &ProfileAddBrowserExtensionCompletedHandler::create(Box::new(move |done, _| {
                    let _ = said.send(done.map_err(said_by));
                    Ok(())
                })),
            )
        });
    }

    pub fn turn(page: &Webview, id: String, turn: Turn, said: Said<()>) {
        asking(page, said, move |profile, said| unsafe {
            profile.GetBrowserExtensions(&ProfileGetBrowserExtensionsCompletedHandler::create(
                Box::new(move |done, list| {
                    let found = done.and_then(|()| each(list)).map(|list| {
                        list.into_iter()
                            .find(|(held, ..)| *held == id)
                            .map(|(_, _, extension)| extension)
                    });
                    let extension = match found {
                        Ok(Some(extension)) => extension,
                        // Not there to turn off or take away is what was asked.
                        Ok(None) if turn != Turn::On => return answer(said, Ok(())),
                        Ok(None) => return answer(said, Err("It is not in the browser.".into())),
                        Err(error) => return answer(said, Err(said_by(error))),
                    };
                    match turn {
                        Turn::Away => {
                            extension.Remove(&BrowserExtensionRemoveCompletedHandler::create(
                                Box::new(move |done| {
                                    let _ = said.send(done.map_err(said_by));
                                    Ok(())
                                }),
                            ))
                        }
                        Turn::On | Turn::Off => extension.Enable(
                            turn == Turn::On,
                            &BrowserExtensionEnableCompletedHandler::create(Box::new(
                                move |done| {
                                    let _ = said.send(done.map_err(said_by));
                                    Ok(())
                                },
                            )),
                        ),
                    }
                }),
            ))
        });
    }
}

#[cfg(not(windows))]
mod native {
    use super::*;

    const NONE: &str = "This computer's browser runs no extensions.";

    pub fn loaded(_page: &Webview, said: Said<Vec<Loaded>>) {
        let _ = said.send(Err(NONE.into()));
    }
    pub fn add(_page: &Webview, _folder: &std::path::Path, said: Said<()>) {
        let _ = said.send(Err(NONE.into()));
    }
    pub fn turn(_page: &Webview, _id: String, _turn: Turn, said: Said<()>) {
        let _ = said.send(Err(NONE.into()));
    }
}
