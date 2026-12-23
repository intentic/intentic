//! A PAGE'S PROCESS IN A SANDBOX (2026-12-22, Linux). WebKitGTK can run each page's process apart from the computer:
//! nothing of the person's home but its cache folder, no network but through WebKit's own network process (which stays
//! outside), a filtered session bus. It is off unless the program asks (`webkit_web_context_get_sandbox_enabled` is 0 in
//! 2.54.3), and Tauri never does. The app's own pages could do without it. Intentic Browser opens any site, where a hole in
//! WebKit would otherwise be a hole in the person's account.
//!
//! Asked for through the environment (`WEBKIT_FORCE_SANDBOX`), since the context that has the setting is made inside
//! Tauri with its first web view already in it, and WebKit ends a program that changes the setting then.
//!
//! ONLY WHERE IT STARTS. WebKit builds the sandbox with bubblewrap and xdg-dbus-proxy, and a page whose sandbox fails has
//! no process at all. Ubuntu since 23.10 lets a program make user namespaces only when AppArmor names it, which our deb
//! does for this app (linux/apparmor); a container often allows none. So both are tried first, once, bubblewrap the way
//! WebKit runs it. Where they do not start, pages run as they did, and the log says so. Not in the AppImage, whose WebKit
//! is inside the image, where bubblewrap would not find it.

use std::process::{Command, Stdio};
use std::sync::OnceLock;

const FORCE: &str = "WEBKIT_FORCE_SANDBOX";
const DISABLE: &str = "WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS";

/// Whether [`choose`] set [`FORCE`] itself.
static SET: OnceLock<bool> = OnceLock::new();

/// Has WebKit sandbox its pages where this computer can. Before any thread starts.
pub fn choose() {
    // Already said, by the person or their system: theirs.
    if std::env::var_os(FORCE).is_some() || std::env::var_os(DISABLE).is_some() {
        return;
    }
    if std::env::var_os("APPIMAGE").is_some() {
        return;
    }
    match starts() {
        Ok(()) => {
            std::env::set_var(FORCE, "1");
            let _ = SET.set(true);
        }
        Err(why) => eprintln!("intentic: pages run without a sandbox here: {why}"),
    }
}

/// The variable this app set for its own WebKit, for a program it starts for the person to go without.
pub fn own_variable() -> Option<&'static str> {
    SET.get().map(|_| FORCE)
}

/// Whether the two programs WebKit's sandbox is made of start here: bubblewrap with what WebKit takes from it (namespaces
/// of its own, the network's among them), and the proxy that filters the session bus.
fn starts() -> Result<(), String> {
    let mut bwrap = Command::new("bwrap");
    bwrap
        .args(["--ro-bind", "/", "/", "--proc", "/proc", "--dev", "/dev"])
        .args(["--unshare-pid", "--unshare-net", "--unshare-uts", "true"]);
    ran(bwrap)?;
    let mut proxy = Command::new("xdg-dbus-proxy");
    proxy.arg("--version");
    ran(proxy)
}

/// Runs `command` to its end, answering what it said where that was not well.
fn ran(mut command: Command) -> Result<(), String> {
    let name = command.get_program().to_string_lossy().into_owned();
    let ran = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|error| format!("{name}: {error}"))?;
    if ran.status.success() {
        return Ok(());
    }
    let said = String::from_utf8_lossy(&ran.stderr);
    Err(match said.trim() {
        "" => format!("{name} ended with {}", ran.status),
        said => said.to_string(),
    })
}
