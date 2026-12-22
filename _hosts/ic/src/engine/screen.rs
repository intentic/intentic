//! THE OWNER'S WINDOWS SCREEN IN EVERY SANDBOX (2026-12-22, the owner: showing a sandbox's apps natively "should be the
//! default for every sandbox", the picture in a Browsers tab "might do as a fallback"). WSL gives each distro of an
//! account WSLg: a Wayland server whose windows Windows shows among its own, on the taskbar and on Alt+Tab. The engine's
//! distro has one too, so its folder is mounted read-only where Intentic OS mounts a sandbox's screen
//! (os/policy.rs `screen_volume`), and `on-screen` in the sandbox opens an app there without knowing which of the two it
//! draws on: no picture is encoded, and nothing is installed on Windows.
//!
//! - The FOLDER, not the socket: WSLg makes a new socket when its compositor starts again, and a container's bind of the
//!   old one would be of a file that is gone.
//! - Only WAYLAND, never WSLg's X display (`/mnt/wslg/.X11-unix`). A Wayland client sees its own windows and nothing
//!   else; every client of an X display can read every other's keys and picture, and every sandbox shares this one.
//! - Its SOUND never through WSLg's Pulse socket, which carries the PC's microphone too and takes orders from anyone who
//!   reaches it. Each sandbox gets a folder of its own, in which the engine's keeper makes a FIFO and plays what comes out
//!   of it (rootfs/intentic-engine, "SOUND FROM SANDBOX WINDOWS"), as Intentic OS does (os/screen/sound.rs).
//! - A PC without WSLg (`guiApplications=false`) mounts an empty folder, and the sandbox's apps open in a Browsers tab as
//!   they do on any computer that is neither this nor Intentic OS. A runner never gets it: nobody opens an app on one.
//! - `INTENTIC_SCREEN=off` in the environment of the ic that makes or updates a sandbox leaves the mount out.

use super::Kind;

/// Where a sandbox finds its owner's screen (`wayland-0` in it), on Intentic OS and here.
const SCREEN: &str = "/run/intentic/screen";
/// Where it finds the FIFO its windows' sound goes into; on Intentic OS that is in the screen folder itself.
const SOUND: &str = "/run/intentic/screen-sound";

/// WSLg's folder as our engine's distro has it, and a WSL distro's own dockerd its own.
const WSLG: &str = "/mnt/wslg/runtime-dir";
/// The same folder as Docker Desktop's engine reaches it (WSLg's own container notes name the path). Written from those
/// notes: no PC of ours ran it.
const WSLG_DOCKER_DESKTOP: &str = "/run/desktop/mnt/host/wslg/runtime-dir";

/// The mounts for one sandbox on `engine`, whose own Linux side has WSLg or not (`wslg_here`, asked only of a native
/// engine: a WSL distro's). Pure.
fn mounts(engine: Kind, wslg_here: bool, slug: &str) -> Vec<String> {
    let screen = match engine {
        Kind::Intentic => WSLG,
        Kind::DockerDesktop => WSLG_DOCKER_DESKTOP,
        Kind::Native if wslg_here => WSLG,
        Kind::Native => return Vec::new(),
    };
    let mut args = vec!["-v".to_string(), format!("{screen}:{SCREEN}:ro")];
    if engine == Kind::Intentic {
        args.extend([
            "-v".to_string(),
            format!("/run/intentic-engine/sound/{slug}:{SOUND}:ro"),
        ]);
    }
    args
}

/// The options that put the owner's Windows screen in a sandbox's run line; none on any other computer, for a runner, or
/// where it is turned off. Stamped afresh on every run, as the engine's other mounts are (`run_stamps`).
pub fn mount_args(slug: &str) -> Vec<String> {
    let off = std::env::var("INTENTIC_SCREEN").is_ok_and(|value| value.trim() == "off");
    if off || crate::runner::is_runner(slug) || !crate::sandbox::is_slug(slug) {
        return Vec::new();
    }
    let engine = if cfg!(windows) && crate::docker::intentic_engine_in_use() {
        Kind::Intentic
    } else {
        super::in_use()
    };
    #[cfg(target_os = "linux")]
    let engine = if super::host_disk::served_by_windows_engine() {
        Kind::Intentic
    } else {
        engine
    };
    mounts(engine, std::path::Path::new(WSLG).is_dir(), slug)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_windows_engine_mounts_wslgs_folder_where_intentic_os_mounts_the_screen() {
        assert_eq!(
            mounts(Kind::Intentic, false, "work"),
            [
                "-v",
                "/mnt/wslg/runtime-dir:/run/intentic/screen:ro",
                "-v",
                "/run/intentic-engine/sound/work:/run/intentic/screen-sound:ro"
            ]
        );
        assert_eq!(
            mounts(Kind::DockerDesktop, false, "work"),
            [
                "-v",
                "/run/desktop/mnt/host/wslg/runtime-dir:/run/intentic/screen:ro"
            ]
        );
    }

    #[test]
    fn a_linux_engine_mounts_it_only_in_a_wsl_distro_and_no_x_display_is_ever_shared() {
        assert!(mounts(Kind::Native, false, "work").is_empty());
        assert_eq!(
            mounts(Kind::Native, true, "work"),
            ["-v", "/mnt/wslg/runtime-dir:/run/intentic/screen:ro"]
        );
        for engine in [Kind::Intentic, Kind::DockerDesktop, Kind::Native] {
            let line = mounts(engine, true, "work").join(" ");
            assert!(!line.contains("X11") && !line.contains("Pulse"), "{line}");
        }
    }

    #[test]
    fn a_runner_gets_no_screen() {
        assert!(mount_args("runner-abc").is_empty());
        assert!(mount_args("../escape").is_empty());
    }
}
