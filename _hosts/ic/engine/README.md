# intentic-engine rootfs

The small WSL2 distro that runs Docker for intentic sandboxes on a Windows PC.

It is Alpine with Docker's static binaries. `ic` writes the keeper script, [rootfs/intentic-engine](rootfs/intentic-engine),
into the distro before every start, so a keeper change ships with `ic` and needs no new rootfs. The daemon is `dockerd`
unless the owner chose [engined](daemon/README.md) with `ic engine daemon engined`.

## Rules

- Each daemon keeps its own images, volumes and containers. Changing daemon carries only intentic's sandboxes across.
- The engine runs in its own network namespace, so it and a person's own Docker in another distro leave each other alone.
- The engine's VHDX is kept dense, never sparse: a sparse one fragments until NTFS refuses writes.
- Do not set `LD_LIBRARY_PATH` for a GPU sandbox. Every process in it would start using the owner's display GPU.
- `ic engine update` replaces only the Docker binaries, so data in the distro stays. A new layout needs a new
  `engine_version` in [pins.toml](pins.toml).

## Its disk

Every sandbox and compose project writes to the distro's one disk. The keeper holds back a ballast file (2% of the disk,
2 to 10 GiB) and deletes it when the disk is nearly full, so databases and clean-up still have room to work.
`ic engine disk` reads the disk and can free space. It never removes a volume.

WSL reads up to 8 MiB around every page a program touches. The keeper lowers that to 512 KiB on every disk of the PC's WSL.

## Logs

`/var/log/intentic-engine.log` (keeper and dockerd), `/var/log/intentic-pasta.log` and
`/var/log/intentic-forwards.log`, inside the distro.

## Key files

- [rootfs/intentic-engine](rootfs/intentic-engine): the keeper (network, ports, disk, GPU, shutdown).
- [../src/engine/](../src/engine): ic's side: install, move, compact, relay.
- [pins.toml](pins.toml): the versions the rootfs is built from.

## Build

```sh
bash _hosts/ic/engine/build.sh _hosts/ic/dist-bin
```
