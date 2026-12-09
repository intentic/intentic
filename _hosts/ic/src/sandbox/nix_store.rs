use crate::sandbox::labels::{create_volume, Kind};

/* THE SANDBOX'S OWN NIX STORE (2026-12, prototype). `environment nix` in a sandbox (the sandbox image's
bin/environment-nix.mjs) keeps CLIs and toolchains from nixpkgs in a store at /nix, on storage of the sandbox's own, so
an image update finds every package where it was and a change applies without a rebuild. Nix refuses a symlinked store,
so /nix must be a mount. This is it: a named volume per sandbox, mounted on every container ic creates or recreates for
it, through the run contract's extra mounts (`--mounts`), which every image's run command already takes. An image from
before it, or one that never runs `environment nix`, holds an empty volume and nothing else changes.

Not one volume for every sandbox on the machine: root in one sandbox could rewrite store paths another one runs.

What follows the other volumes and what does not:
- labelled `volume-nix` and named `intentic-nix-<slug>`, made by `make` the way connect.rs makes the run contract's three;
- removed with the sandbox and swept as its leftover (trash.rs data_volumes, tidy.rs, uninstall), counted as its disk
  (engine/disk_consumers.rs);
- carried by a move to another device like every named volume the container mounts (device_move reads the mounts),
  except to a computer of another processor, which makes it empty instead (device_move/mod.rs, "THE NIX STORE…");
- NOT in a backup (backup.rs reads /work and /history only) and NOT held by the swap's storage check (storage.rs): the
  store is rebuilt from the workspace's own declaration (.intentic/config/nix/, pinned by its flake.lock), so losing it
  costs a download, never data. The sandbox does that by itself: a start that finds packages declared and no profile for
  them, or a store built for another processor, rebuilds it in the background (`environment nix boot`). A rollback onto
  an image whose run line lacks it is therefore never refused for it. */

pub const MOUNT: &str = "/nix";
pub const PREFIX: &str = "intentic-nix-";

pub fn volume(slug: &str) -> String {
    format!("{PREFIX}{slug}")
}

/// The `--mounts` entry for `slug`'s container. Pure.
pub fn mount(slug: &str) -> String {
    format!("{}:{MOUNT}", volume(slug))
}

/// Makes the volume with ic's labels unless it exists: docker would otherwise make it unlabelled on the run. The name when
/// THIS call made it, so a first setup that fails can take it away again (connect.rs remove_made).
pub fn make(slug: &str) -> Option<String> {
    let name = volume(slug);
    create_volume(&name, slug, Kind::VolumeNix).then_some(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sandbox::storage;

    #[test]
    fn each_sandbox_mounts_a_store_of_its_own_at_nix() {
        assert_eq!(mount("sandbox-abc"), "intentic-nix-sandbox-abc:/nix");
        assert_ne!(mount("sandbox-abc"), mount("sandbox-def"));
        let argv: Vec<String> = ["run", "-v", &mount("sandbox-abc"), "img"]
            .iter()
            .map(|arg| arg.to_string())
            .collect();
        assert_eq!(
            storage::mounted_at(&argv, MOUNT).as_deref(),
            Some("intentic-nix-sandbox-abc")
        );
    }

    #[test]
    fn the_swap_storage_check_does_not_hold_the_store() {
        // Rebuilt from the workspace's declaration, it may come or go with an image without refusing the swap.
        assert!(!storage::DATA_DESTINATIONS.contains(&MOUNT));
    }
}
