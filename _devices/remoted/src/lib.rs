//! intentic-remoted: a person's terminals and screens on one of the owner's computers, and its sound and cameras for
//! the sandbox itself, served over one uplink per linked sandbox. `main.rs` is the command line; everything else is here so the
//! integration tests can stand the pieces up on their own.

pub mod audio;
pub(crate) mod blocking;
pub mod camera;
#[cfg(target_os = "linux")]
pub(crate) mod child;
pub mod config;
pub mod control;
pub mod daemon;
pub mod file_watch;
pub mod http;
pub mod media;
pub mod service;
pub mod status;
pub mod term;
pub mod token;
pub mod uplink;

pub use terminals::environments;

/// The release this binary is, stamped by the build (`INTENTIC_REMOTED_VERSION`); `0.0.0` for a source build, as the
/// machine agent's own.
pub const VERSION: &str = match option_env!("INTENTIC_REMOTED_VERSION") {
    Some(version) => version,
    None => "0.0.0",
};
