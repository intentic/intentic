//! A WAYLAND SOCKET OF THE ENGINE'S OWN, for the container it is in (container.rs): through it a program draws its windows
//! and hears what is pressed in them, and sees no other window, takes no picture of the screen and types into nothing
//! (`security-context-v1`, as `ic os screen serve` does for the sandboxes). Sway names every window that came through it by
//! [`ENGINE`], which no client can claim.

use std::io::{self, ErrorKind};
use std::os::fd::{AsFd, OwnedFd};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::Path;
use wayland_client::globals::{registry_queue_init, GlobalListContents};
use wayland_client::protocol::wl_registry::{self, WlRegistry};
use wayland_client::{delegate_noop, Connection, Dispatch, QueueHandle};
use wayland_protocols::wp::security_context::v1::client::wp_security_context_manager_v1::WpSecurityContextManagerV1;
use wayland_protocols::wp::security_context::v1::client::wp_security_context_v1::WpSecurityContextV1;

/// What sway calls the windows of (`sandbox_engine`): none of a sandbox's two (the sway-ipc crate's `SANDBOX_ENGINE`), whose
/// frames and rules the browser's have none of.
pub const ENGINE: &str = "dev.intentic.browser";

struct Said;

impl Dispatch<WlRegistry, GlobalListContents> for Said {
    fn event(
        _: &mut Self,
        _: &WlRegistry,
        _: wl_registry::Event,
        _: &GlobalListContents,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
    }
}

delegate_noop!(Said: ignore WpSecurityContextManagerV1);
delegate_noop!(Said: ignore WpSecurityContextV1);

/// Has this session's compositor take connections at `at`, for as long as what comes back is held. What is connected by
/// then stays so.
pub fn open(at: &Path) -> io::Result<OwnedFd> {
    let connection = Connection::connect_to_env().map_err(io::Error::other)?;
    let (globals, mut queue) =
        registry_queue_init::<Said>(&connection).map_err(io::Error::other)?;
    let manager: WpSecurityContextManagerV1 = globals
        .bind(&queue.handle(), 1..=1, ())
        .map_err(io::Error::other)?;
    match std::fs::remove_file(at) {
        Err(error) if error.kind() != ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    let listener = UnixListener::bind(at)?;
    listener.set_nonblocking(true)?;
    // It listens until the other end of this is closed, which this process alone holds.
    let (held, theirs) = UnixStream::pair()?;
    let context = manager.create_listener(listener.as_fd(), theirs.as_fd(), &queue.handle(), ());
    context.set_sandbox_engine(ENGINE.into());
    context.set_app_id(super::CLASS.into());
    context.commit();
    context.destroy();
    queue.roundtrip(&mut Said).map_err(io::Error::other)?;
    Ok(held.into())
}
