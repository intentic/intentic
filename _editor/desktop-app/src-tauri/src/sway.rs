//! sway's IPC, on the session's own socket (`SWAYSOCK`, which the session hands this app): for the screen the app draws there
//! (shell/places.rs), the windows in its tabs (shell/programs.rs) and its cards (windows/system_settings.rs). The framing is the
//! one copy this app and `ic`'s screen service share (`_hosts/ic/sway-ipc`).

use std::io;
use std::os::unix::net::UnixStream;
use std::path::PathBuf;

use serde_json::Value;

pub use intentic_sway_ipc::{
    read_frame, EVENT_BINDING, EVENT_OUTPUT, EVENT_WINDOW, EVENT_WORKSPACE, GET_OUTPUTS, GET_TREE,
    GET_WORKSPACES,
};

fn socket() -> io::Result<PathBuf> {
    std::env::var_os("SWAYSOCK")
        .map(PathBuf::from)
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "No desktop session"))
}

pub fn request(kind: u32, payload: &str) -> io::Result<Value> {
    intentic_sway_ipc::request(&socket()?, kind, payload)
}

/// Every window there is, the scratchpad's included.
pub fn tree() -> io::Result<Value> {
    request(GET_TREE, "")
}

/// A command list; Err unless sway ran all of it, and Err with no sway to ask.
pub fn command(command: &str) -> io::Result<()> {
    intentic_sway_ipc::command(&socket()?, command)
}

pub fn subscribe() -> io::Result<UnixStream> {
    intentic_sway_ipc::subscribe(&socket()?, &["binding", "output", "window", "workspace"])
}
