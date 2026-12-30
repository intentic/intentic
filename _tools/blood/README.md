# blood

The pinned [Blood](https://blood-lang.org) compiler, and what it needs to build this repository's Blood packages for every platform they ship to.

```sh
eval "$(_tools/blood/setup.sh)"           # installs what is missing, once per machine, and puts blood on PATH
blood check _shared/awslc && blood test _shared/awslc
_tools/blood/build.sh linux-x64-musl ic.main dist/ic-linux-amd64
```

Blood is new and promises no compatibility before 1.0. So the compiler is pinned by checksum and moves only on purpose, and a part is judged by its tests, not by having compiled.

## Decisions every Blood package here keeps

- **Cryptography is AWS-LC, never Blood's own**, which its authors say is unaudited and which has no post-quantum key exchange. Every hash of a secret, signature, seal and handshake goes through [awslc](../../_shared/awslc).
- **Servers are event loops**, on [reactor](../../_shared/reactor), not a thread per connection. A protocol is a state machine over bytes that never touches a socket, so its tests need none.
- **Keys a stranger picks go in `std.SecureMap`.** `Map` and `Set` hash without a seed, so chosen keys can make them crawl.
- **Shipped programs are built for `BLOOD_CPU=generic`.** Blood's default needs a processor of 2013 or later, and people run these on older ones.
- **A native library comes through a C shim of our own**, one flat function per thing we need, with lengths checked on the C side.
- **JSON whose other end is serde, or was built against it, goes through [jsonx](../../_shared/jsonx).**

## What still exists in Rust too

Blood has no target for x86-64 Android ([blood#335](https://github.com/anomalyco/blood/issues/335)), so [mobile-core](../../_editor/mobile-core) keeps its Rust for emulators. The desktop app is a Tauri program and builds the Rust of [pq-suite](../../_shared/pq-suite) and [ic](../../_hosts/ic)'s small crates. In those folders `x.blood` and `x.rs` are the same thing twice: change both.

## Key files

- [setup.sh](setup.sh) — installs the compiler, zig where the machine has none, and prints the environment to build with.
- [pins.env](pins.env) — the versions and checksums of the compiler and of every C library built from source.
- [cc.sh](cc.sh) — the C driver Blood calls: which linker, C library and headers each target gets.
- [linux_rt.c](linux_rt.c) — memory functions and 128-bit division that every Linux program gets instead of zig's slow ones.
- [build.sh](build.sh) — one entry point for one target, as it ships.
- [native.sh](native.sh) — what the scripts that build a pinned C or C++ library for a package share: fetching, compilers per
  target, the archive. A package's own `build.sh` sources it.

## How a target is linked

Blood writes LLVM output and leaves compiling and linking to a C driver it reads from `BLOOD_CC`, which here is `cc.sh`.

- The machine's clang compiles Blood's output for every target. A package's own C is compiled against the target's headers.
- zig links for Linux (either C library, and glibc 2.28 when `INTENTIC_GLIBC` says so) and for macOS, from any Linux.
  Intel Macs are linked by LLVM's `ld64.lld`, since zig leaves no room for a signature there. Blood does not promise them
  ([blood#179](https://github.com/anomalyco/blood/issues/179)) and no program of ours has been run on one.
- Windows links against the SDK `cargo xwin` keeps, with the C runtime inside the program: a fresh Windows has no `VCRUNTIME140.dll`.
- Android links with the NDK's clang.

## Surprises

- A package that another one lists in `deps` is no program: Blood refuses a `main` in it that brings the machine
  (`std.sys.Host`, an `extern service`). A program whose code others use is a small package of its own beside it, as
  [_hosts/os/base/program](../../_hosts/os/base/program) is. `test_deps` do not count.
- `build.sh` gives each target a store of its own under `.blood/`, or under the folder `BLOOD_STORES` names. Before 0.0.28 two
  commands against one store ended each other ("superseded by a newer owner"); since then they can share one.
- An older Blood does not read the store of a newer one, and says only "the compiler store could not be read". Delete
  `.blood/` after going back to a commit that pins one. The other way round works.
- Blood keeps its store in the home, where it outlives a deleted checkout, unless `--db` says otherwise. `setup.sh` makes `blood`
  a function that does. `BLOOD_DB` may not name a folder in a checkout.
- `blood cache prune` ignores `--db` for its object cache: it empties the one in your home, which every checkout shares.
- Blood refuses a musl build without a sysroot holding `crt1.o` and four other names, then leaves the C library to the
  driver. `setup.sh` makes empty files of those names, and `cc.sh` takes them out of the link again.
- A clang from Nix links the system's C library but names Nix's loader, and the program dies before `main`; `cc.sh` names the
  system's.
- zig's own `memset`, `memcmp` and `strlen` take a byte at a time, and a program on musl gets them, or one on glibc that divides a
  128-bit number, as AWS-LC does. `cc.sh` links `linux_rt.c` ahead of them. `nm -D <program> | grep memset` printing nothing on
  a glibc build means that they are back. Its test is [tests/linux_rt.c](tests/linux_rt.c), and says how to run it.
- A program that starts others names `posix_spawn_file_actions_addchdir_np`, which glibc has since 2.29, and would not start on 2.28.
  `linux_rt.c` has one that asks the system's as it is called, and says `ENOSYS` where there is none.
- Windows' `emmintrin.h` only declares what Microsoft's compiler knows by itself. clang's own headers have to come before the
  SDK's, or a library with SIMD intrinsics compiles without a word and does not link.
- A `Dep` path must be a real folder in the checkout: Blood refuses a symlink.
