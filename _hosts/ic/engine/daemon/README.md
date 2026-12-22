# engined

A fork of [Kiri](https://github.com/libracoder/kiri) that the engine can run in dockerd's place: the same Docker API, and
containers that start in a tenth of the time and outlive a crash of their daemon.

It is a choice and not the default. `ic engine daemon engined` puts a PC's engine on it and `ic engine daemon dockerd` puts
it back ([ic's side](../../src/engine/daemon.rs), [the keeper's](../rootfs/intentic-engine)).

## Why a fork

Kiri is one Rust daemon and one small agent where Docker has dockerd, containerd, a shim for each container, runc and
docker-proxy. Most of what our engine lost against it was in the hand-offs between those, which no setting of dockerd's
removes. Kiri as it is could not take dockerd's place here for three reasons, and each is a patch in
[patches/](patches):

1. **Its containers ended with it.** A crash of the daemon stopped every container. Now the agent, their parent, stays:
   it holds their networks and reads their output until the next daemon takes over.
2. **A build of ours needs its own name.** Kiri's authors ask forks for one, and signing and shipping are ours to do.
3. **It could not be started as dockerd is.** It now takes dockerd's flags, serves TLS to clients with a certificate, and
   leaves out what Kiri does beyond Docker (names for containers on ports 80 and 443, update checks, crash reports).

A fourth is for WSL alone: `--gpus=all` is served from the CDI spec [the keeper](../rootfs/intentic-engine) writes, as
dockerd does it, so a container gets `nvidia-smi` and does not get the GPU driver on its library path.

Someone who runs Kiri as Kiri sees no change from the first three, so each could go upstream. None has been offered yet.

## What it gains

Medians of one engine on each daemon in turn, on omen (Windows 11, 2026-12-22), measured from Windows with `docker.exe`,
whose own start is 40 to 90 ms of each figure:

| | engined | dockerd 29.9 |
|---|---|---|
| `docker run --rm alpine true` | 90 ms | 999 ms |
| `docker run -p` until Windows reaches the port | 561 ms | 1236 ms |
| `docker exec` | 47 ms | 124 ms |
| `docker stop` | 44 ms | 442 ms |
| the daemon's memory with 6 containers | 17–21 MB | 176 MB |
| new connections to a published port while the daemon crashes or is updated | none failed | wait 1.5–3 s |

With the PC at full load from other work it was 160 ms against 1846 for `docker run --rm`. Copying files in, writing to a
volume and builds after the first are as fast on either.

## What to know before using it

- **No sandbox of ours has lived on it yet.** It was tried with small containers, Compose, Docker in Docker, builds and
  the GPU, for hours and not for weeks.
- **It has its own storage.** Images, volumes and containers made on dockerd are not on it, and the other way round.
  Changing the daemon moves nothing: what was there is back when it is changed back.
- **The first build takes longer.** BuildKit is part of dockerd; here it is a container (`buildx_buildkit_kiri-build0`)
  whose image is fetched at the first build, from the internet.
- **It answers as Docker 28.** `docker version` says 28.0.0 with API 1.48, whatever dockerd's version is.
- **An open connection to a published port ends with the daemon**, which carries those to `127.0.0.1`, as docker-proxy
  does. A new one waits for the next daemon, for less than a tenth of a second. Connections between containers and out to
  the internet are not touched.
- **A killed daemon can lose its last few milliseconds of a container's log.** A stop that is asked for loses none.
- **`io_uring` and vsock are closed to every container**, a privileged one and one with `seccomp=unconfined` too. Kiri holds
  that as its boundary to the host.
- **A mounted `/var/run/docker.sock` goes stale** when the daemon is replaced, as dockerd's does: the container holds the
  old socket until it is started again.
- **Swarm, plugins and `docker checkpoint` are not there**, and the answer to each says so.

## Changing it

The patches are the source: nothing of Kiri's is copied into this repository.

```sh
./build.sh source /tmp/engined      # Kiri at the pinned commit, a git commit for each patch
# change it there, amend or add commits; `git rebase --onto <newer commit> <pinned commit>` for a newer Kiri
./build.sh patches /tmp/engined     # write the commits back into patches/
./build.sh                          # engined-<version>-x86_64.tar.gz in _hosts/ic/dist-bin
```

For a newer Kiri, set its version and commit in [pins.toml](pins.toml) before `patches`, and `revision` back to 1. A new
daemon takes over running containers only from an agent that speaks its protocol (`PROTOCOL` in Kiri's `kiri-proto`);
from any other it ends them and starts them again.

Try a build on a PC with `ic engine daemon engined --from <tarball>`. With `IC_ENGINE_DISTRO` set to another name, `ic
engine install` first makes a second engine that shares nothing with the real one.

There is no release of engined to fetch yet: `ic` asks for a build (`--from`).

## Licence

Kiri is under the Apache License 2.0, and so are the patches. A build carries Kiri's `LICENSE` and `NOTICE` and a `CHANGES`
file that says what we changed. It must not carry Kiri's name or logo as its own.

## Key files

- [patches/](patches): what we change in Kiri, one subject a patch, with the reasons in each.
- [pins.toml](pins.toml): the Kiri commit it is built from.
- [build.sh](build.sh): the build, and the way from patches to source and back.
