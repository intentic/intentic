# engined

A fork of [Kiri](https://github.com/libracoder/kiri) that the engine can run instead of dockerd: same Docker API,
containers start faster and keep running when the daemon crashes.

It is opt-in: `ic engine daemon engined` switches a PC, `ic engine daemon dockerd` switches back.

## Rules

- The patches are the source. Nothing of Kiri's is copied into this repository. Drop a patch once Kiri has it.
  Two are offered there and wait for an answer: [0001](https://github.com/libracoder/kiri/issues/1580) and
  [0003](https://github.com/libracoder/kiri/issues/1581).
- A version is compiled once. Changing the patches needs a new `revision` in [pins.toml](pins.toml).
- It has no swarm, plugins or `docker checkpoint`, and closes `io_uring` and vsock to every container.
- Apache 2.0, like Kiri. A build ships `LICENSE`, `NOTICE` and `CHANGES`, and not Kiri's name or logo as its own.

## Changing it

```sh
./build.sh source /tmp/engined    # Kiri at the pinned commit, one git commit per patch
./build.sh patches /tmp/engined   # write the commits back into patches/
./build.sh                        # the tarball, in _hosts/ic/dist-bin
```

For a newer Kiri, set its version and commit in pins.toml before `patches`, and `revision` back to 1. Try a build on a PC
with `ic engine daemon engined --from <tarball>`.

## Key files

- [patches/](patches): what we change, one subject per patch, with the reasons.
- [pins.toml](pins.toml): the Kiri commit it is built from.
- [build.sh](build.sh): the build, and patches to source and back.
