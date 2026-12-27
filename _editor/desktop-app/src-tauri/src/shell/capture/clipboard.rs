//! The clipboard of the screen, by `wl-copy`: it holds what was copied for as long as nothing else is, whichever window has
//! the keyboard.

use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

fn hold(kind: &str, what: &[u8]) -> Result<(), String> {
    let failed = |error: std::io::Error| format!("The clipboard did not take it: {error}");
    let mut child = Command::new("wl-copy")
        .args(["--type", kind])
        .stdin(Stdio::piped())
        // It goes on in the background with whatever it was given here, for as long as it holds the clipboard.
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(failed)?;
    let mut to = child.stdin.take().ok_or("The clipboard took no input.")?;
    to.write_all(what).map_err(failed)?;
    drop(to);
    let ended = child.wait().map_err(failed)?;
    if ended.success() {
        Ok(())
    } else {
        Err("The clipboard did not take it.".into())
    }
}

pub fn picture(png: &[u8]) -> Result<(), String> {
    hold("image/png", png)
}

pub fn text(text: &str) -> Result<(), String> {
    hold("text/plain;charset=utf-8", text.as_bytes())
}

/// A file as file managers copy one: pasted, it is the file.
pub fn file(path: &Path) -> Result<(), String> {
    let url = url::Url::from_file_path(path).map_err(|()| "That file has no address.")?;
    hold("text/uri-list", format!("{url}\r\n").as_bytes())
}
