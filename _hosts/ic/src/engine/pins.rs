//! Pinned upstream versions for the intentic-engine rootfs and prefetch sizes. Keep in sync with `engine/pins.toml`.
#![cfg_attr(not(windows), allow(dead_code))]

pub const ENGINE_VERSION: &str = "1.3.0";

pub const DOCKER_CLI_VERSION: &str = "29.9.0";

pub const DOCKER_LINUX_URL: &str =
    "https://download.docker.com/linux/static/stable/x86_64/docker-29.9.0.tgz";
pub const DOCKER_LINUX_SHA256: &str =
    "33e1ab8b63d14bca449f7a3d30d7f6aa669daa544e60a86b17fec87f61afe2b4";

pub const DOCKER_CLI_URL: &str =
    "https://download.docker.com/win/static/stable/x86_64/docker-29.9.0.zip";
pub const DOCKER_CLI_SHA256: &str =
    "e3ff5d2e4cd1ad7e1c9bcb76f0df28a84853c43416a915323f08659d8487ad83";

pub const TARBALL_NAME: &str = "intentic-engine-1.3.0-x86_64.tar.gz";

/// `intentic-engine-1.3.0-x86_64.tar.gz` from `engine/build.sh` on 2026-12-22 (61M: docker 29.9.0, with apk packages, passt, socat
/// and xfsprogs included).
pub const DISTRO_TARBALL_BYTES: u64 = 63_773_347;
/// `docker-29.9.0.zip` from download.docker.com, measured in the build sandbox.
pub const DOCKER_CLI_ZIP_BYTES: u64 = 49_716_206;

/// `docker buildx` for the Windows CLI above. The static zip ships `docker.exe` alone, and Docker 29's `docker build` IS
/// buildx: with `DOCKER_BUILDKIT=1` (docker.rs `stream`, which every image build needs) the CLI refuses to build without
/// it, "BuildKit is enabled but the buildx component is missing or broken" — every environment rebuild on a fresh PC
/// failed that way (2026-11-09). The digest is GitHub's own for the release asset; the release's checksums.txt lists no
/// Windows files.
pub const DOCKER_BUILDX_WINDOWS_URL: &str =
    "https://github.com/docker/buildx/releases/download/v0.38.0/buildx-v0.38.0.windows-amd64.exe";
pub const DOCKER_BUILDX_WINDOWS_SHA256: &str =
    "b39784aed5b3f9b24d1971bbcbad8c8206033fa63ed4fea82c9141728fe0ea26";
/// `buildx-v0.38.0.windows-amd64.exe`, as GitHub lists the asset.
pub const DOCKER_BUILDX_WINDOWS_BYTES: u64 = 70_038_568;

/// The engine cache's copy of the Windows CLI, named by its version: a cached older zip is never resumed into a newer
/// one (a resumable download takes the bytes already there as the start of the new file).
pub fn cli_zip_name() -> String {
    format!("docker-cli-{DOCKER_CLI_VERSION}.zip")
}

/// The engine cache's copy of the static Linux bundle `ic engine update` installs, named by its version for the same
/// reason.
pub fn linux_tgz_name() -> String {
    format!("docker-linux-{}.tgz", docker_linux_version())
}

/// The version of that bundle, off its address: what the engine's dockerd is after an update.
pub fn docker_linux_version() -> &'static str {
    DOCKER_LINUX_URL
        .rsplit('/')
        .next()
        .and_then(|file| file.strip_prefix("docker-"))
        .and_then(|file| file.strip_suffix(".tgz"))
        .unwrap_or("pinned")
}

/// `docker compose` for a WSL distro the engine serves (`ic engine wsl enable`).
pub const DOCKER_COMPOSE_URL: &str =
    "https://github.com/docker/compose/releases/download/v5.6.0/docker-compose-linux-x86_64";
pub const DOCKER_COMPOSE_SHA256: &str =
    "40343e21ca777173e69cff5dbafeb37c6f81f3b0d57d9e597f036e95eb63e76a";
/// `docker buildx` for a WSL distro the engine serves.
pub const DOCKER_BUILDX_URL: &str =
    "https://github.com/docker/buildx/releases/download/v0.38.0/buildx-v0.38.0.linux-amd64";
pub const DOCKER_BUILDX_SHA256: &str =
    "4fe4cc38adf48169132749b6ca22a990928db0118e3407584ee553723115d287";

/// The build of engined, our fork of Kiri, this ic goes with: engine/daemon/pins.toml's Kiri and `revision`. Every release
/// attaches it (_tools/scripts/build/build-engined.sh).
pub const ENGINED_VERSION: &str = "0.3.4-intentic.2";
pub const ENGINED_NAME: &str = "engined-0.3.4-intentic.2-x86_64.tar.gz";

/// The engine cache's name for a pinned download: its URL's last segment, which carries its version.
pub fn cached_name(url: &str) -> String {
    url.rsplit('/').next().unwrap_or("download").to_string()
}

/// The folder in the engine cache an install unpacks the Windows CLI's zip into.
pub const CLI_EXTRACT: &str = "docker-cli-extract";

/// Whether `name` is a download the engine cache keeps under its version, of a version this build does not pin: nothing
/// asks for it by that name any more. A file the cache never named is not. Pure.
pub fn superseded(name: &str) -> bool {
    const VERSIONED: [(&str, &str); 6] = [
        ("intentic-engine-", "-x86_64.tar.gz"),
        ("engined-", "-x86_64.tar.gz"),
        ("docker-cli-", ".zip"),
        ("docker-linux-", ".tgz"),
        ("buildx-v", ".windows-amd64.exe"),
        ("buildx-v", ".linux-amd64"),
    ];
    let pinned = [
        TARBALL_NAME.to_string(),
        ENGINED_NAME.to_string(),
        cli_zip_name(),
        linux_tgz_name(),
        cached_name(DOCKER_BUILDX_WINDOWS_URL),
        cached_name(DOCKER_BUILDX_URL),
    ];
    VERSIONED
        .iter()
        .any(|(head, tail)| name.starts_with(head) && name.ends_with(tail))
        && !pinned.iter().any(|pin| pin == name)
}

pub fn prefetch_total_bytes() -> u64 {
    DISTRO_TARBALL_BYTES + DOCKER_CLI_ZIP_BYTES + DOCKER_BUILDX_WINDOWS_BYTES
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn tarball_name_matches_engine_version() {
        assert!(TARBALL_NAME.contains(ENGINE_VERSION));
    }

    #[test]
    fn cached_downloads_are_named_by_their_version() {
        assert_eq!(
            cli_zip_name(),
            format!("docker-cli-{DOCKER_CLI_VERSION}.zip")
        );
        assert_eq!(
            linux_tgz_name(),
            format!("docker-linux-{DOCKER_CLI_VERSION}.tgz")
        );
        assert!(DOCKER_CLI_URL.contains(DOCKER_CLI_VERSION));
        assert_eq!(
            cached_name(DOCKER_COMPOSE_URL),
            "docker-compose-linux-x86_64"
        );
        assert!(cached_name(DOCKER_BUILDX_URL).contains("v0.38.0"));
        assert_eq!(
            cached_name(DOCKER_BUILDX_WINDOWS_URL),
            "buildx-v0.38.0.windows-amd64.exe"
        );
    }

    #[test]
    fn only_a_download_of_another_version_is_superseded() {
        for pinned in [
            TARBALL_NAME.to_string(),
            ENGINED_NAME.to_string(),
            cli_zip_name(),
            linux_tgz_name(),
            cached_name(DOCKER_BUILDX_WINDOWS_URL),
            cached_name(DOCKER_BUILDX_URL),
            // Named without its version, so the one copy is replaced in place.
            cached_name(DOCKER_COMPOSE_URL),
        ] {
            assert!(!superseded(&pinned), "{pinned}");
        }
        for old in [
            "intentic-engine-1.1.0-x86_64.tar.gz",
            "engined-0.3.4-intentic.0-x86_64.tar.gz",
            "docker-cli-29.5.0.zip",
            "docker-linux-29.5.0.tgz",
            "buildx-v0.30.0.windows-amd64.exe",
            "buildx-v0.30.0.linux-amd64",
        ] {
            assert!(superseded(old), "{old}");
        }
        for not_ours in ["lock", "notes.txt", "docker-cli-extract", "backup.zip"] {
            assert!(!superseded(not_ours), "{not_ours}");
        }
    }

    fn pin_value(toml: &str, key: &str) -> String {
        let prefix = format!("{key} = \"");
        toml.lines()
            .find(|line| line.starts_with(&prefix))
            .and_then(|line| line.strip_prefix(&prefix))
            .and_then(|rest| rest.strip_suffix('"'))
            .unwrap_or("")
            .to_string()
    }

    #[test]
    fn pins_toml_matches_rust_constants() {
        let toml = include_str!("../../engine/pins.toml");
        for (key, value) in [
            ("engine_version", ENGINE_VERSION),
            ("docker_tgz_sha256", DOCKER_LINUX_SHA256),
            ("docker_cli_zip_sha256", DOCKER_CLI_SHA256),
            ("docker_compose_url", DOCKER_COMPOSE_URL),
            ("docker_compose_sha256", DOCKER_COMPOSE_SHA256),
            ("docker_buildx_url", DOCKER_BUILDX_URL),
            ("docker_buildx_sha256", DOCKER_BUILDX_SHA256),
            ("docker_buildx_windows_url", DOCKER_BUILDX_WINDOWS_URL),
            ("docker_buildx_windows_sha256", DOCKER_BUILDX_WINDOWS_SHA256),
        ] {
            let needle = format!("{key} = \"{value}\"");
            assert!(toml.contains(&needle), "engine/pins.toml missing {needle}");
        }
        let alpine_sha = pin_value(toml, "alpine_sha256");
        assert_eq!(alpine_sha.len(), 64, "alpine_sha256 in pins.toml");
        assert!(
            alpine_sha.chars().all(|c| c.is_ascii_hexdigit()),
            "alpine_sha256 must be hex"
        );
        let _ = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("engine/pins.toml");
    }
    /// The engine's own build of engined and the one this ic asks its release for are one version, and that version is
    /// these patches: the release hands on the build it made before for as long as the version is the same.
    #[test]
    fn engined_is_the_build_its_pins_and_patches_say() {
        let toml = include_str!("../../engine/daemon/pins.toml");
        assert_eq!(
            ENGINED_VERSION,
            format!(
                "{}-intentic.{}",
                pin_value(toml, "kiri_version"),
                pin_value(toml, "revision")
            )
        );
        assert_eq!(
            ENGINED_NAME,
            format!("engined-{ENGINED_VERSION}-x86_64.tar.gz")
        );
        let folder = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("engine/daemon/patches");
        let mut patches: Vec<PathBuf> = std::fs::read_dir(folder)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .collect();
        patches.sort();
        let all: Vec<u8> = patches
            .iter()
            .flat_map(|patch| std::fs::read(patch).unwrap())
            .collect();
        assert_eq!(
            crate::util::sha256_hex(&all),
            pin_value(toml, "patches_sha256"),
            "`engine/daemon/build.sh patches` writes it, and says when `revision` has to be raised"
        );
    }
}
