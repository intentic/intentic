---
name: environment
description: Install an app so it stays (`environment install`), or add packages, toolchains or SDKs to the image with steps the owner approves. Use when asked to install an app or a runtime install won't last.
---

# Sandbox environment (overlay Dockerfile)

You run inside a container built from `ghcr.io/intentic/sandbox:stable`. Anything you install at
runtime outside `/work` is lost when the container is recreated. To extend the environment permanently,
propose custom Dockerfile steps: the owner reviews and approves them, then a rebuild recreates the sandbox
(`/work` persists).

## Check what's already here first

The image is not bare, and reaching for an install before looking wastes a lot of a turn. Baked in every
profile:

- **Toolchain**: git (+ git-lfs), tmux, zsh, make/g++, python3 with **pip and venv** (`python` works too),
  node 26 (which runs `.ts` files directly: `tsx` is a shim over it), pnpm/npm.
- **Python libraries**: **PyYAML** and **Pillow** are baked, so `import yaml` and `from PIL import Image`
  work with no venv. They are the only two; anything else still needs pip inside a venv.
- **Python projects**: `uv` (+ `uvx`), `ruff` and `pyright` ride the `python` feature pack, which the standard
  image bakes — so `uv sync` installs a `pyproject.toml` project, and the daemon checks every `.py` edit with
  ruff (plus pyright where the project's `.venv` resolves). On an image without that pack the daemon says a
  python project is `unsupported` and reports edits as unchecked rather than guessing; adding it back is the
  pack, not a hand-written step.
- **Python and ML caches** are already set, one per kind, in `.intentic/local/cache/`: `UV_CACHE_DIR` (`uv`),
  `PIP_CACHE_DIR` (`pip`), `HF_HOME` (`huggingface`), `TORCH_HOME` (`torch`), `CUDA_CACHE_PATH` (`cuda`). Use them
  rather than a cache per tool, and don't set `UV_LINK_MODE=copy`: a venv in `.intentic/local/cache/<tool>/` then
  hardlinks every wheel out of the one uv cache, so five venvs with torch hold torch once, and one Hugging Face cache
  holds a model once for every tool that loads it. Put a tool's own install and venv in its own
  `.intentic/local/cache/<tool>/`: Settings → Storage lists each such folder and can clean it.
- **First-party CLIs**: `intentic`, `lsp`.
- **Search & data** (ripgrep, `jq`, `yq` (YAML, for shell pipelines) in Python just `import yaml`),
  sqlite3, xmllint, file, tree.
- **Network**: curl, wget, rsync, openssh, ss/ip, netstat/ifconfig, lsof, fuser, ping, traceroute, dig/host,
  nc, socat.
- **Process & files**: ps/top, killall/pstree, strace, patch, less, nano/vi, diff, hexdump/xxd/column,
  unzip/zip, tar with gzip/xz/zstd/bzip2, sponge, envsubst, uuidgen, bc, dos2unix.

The heavier features are FEATURE PACKS that ride the image profile: the standard sandbox image also bakes
**Chromium with browser tools** (`mcp__browser__browser_navigate`, `mcp__browser__browser_take_screenshot`, …: load
them with ToolSearch; never install a browser yourself), a dormant Docker Engine, the provider CLIs
(`codex`, `opencode`, `cli-proxy-api`). On a minimal (core) image each arrives through
its capability's own fragment on an owner rebuild: never propose an overlay for those; enabling the
capability composes it automatically. A few packs ride no profile and no capability because few sandboxes need
them: `office` (LibreOffice and poppler, what `fileq render` draws documents with, ~335 MB). Ask for one by name
with `environment propose office --pack --why "…"`: it files that pack's own steps (never hand-copy them), and
answers at once when the image already bakes it.

Check with `command -v <tool>` before assuming something is missing. If a staple that belongs in that list is
genuinely absent, it is worth proposing below: the list above grew from exactly that.

The final overlay (`.intentic/local/environment.approved.Dockerfile`) is COMPOSED BY THE DAEMON from three parts:
the pinned `FROM`, the enabled capabilities' fragments (daemon-owned: never copy or touch these), and the
owner-approved custom section. You propose ONLY custom-section content.

## Install an app by name: `environment install`

When the owner asks for an app or a system package by name ("install GIMP", "I want inkscape here"), or the task
plainly needs one permanently, do not `apt-get install` it and do not write a draft: run

```sh
environment install gimp --why "the owner edits screenshots here"
environment list            # the apps declared this way: approved or still proposed, installed here or not
environment remove gimp     # uninstall it now and take its step back out of the image
```

`install` puts the Debian package into this container at once, so it works right away, and the daemon files its
step for the image straight after: the same draft and card `environment propose` makes, approved by the owner (or
at once by Comfort guardrails) and built in by the next rebuild, so a rebuild or recreate brings it back. It
answers without waiting for that card: exit 3, the usual answer, means installed and working now, with the step
waiting for approval or a rebuild; exit 0 means nothing more to do (the image already has it); exit 2 means apt
failed and nothing was declared (the apt lines are on stdout). The name is the Debian package's: `apt-get update &&
apt-cache search <words>` finds it. `remove` withdraws a step nobody approved yet on the spot; approved steps come
out on a card of their own (or by the guardrails), and it uninstalls nothing the image came with unless
`environment install` put it there.

Flathub apps (`org.gnome.…` refs) are not offered: Flatpak installs them in a sandbox container, but bubblewrap
cannot start them there without `--privileged`. Install the Debian package of the same app instead. For an app Debian
does not carry but its maker packages (Discord is `discord`, Slack `slack-desktop`, VS Code `code`; the help lists them
all), `environment install` fetches the maker's own package. The Apps view starts each with what it needs here; from a
shell, Electron apps want `--disable-dev-shm-usage`, and Slack, Element and ONLYOFFICE refuse root, so put
`unshare --user --map-user=1000 --map-group=1000 --` before them. If there is neither package, say so rather than
reaching for Flatpak, a snap or an AppImage.

## CLIs and toolchains from nixpkgs: `environment nix`

Every new sandbox image misses every layer of the overlay (below), so each Intentic update installs the whole
environment again, and any change to it recreates the container. A Nix profile does neither: its packages live in this
sandbox's own store at `/nix`, which no image update touches, and a change switches the profile in place, so the
commands are on PATH in this shell and every other at once. No approval card and no rebuild: like a runtime
`apt-get install` it runs as the container's root and changes nothing outside this sandbox.

```sh
environment nix add ripgrep cargo-nextest   # declare and switch; a failed build leaves everything as it was
environment nix remove cargo-nextest
environment nix list                        # declared packages, and whether the running generation has each
environment nix generations                 # every generation with what it carried
environment nix rollback                    # the previous generation, with its declaration put back; kept for a day at most
environment nix clean                       # keep only the current generation, delete what nothing uses (runs daily by itself)
environment nix switch                      # rebuild from the declaration after editing it by hand
```

Names are nixpkgs attributes (https://search.nixos.org/packages: `python3Packages.requests`, `nodejs_22`). The
declaration is the workspace's `.intentic/config/nix/`: `packages.nix` (`add`/`remove` edit only the list between its
marker lines; a hand-written expression goes after the end marker), `config.nix` (nixpkgs settings) and `flake.lock`,
which pins nixpkgs: the one this image's Intentic packages (below) were built and cached against, relocked at every
switch, so it moves with Intentic updates and never between them (give nixpkgs a url of its own in `flake.nix` to pin it
apart). It travels with the workspace, so another sandbox of it builds the same profile with one
`environment nix switch`. Every checkout shares this one folder and git ignores it, so a delete there is everyone's: a
missing `packages.nix` is put back from the profile, and wanting no packages means an empty list, not no file. The first
use installs Nix itself into the store (about 20 seconds). The profile's `bin/` sits after Intentic's own commands and before Debian's on PATH: a Nix toolchain wins over the image's Debian one but
never shadows `environment`, `agents` or the other Intentic CLIs in `/usr/local/bin`. The flip side: a command the image
itself ships in `/usr/local/bin` (`jq`, `rg`) still runs the image's copy after `add`, which says so; call the profile's
by its full path then. `nix` itself is on PATH right after it (flakes on), for `nix shell`, `nix develop` and
`nix search nixpkgs <words>`.

**Intentic's own packages** are there too, for what nixpkgs lacks or lags: `environment nix add intentic.codex` (or
`intentic#codex`). The provider CLIs at the versions this image pins (`codex`, `opencode`, `kimi`, `pi`, `translator`;
`devin`, `grok-build`, `muse` and `cursor-sdk` are unfree), `intentic.rust` (stable Rust with rustfmt, clippy, rust-src
and the Android and Windows targets), `intentic.flutter` (3.47.7), `intentic.android-sdk` (platforms 36 and 37.0, NDK,
emulator, API 31's image; licensed, and it sets `ANDROID_HOME` for every shell and turn) and `intentic.tauri` (Tauri 2's
Linux build environment: add it beside `intentic.rust` and `cargo build` a Tauri app from the profile, no dev shell).
A Rust toolchain declared here (`intentic.rust`, `rustc`, `cargo`, `rustup`, rust-overlay's `rust-bin.…`, fenix) gets the
shared compiler cache too, the `rust-cache` pack below, but only from the next rebuild on: the pack lives in the image
overlay, so the Environment card shows a rebuild pending until then (unless the overlay already installs Rust and
carries the pack). Tools such as `rust-analyzer` or `cargo-xwin` alone do not count.

**Nix or the overlay?** Nix for CLIs, language toolchains and SDKs (Rust, Go, Node, Python with libraries, JDKs,
Flutter, the Android SDK through `androidenv`, linters, cloud CLIs): that is most of what the overlay used to carry, and
none of it reinstalls on an update. The overlay for what Nix cannot give a Debian container: GPU drivers and CUDA
matched to the host, system services and anything that must sit in `/etc` or `/usr`, vendor `.deb`s, packages missing
from nixpkgs, and libraries a Debian program (one not from Nix) must load. `environment propose <tool>` asks nixpkgs
first: where it has a package of that name, nothing is filed and the answer (exit 4) is the `environment nix add` to run
instead. Propose again with `--overlay` only when the tool is one of the overlay's cases above.

What to know first:
- **Unfree and licensed packages are refused** until `config.nix` says otherwise (`allowUnfree = true;`, and
  `android_sdk.accept_license = true;` for the Android SDK). Setting one accepts those terms for the owner: say so in
  your reply rather than doing it silently.
- **Building C against Nix libraries**: a Nix compiler finds Nix libraries through pkg-config, which the profile carries
  `.pc` files for, but nothing points it there by default. Export `PKG_CONFIG_PATH=/nix/var/nix/profiles/intentic/lib/pkgconfig`
  for that build, or better, give the project a `flake.nix` dev shell and build in `nix develop` (for Tauri,
  `intentic.tauri` already carries a pkg-config that finds WebKitGTK and the rest). Never mix: a Debian compiler
  linking a Nix library (or the reverse) builds a binary that fails at run time on the other's glibc.
- **GUI and OpenGL programs** from Nix cannot see the image's Mesa drivers: they start on llvmpipe at best, or fail with
  `libGL`/`MESA-LOADER` errors. Wrap them with `nixGL` (`nix run github:nix-community/nixGL#nixGLMesa -- <program>`),
  or keep GUI apps in the overlay (`environment install`).
- **Where the store lives**: on the sandbox's own Nix volume, which ic mounts from the sandbox's first update or restart
  through ic after this arrived. Before that, a privileged container binds `/history/nix` onto `/nix` instead, at once
  and at every boot. An unprivileged container without the volume says Nix is unavailable: use the overlay meanwhile.
  `environment nix list` says which one this is. Once the store has been on its volume, a container started without it
  (by an ic of 1.444.0 or older) has its store detached, not lost: `list` says so, and `add`, `switch` and the rest stop
  rather than build a second store. Nothing to fix from inside: the packages come back with a restart or rebuild through
  an ic newer than 1.444.0, which means updating the Intentic agent on the computer that runs the sandbox (tell the
  owner). The sandbox refuses to ask an older ic for a rebuild, update or rollback in the first place.
- **After a move or a lost store**: when the sandbox starts with packages declared but no profile for them, or with a
  store built for another kind of processor (moved between an x86 and an ARM computer), it rebuilds the profile from the
  declaration in the background; `/history/logs/environment-nix-restore.log` follows it, and a tool from the profile is
  missing until it finishes. `environment nix add` meanwhile waits for it rather than racing it.
- **Disk**: the first profile costs about 0.8 GB (Nix, nixpkgs' source, the build tools a profile needs); each package
  then costs its own closure. Measured on an 8-thread machine (2026-12): Rust, Tauri's libraries, clang, a JDK, Flutter
  and an Android SDK with an emulator and one system image came to a 17.5 GB closure and a 20-minute first switch (the
  Android parts are fetched from Google and unpacked locally; everything else comes from the cache). A later switch
  that only adds a CLI takes under a minute. Once a day `environment nix clean` keeps the current generation alone and deletes
  every store path nothing uses, a `nix shell`'s one-off packages included; programs already running keep theirs.
- The drift sweep never drafts an overlay step for what the profile already provides.

### Moving overlay blocks to Nix

A sandbox made before the profile still has its CLIs and toolchains as hand-written blocks of the image, and every
Intentic update installs them again. When the owner asks you to move them (the Environment card's **Move to Nix** opens
you with that brief), move each block that Nix can carry, one at a time:

1. `environment retire --check` lists every approved block and the commands (with where each runs from now) and
   variables it gives, with what the profile already gives. A block that reads as the image's alone (a GPU stack, a
   service, a container engine, a vendor `.deb` or repository, an app installed by name) is marked so. Leave it there
   unless you know better.
2. Add what replaces each block with `environment nix add`. Prefer Intentic's packages for the heavy ones
   (`intentic.rust`, `intentic.tauri`, `intentic.android-sdk`, `intentic.flutter`). Mind licences (above) and say which
   you accepted. Look for a missing command's package with `nix search nixpkgs <words>` or search.nixos.org: cargo-xwin
   needs `clang-cl`, which `llvmPackages.clang-unwrapped` has and plain `clang` does not.
3. Prove the workspace works without the block before it goes. Run the workspace's own builds and tests the way its CI
   does, with only the profile's toolchain. The image's copy still wins wherever it sits ahead of the profile on PATH
   (`/usr/local/bin`, a directory the block's `ENV PATH` adds), so drop those directories from `PATH` for the check, or
   call the profile's commands by full path.
4. `environment retire <block> --by <attr>[,<attr>] --why "…"` asks the owner to take the block out (or their guardrails
   say yes). The daemon refuses, filing nothing, until every attribute is declared and built and every command and
   variable the block gives comes from the profile. Name one the workspace does without (`rustup` when `intentic.rust`
   replaces it), or one the base image has anyway, in `--without`, and say why in `--why`. A cache variable such as
   `XWIN_CACHE_DIR` is worth keeping: left behind, the tool falls back to a folder under `/root` that every rebuild wipes.
5. Record a block that stays with `environment retire <block> --keep --why "…"` (bun pinned to the release job's
   version, a GPU driver), so the card stops offering it.

The image changes only with the next rebuild, after the last retirement, so batch them: retire every block you moved,
then end your turn. Under the owner's guardrails the rebuild starts by itself once no agent is mid-turn and nobody is at
the editor. Sooner, or otherwise, it is the owner's **Rebuild** on the Environment card: say so. If the computer running the sandbox has an Intentic agent of
1.444.0 or older, that rebuild is refused until it is updated, since it would detach the store.

## Hardware it needs: `environment hardware`

What no image can carry: a GPU, the least memory a computer has in all, the processor type.

```sh
environment hardware                               # what is asked for now, and what this sandbox lacks of it
environment hardware gpu memory=32G processor=x64   # replaces what was asked for
environment hardware --clear
```

A runner known to lack any of it is given no work, and `sandboxes create --definition` is refused on such a computer. It is
kept in `.intentic/config/environment.hardware.json`, travels in a sandbox.toml, and needs no approval or rebuild.

## How to propose

A plain runtime install usually needs NO proposal from you: the daemon records image-scoped installs, watches
what the live container has that the image did not put there, and drafts the overlay step itself once the same
tool recurs across sessions. An app asked for by name is `environment install`'s (above). Draft manually when the
need is known NOW (waiting for recurrence would waste sessions), or when the step is more than a package name —
build flags, an ENV, a download the daemon cannot infer.

1. Write your steps to `.intentic/config/environment.d/<tool>.Dockerfile`: one file per thing you need, named after
   it (`ffmpeg.Dockerfile`, `rust.Dockerfile`), then run `environment propose <tool> --why "…"` (below). Do NOT
   write `.intentic/config/environment.Dockerfile`: the daemon composes that from your drafts plus the
   already-approved custom section, and writing it directly would clobber a parallel agent's request and drop
   steps the owner already approved. Naming the file after the tool also means another agent needing the same
   one converges on your entry instead of duplicating it.
2. `RUN` and `ENV` lines only: NO `FROM` (the daemon owns the base image; a proposal containing one is
   rejected), no `# intentic:runtime` lines (reserved for capability fragments), and no `USER`, `ENTRYPOINT`,
   `CMD`, `EXPOSE`, `WORKDIR`, or `COPY` (there is no build context). Never put secrets in it.
3. Install into system paths, not `/work`: the workspace volume mounts over `/work` and hides anything
   the image put there.
4. Steps must be self-contained: install (and clean up) your own build deps, capability fragments purge
   theirs, so don't rely on another layer's compilers.
5. **Mount the build caches — this is the one rule with teeth.** Every `RUN` that installs with apt must
   carry both apt cache mounts, and must NOT delete `/var/lib/apt/lists` (see below for why). Every `RUN`
   that compiles with cmake must mount ccache and route the compilers through it. Every `curl` download
   retries (`curl -fsSL --retry 5 --retry-all-errors … -o <file>`) into a file, never a pipe, so one dropped
   connection does not fail the rebuild. The published packs are held to the same rules by
   `_tools/checks/build-cache-mounts.mjs`; copy the shapes below verbatim.

### Why the mounts matter more than they look

This overlay is `FROM` the sandbox image. When a new sandbox image is published, that image's digest changes,
which invalidates **every layer of this overlay** — so on each update the sandbox reinstalls its entire
environment from scratch, and the bill grows with every tool anyone has ever added. One measured rebuild spent
19 minutes recompiling a GPU llama.cpp and 14 more downloading 175MB of Debian packages, none of whose recipes
had changed.

The layer miss is unavoidable: the image underneath genuinely did change. Re-downloading the bytes and
recompiling the same objects is not. A cache mount survives the miss, and it is never committed to the image,
so the cache costs nothing in image size — which is why the old `rm -rf /var/lib/apt/lists/*` is now both
harmful (it empties the cache the next rebuild would have read) and pointless (the lists never reach a layer).

Example (apt packages):

```dockerfile
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends build-essential
```

Example (Rust toolchain):

```dockerfile
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends build-essential
RUN --mount=type=cache,target=/root/.cargo/registry \
    curl -fsSL --retry 5 --retry-all-errors https://sh.rustup.rs -o /tmp/rustup.sh \
    && sh /tmp/rustup.sh -y --profile minimal && rm -f /tmp/rustup.sh
ENV PATH="/root/.cargo/bin:${PATH}"
```

**Write no compiler-cache lines into a Rust recipe.** Wherever the overlay installs a Rust toolchain, or the Nix
profile declares one (`environment nix`, above), the daemon composes the `rust-cache` pack into the overlay, ahead of
the custom section, by itself: sccache, a `rustc-cached` wrapper as `RUSTC_WRAPPER` (through a link named `sccache`, so
the C and C++ a build script compiles with the cc crate is cached as well), and one cache at `/history/cache/sccache`
(30 GB cap) that every checkout's builds read and fill, so a new conversation's first
build takes the dependencies other checkouts already compiled instead of compiling them again. It outlives a restart,
and Settings → Storage counts it as a build cache. It caches library crates; proc-macros, build scripts, binaries and
the workspace's own crates still compile in each checkout. A recipe that sets its own `RUSTC_WRAPPER` keeps it and gets
no pack. A recipe written from this skill between 2026-11-03 and 2026-11-17 may still carry its old sccache lines,
which start ONE server shared by every conversation; an isolated conversation sees its own checkout at `/work` and that server builds the checkout
that started it, so builds there fail with "extern location for … does not exist". If you meet that, propose the same
block without its sccache lines and the pack takes over after the rebuild. Don't share one `CARGO_TARGET_DIR` between
checkouts either: Cargo locks a target directory per build and keys its fingerprints by path, so two conversations
building at once block each other or rebuild each other's crates, and one removed checkout's output disappears from
under the other.

Example (anything built with cmake — the ccache mount is what makes a rebuild cheap):

```dockerfile
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    --mount=type=cache,target=/root/.cache/ccache \
    apt-get update && apt-get install -y --no-install-recommends cmake ccache g++ \
    && cmake -S /tmp/src -B /tmp/build -DCMAKE_BUILD_TYPE=Release \
        -DCMAKE_C_COMPILER_LAUNCHER=ccache -DCMAKE_CXX_COMPILER_LAUNCHER=ccache \
    && cmake --build /tmp/build -j \
    && apt-get purge -y cmake ccache && apt-get autoremove -y
```

Other package managers take the same treatment where they have a cache directory worth keeping:
`/root/.cargo/registry` for cargo (`$CARGO_HOME/registry` when you set `CARGO_HOME`), `/root/.npm` for npm,
`/root/.cache/pip` for pip. A `cargo install` also keeps its compile: give it a target directory on a mount
(`--mount=type=cache,id=cargo-target-<crate>,target=/var/cache/cargo-target` and
`CARGO_TARGET_DIR=/var/cache/cargo-target cargo install …`), and the rebuild links instead of compiling ~200 crates.

### A heavy toolchain: install it once, copy it out on every rebuild

A cache MOUNT keeps downloads, but a toolchain that is itself gigabytes (an Android SDK with its NDK and system image,
Flutter with its precache, rustup's toolchains) still downloads in full on every update, because the install is what
writes it. For those, install into the image once, keep a copy in a cache mount, and on every later rebuild copy the
copy out: no network, no compile, only a local copy. This is the shape; copy it and change the four marked things:

```dockerfile
# (1) the mount id names the tool; (2) KEY names everything that decides what gets installed: a version, a package
# list, a URL. Change the recipe and the key changes with it, so a stale copy is never reused; (3) the paths the
# install writes; (4) the install itself.
RUN --mount=type=cache,id=toolchain-flutter,target=/var/cache/toolchain,sharing=locked \
    set -eu; \
    key="$(printf '%s' 'flutter 3.47.7 precache android' | sha256sum | cut -c1-16)"; \
    cache="/var/cache/toolchain/$key"; \
    if [ -e "$cache/.complete" ]; then \
        cp -a "$cache/flutter" /opt/flutter; \
    else \
        rm -rf /var/cache/toolchain/* /opt/flutter; \
        curl -fsSL --retry 5 --retry-all-errors -o /tmp/flutter.tar.xz \
            https://storage.googleapis.com/flutter_infra_release/releases/stable/linux/flutter_linux_3.47.7-stable.tar.xz; \
        tar -xJf /tmp/flutter.tar.xz -C /opt && rm -f /tmp/flutter.tar.xz; \
        /opt/flutter/bin/flutter precache --android; \
        mkdir -p "$cache" && cp -a /opt/flutter "$cache/flutter" && touch "$cache/.complete"; \
    fi
```

What to know before using it:
- **Only the paths you copy come back.** Anything else the install writes (`/etc/gitconfig`, a file under `/root`, a
  shell profile) is NOT replayed on a reuse: do those steps after the `fi`, so they run both times.
- **A floating version needs a key that floats with it.** `stable`, `latest` or an unversioned URL would freeze at
  whatever was cached first; derive the key from what upstream publishes instead (rustup:
  `curl -fsSL https://static.rust-lang.org/dist/channel-rust-stable.toml.sha256`), so a new release installs fresh.
- `rm -rf /var/cache/toolchain/*` on a miss drops the previous version, so the cache holds one copy per mount id.
- The cache lives in the Docker builder of the machine that rebuilds, and Docker may evict it when its disk is
  short: that costs one full install, never a wrong one. It does cost the toolchain's size again in that builder.
- Apt packages are not this case: the apt mounts already make them cheap.

6. **Don't hand-write a fragment for a tool the sandbox already packs.** If the thing you need is one of the
   feature packs (a browser, llama.cpp, a Docker engine), enabling its capability composes it for
   you — and on an image that already bakes it, composes nothing at all and needs no rebuild. A copied
   fragment is a second pin that drifts from the pack's, and on a standard image it builds the same binary a
   second time.

## Ask for it: `environment propose`

```sh
environment propose ffmpeg --why "to cut the demo video for the pull request"
# reads .intentic/config/environment.d/ffmpeg.Dockerfile; --file <path> or --file - (stdin) for another source
```

The daemon checks the steps first (a `FROM`, a forbidden instruction or an apt install without its cache mounts
is refused on the spot, with the reason), files them, and puts them on a card in this chat, where the owner
reads them and approves or declines. The command answers like every ask: exit 0 when the running container
already has the approved steps, exit 1 when refused or declined, and exit 3 while it waits, which is the usual
case, since approving is followed by a rebuild. Once the container runs the approved image, the sandbox
continues this conversation by itself (`needs` lists what is still waiting). Exit 2 means no verdict was
reached: the error is on stdout.

The owner can also take a tool out again (**Remove from environment** on the Environment card). A draft the owner
already answered (approved, removed or declined) is not proposed again when a copy of it applies with your work, so
a removed tool stays removed. If the task truly needs it back, say why and run `environment propose` again: that
is the only way to re-ask for the same steps.

## A tool's own state (its login, its config) across rebuilds

A rebuild keeps only the volumes: `/work`, `/history` and Docker's. Everything a tool writes under `/root`
(`~/.zcode`, `~/.config/<tool>`, a CLI's login token) is in the container's own layer and is gone after every
rebuild, so the owner signs that tool in again each time. Baking the tool into the image does not change this.

To keep it, put the state on the `/history` volume and point the tool at it from the image:

1. Move what the tool has now onto the volume, which survives: `mkdir -p /history/home && mv ~/.zcode
   /history/home/.zcode` (or `mkdir -p /history/home/.zcode` when there is nothing yet).
2. If the tool reads a variable for its config directory (check its docs: `ZCODE_HOME`, `XDG_CONFIG_HOME`,
   `CODEX_HOME`...), propose an `ENV` step setting it: `ENV ZCODE_HOME=/history/home/.zcode`.
3. Otherwise propose a symlink of the DIRECTORY: `RUN ln -sfn /history/home/.zcode /root/.zcode`. Link the
   directory, never a single file: a tool that saves a file by renaming a temporary over it replaces a file
   symlink with an ordinary file and silently stops persisting.

`/history` is this sandbox's own volume: it is not in the workspace's git and does not travel in a bundle,
which is right for a login. Tell the owner the tool keeps its sign-in from the next rebuild on.

## Meanwhile

Keep going with the task: proposing is not a blocking handover. Use a workaround if one exists, and say
plainly which parts stay unavailable until the rebuild rather than pretending they work.

The owner approves on the card in the chat (or on the platform's **Sandbox page → Environment card**, which
lists the same drafts). Approving is theirs alone; the rebuild only runs outside this container, and who runs
it depends on where the sandbox lives. On a HOSTED sandbox (a machine the platform runs, `SANDBOX_VM=1` in this container's env) the
owner presses **Rebuild now** on that card (**Update now** while a newer release waits too: one press brings
both) and the platform builds it on a machine of its own, which takes a
few minutes and counts against the sandbox's awake hours. On a sandbox the owner runs themselves, the rebuild happens on their machine — and
**if that machine is connected as a device, it is yours to run** once they have approved: `list_sandboxes`
finds this sandbox by its slug there, and `swap_sandbox` rebuilds the approved environment. Doing so restarts
this container and therefore ends your turn, so say that first and get a yes; with no device connected, the
Environment card's own button (or the command it shows) is the owner's. Until the rebuild, the new tools are
not available: say so instead of retrying. A capability that extends the image (VPN, a network disk, a browser
connector, Docker) and an extension with tools of its own compose their fragments automatically: never propose an overlay
for those, just point at the same card.

**Apply without restart.** When the change only adds steps, an app's, a tool's or an extension's, to the ones this sandbox
already runs (no step edited or removed, no `# intentic:runtime` line, no new base), a sandbox on the owner's own machine can take it without
restarting: the Environment card and the tool's card in the chat offer **Apply now** first, and on a connected device `swap_sandbox` with
`op: "apply"` and the approved hash does the same. The device builds the overlay as a rebuild would, then puts only
the new files into the running container, so nothing restarts and your turn goes on. What it installs is there for
every command at once; environment variables its `ENV` lines set reach programs started afterwards (a new terminal, the
next turn), while shells already open, yours included, keep the old values. If the device refuses, it says why, and
the rebuild is the way. A hosted sandbox always rebuilds.

## Docker Engine problems are the Docker capability's options, not an overlay

Some failures inside the nested engine look like missing tooling and are not: they are switches on the
**Docker capability** (`/capabilities` → Docker). Never propose an overlay for these, and never edit the
user's files to route around them. Ask for the switch on a card instead, which shows the change and what it
costs (a rebuild, a dockerd restart) and applies it with one press: `capabilities request docker --set gpu=on
--why "…"`, or `--set registryMirror=…`, `--set insecureRegistries=…`, `--set addressPool=…`.

- `could not select device driver "nvidia" with capabilities: [[gpu]]` → **GPU access**. Needs an NVIDIA GPU
  and nvidia-container-toolkit on the machine the sandbox runs on, plus a rebuild. Do NOT delete a
  `driver: nvidia` reservation from their compose file to make the error go away: it "works", runs everything
  on CPU, and hides that it did. Say in your `--why` that on a Windows PC this GPU is the owner's DISPLAY GPU,
  shared through WSL: a GPU hang there freezes or powers off their computer (rog, 2026-11-02).

## The host GPU, once GPU access is on

Nothing in the sandbox uses the GPU unless it asks: a command gets it through `gpu-run <command…>` (the whole GPU,
no wall limit unless `--timeout`), and every other process, browsers
included, runs on the CPU: the sandbox pins OpenGL to llvmpipe and Vulkan to lavapipe for all of them, so a project
needs no `soft.sh` of its own and nothing to unset. `gpu-run --status` says whether the GPU is there, whether GPU
work is paused, and what renders where (a Vulkan program still lands on lavapipe through gpu-run when the image has
no Dozen driver for a WSL GPU). For a real GPU this sandbox cannot give, `gpu-run --on <device> -- <command>` builds
and runs this checkout on one of the owner's computers (`devices exec`, below its own `--help`). The owner
can give it to every agent command instead (settings `gpu.shells: "all"`, the Overview's Host GPU switch); then
`gpu-run --cpu -- <command>` runs one command on the CPU again (a snapshot test), with no `env -u LD_LIBRARY_PATH`. After
the computer reports a GPU reset (LiveKernelEvent 141/117/116, Display 4101) the sandbox pauses GPU work and
gpu-run refuses until the owner resumes it from the Overview: do not route around it by setting
`LD_LIBRARY_PATH=/usr/lib/wsl/lib` yourself. Never start a browser here with GPU flags (`--ignore-gpu-blocklist`,
`--enable-unsafe-webgpu`, `GALLIUM_DRIVER=d3d12`); real GPU rendering of a web page belongs in the owner's own
browser on their device.
- pulls failing or crawling on a metered/air-gapped link → **Registry mirror**.
- `http: server gave HTTP response to HTTPS client` from a LAN registry → **Insecure registries**.
- containers up, but internal/VPN hosts unreachable from them → **Container address pool**. Docker's default
  subnet collides with the route, and the giveaway is that everything else still works.

The last three apply on a dockerd restart (seconds, no rebuild) but the restart stops whatever the engine is
running; the card says so before the press, and your `--why` should say what is running that it would stop. Say which parts of the task are blocked meanwhile.
