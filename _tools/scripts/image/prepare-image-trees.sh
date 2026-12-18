#!/usr/bin/env bash
# Build the sandbox image's payload OUTSIDE Docker: compile the baked packages with turbo (warm cache —
# in CI this replays release:verify's work instead of re-compiling the monorepo inside a cacheless container),
# prune each to a production tree under .image-out/, and fetch the baked dictation model once (it survives re-runs
# here). The Dockerfile consumes .image-out as the named build context `trees`, so its own layers are pure COPYs.
#   bash _tools/scripts/image/prepare-image-trees.sh
set -euo pipefail
. "$(dirname "$0")/../lib/repo-root.sh"
. "$(dirname "$0")/../lib/docker-config.sh"
. "$(dirname "$0")/../lib/buildkit-retry.sh"
cd "$(repo_root)"
# The starter build below is a docker build, as netd's is: the same fix for a credential helper this shell cannot run.
docker_config_without_missing_helpers

out=.image-out

# Derive build filters from these payload lists: TREE deploys production dependencies; BUNDLE copies self-contained dist output.
# Both must compile first; stale dist directories on retained runners can hide a missing build until a fresh checkout.
# lsp/ocr arrive through the sandbox dependency tree and are symlinked there, avoiding duplicate deployments.
TREES="
@intentic/sandbox:$out/sandbox
@intentic/cli:$out/cli
@intentic/ext-discord:$out/extensions/discord
@intentic/ext-imap:$out/extensions/imap
@intentic/ext-slack:$out/extensions/slack
@intentic/ext-telegram:$out/extensions/telegram
@intentic/ext-whatsapp-agent:$out/extensions/whatsapp-agent
@intentic/ext-google-workspace:$out/extensions/google-workspace
@intentic/ext-microsoft-365:$out/extensions/microsoft-365
"
# The extensions whose dist the image needs: onlyoffice's backend bundle (dist/server.js, the manifest's `server`) and
# the browser engine's editor page it serves (dist/editor/editor.js), connectors' backend bundle (dist/server.js, the
# npm and GitHub release watch checks), chatgpt's (dist/server.js, the ChatGPT kit's tools), pipelines' (dist/server.js,
# main's fix agent and the Pipelines board's backend, 2026-11-26), product-health's (dist/server.js, the PostHog
# poll) and (2026-12-15) forge-inbox's (dist/server.js, the Issues & PRs board's rounds), which the daemon's extension
# host runs in every sandbox. The feature backends (deployments, knowledge, and
# since 2026-12-14 network, repo-apps and visitor-chat) are not here: they install from the registry, as e-urzad and
# prawo do. The copy loop below carries each entry.
BUNDLES="onlyoffice connectors chatgpt pipelines product-health forge-inbox"

filters=()
for entry in $TREES; do filters+=(--filter="${entry%%:*}"); done
for ext in $BUNDLES; do filters+=(--filter="@intentic/ext-$ext"); done
pnpm turbo run build "${filters[@]}"

# Regenerate the deploy trees but PRESERVE the cached model dir (and its completeness marker).
rm -rf "$out/sandbox" "$out/cli" "$out/extensions" "$out/layers" "$out/editor-copy"
# Each tree pruned out of the same content-addressed store into a directory of its own — which is what a store
# is for, so they are pruned at once rather than one after another (1m26s in series, measured in the images job
# of pipeline 2725042409, and paid again by the release).
pids=()
for entry in $TREES; do
    pnpm --filter "${entry%%:*}" deploy --prod "${entry#*:}" &
    pids+=("$!")
done

failed=0
for pid in "${pids[@]}"; do
    wait "$pid" || failed=1
done
[ "$failed" -eq 0 ] || { echo "one or more deploy trees failed to build" >&2; exit 1; }

# Which source the daemon was built from, for its /health and startup line (src/system/boot/build-info.ts): every
# working-tree build is version 0.0.0, so the commit is what tells whether a fix is live. A checkout with uncommitted
# changes says so, since its commit alone would claim code it does not hold. Inside dist/, beside the code it names: a
# dev sandbox mounts its checkout's dist over the image's, and a stamp beside package.json then named the image's commit
# for the checkout's code.
commit="$(git rev-parse HEAD 2>/dev/null || true)"
if [ -n "$commit" ] && ! git diff --quiet HEAD 2>/dev/null; then commit="$commit-dirty"; fi
printf '{"commit":"%s","builtAt":"%s"}\n' "$commit" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$out/sandbox/dist/build-info.json"

# The bundles. They are COMPILED OUTPUT, and compiled output reaches the image only through this context: the
# root build context excludes **/dist (.dockerignore, since the first commit), so a COPY of these straight from
# the repo tree resolves to nothing — docker fails the build with "not found" on a path that is sitting right
# there in the checkout, which is exactly how this shipped broken.
for ext in $BUNDLES; do
    src="_extensions/$ext/dist"
    [ -d "$src" ] || { echo "$src is missing — the turbo build above did not produce ext-$ext's bundle" >&2; exit 1; }
    mkdir -p "$out/extensions/$ext"
    cp -R "$src" "$out/extensions/$ext/dist"
done

# Prune browser-only onnxruntime-web and the Codex binary; the Codex pack owns its pinned install, including in composed overlays.
# Remove dangling dependency symlinks after pruning.
# Also remove @cursor/sdk and platform packages: its licence does not grant redistribution in published images.
# The Cursor pack installs the matching pin on the owner's machine; the daemon loads it dynamically so core images still boot.
rm -rf "$out"/sandbox/node_modules/.pnpm/onnxruntime-web@*
rm -rf "$out"/sandbox/node_modules/.pnpm/@openai+codex@*
rm -rf "$out"/sandbox/node_modules/.pnpm/@cursor+sdk@*
rm -rf "$out"/sandbox/node_modules/.pnpm/@cursor+sdk-*
find "$out/sandbox/node_modules" -xtype l -delete

# onnxruntime-node ships its native binding for EVERY OS and CPU in one package (bin/napi-v*/<os>/<cpu>), and pnpm
# has no say in it: measured in 1.344.0, darwin/arm64 86 MiB, win32/arm64 70, win32/x64 64 and the other linux CPU
# 25, so ~245 MiB of every image could never load. The binding resolves bin/napi-v*/<process.platform>/<process.arch>,
# and this tree is already this machine's CPU only (its sharp, sherpa-onnx and claude-agent-sdk platform packages are
# pnpm's pick for the host), so the host's arch is the one to keep, exactly as for those.
arch="$(node -p process.arch)"
for bin in "$out"/sandbox/node_modules/.pnpm/onnxruntime-node@*/node_modules/onnxruntime-node/bin/napi-v*; do
    [ -d "$bin/linux/$arch" ] || { echo "$bin has no linux/$arch binding to keep" >&2; exit 1; }
    for platform in "$bin"/*/*; do
        [ "$platform" = "$bin/linux/$arch" ] || rm -rf "$platform"
    done
    rmdir "$bin"/* 2>/dev/null || true
done

# The daemon's own TypeScript source and its tests: 29 MiB of every image (12 of it tests) that nothing at run time
# reads. The daemon runs dist/, and the `@intentic/src` export condition that points at source is a build-tool
# condition the image's node never sets.
rm -rf "$out/sandbox/src"

# The build's tsBuildInfo cache (.cache/): pnpm deploy copies it from the content-addressed store, but the image
# never type-checks, and a layer that carries it can fail containerd's overlay extraction when a snapshot loses the
# directory mid-unpack (the core smoke on 7e7b6f1e).
rm -rf "$out/sandbox/.cache"

# The daemon's main thread as one file (bundle-daemon.mjs beside this script says why and how): dist/main.js is
# replaced by its bundle, and every other file stays for the workers and child processes that start from their own.
# Here, while the tree's node_modules still hold every package it resolves, before the third-party ones move out below.
node _tools/scripts/image/bundle-daemon.mjs "$out/sandbox"

# THE EXTENSION TREES SHARE THE DAEMON'S PACKAGES. Each gateway is its own `pnpm deploy`, so each carried its own copy of
# what the daemon's tree already holds: 15 MiB of @intentic/sandbox-contract apiece, zod, and the rest. A package
# directory that is byte-for-byte the daemon's (same name in pnpm's store, which names the exact version and peers,
# and the same content, symlinks included) becomes a link to the daemon's copy. Node resolves through the link's real
# path, so its dependencies come from the daemon's tree, the same versions under the same names. Relative, so it
# resolves the same in .image-out and in the image (/opt/extensions/<ext> beside /opt/sandbox). Done before the
# daemon's third-party packages move out of $out/sandbox below, so every candidate is still there to compare.
for store in "$out"/extensions/*/node_modules/.pnpm; do
    [ -d "$store" ] || continue
    for dir in "$store"/*; do
        name="${dir##*/}"
        shared="$out/sandbox/node_modules/.pnpm/$name"
        case "$name" in node_modules | lock.yaml) continue ;; esac
        if [ ! -L "$dir" ] && [ -d "$shared" ] && diff -rq --no-dereference "$dir" "$shared" >/dev/null 2>&1; then
            rm -rf "$dir"
            ln -s "../../../../sandbox/node_modules/.pnpm/$name" "$dir"
        fi
    done
done

# STATIC LAYER ROOTS: what the image copies with `COPY --link --from=trees layers/<name>/ /`, so a layer whose bytes did
# not change keeps its digest and an update does not download it again. Two things decide that digest besides the
# content, and both used to change from build to build: each file's mtime (when this runner happened to fetch or
# deploy it) and the parent directories a COPY creates (`opt/`, stamped with the build's own clock). Measured between
# 1.342.0 and 1.344.0: two model layers held identical files and still got new digests (one on both counts, the other
# on `opt/` alone), ~504 MB of the ~1 GB compressed an update downloaded. So each root carries its whole path from / down, every entry at one fixed time, and --link builds the
# layer apart from whatever sits under it. The image's Dockerfile splices these ABOVE the trees that change per commit,
# because Docker's classic store re-downloads every layer above the first changed one whatever its digest.
normalize_times() { find "$1" -exec env TZ=UTC touch -h -t 198001010000.00 {} +; }
static_layer() { # <layer name> <directory to carry> <its path in the image>
    local root="$out/layers/$1"
    mkdir -p "$root$(dirname "$3")"
    # Hard links where the filesystem allows them: a model dir is hundreds of MiB, and the cached original is
    # what the next run reuses (only its mtimes change, which nothing reads).
    if ! cp -al "$2" "$root$3" 2>/dev/null; then
        rm -rf "$root$3"
        cp -R "$2" "$root$3"
    fi
    normalize_times "$root"
}

# The daemon's third-party node_modules: ~950 MiB of its ~1.1 GiB tree, and identical on every release whose lockfile
# moved nothing the daemon depends on (about half of them). The workspace's own packages (`@intentic+…`, and anything
# whose name carries a `file:`/`link:` path) change on every commit and stay in the tree COPY'd after it, together with
# .pnpm/node_modules and lock.yaml, which list them.
deps="$out/layers/sandbox-deps/opt/sandbox/node_modules/.pnpm"
mkdir -p "$deps"
for dir in "$out"/sandbox/node_modules/.pnpm/*; do
    case "${dir##*/}" in
        node_modules | lock.yaml | @intentic+* | *@file+* | *@link+*) ;;
        *) mv "$dir" "$deps/" ;;
    esac
done
normalize_times "$out/layers/sandbox-deps"

# The same split for the extension trees (the messaging pack's gateways): the third-party packages left after the
# dedupe above go to one static layer root, the per-commit rest stays in each tree.
for store in "$out"/extensions/*/node_modules/.pnpm; do
    [ -d "$store" ] || continue
    ext="${store%/node_modules/.pnpm}"
    ext="${ext##*/}"
    target="$out/layers/messaging-deps/opt/extensions/$ext/node_modules/.pnpm"
    mkdir -p "$target"
    for dir in "$store"/*; do
        case "${dir##*/}" in
            node_modules | lock.yaml | @intentic+* | *@file+* | *@link+*) ;;
            *) [ -L "$dir" ] || mv "$dir" "$target/" ;;
        esac
    done
done
mkdir -p "$out/layers/messaging-deps"
normalize_times "$out/layers/messaging-deps"

# The editor's own copy (_editor/desktop-app `build:copy`, the desktop app's sandbox face built to talk to the daemon on
# its own origin), which the daemon serves at /editor/ when the platform cannot serve the app (src/system/editor-copy/
# editor-copy.ts): with app.intentic.dev down, a sandbox's own address is then still an editor. Compiled output, so it
# reaches the image through this context like the bundles above.
pnpm --filter @intentic/desktop-app run build:copy
[ -f _editor/desktop-app/dist/copy/copy.html ] || { echo "_editor/desktop-app/dist/copy/copy.html is missing — build:copy produced no editor copy" >&2; exit 1; }
cp -R _editor/desktop-app/dist/copy "$out/editor-copy"

# netd the entrypoint execs (_sandbox/netd), compiled in the image's own Debian release: the one piece of the
# payload no JS build produces, and whose glibc must be the image's rather than this machine's.
bash _tools/scripts/image/build-netd.sh "$out/netd"

# castd, each browser window's media daemon, compiled the same way, carried as a static layer root for the castd pack
# (image-packs/castd.Dockerfile). A tree without castd's sources (a checkout from before it) carries an empty root, so
# the pack copies nothing and the daemon shows windows the old way.
mkdir -p "$out/layers/castd"
if [ -f _sandbox/castd/build.Dockerfile ]; then
    bash _tools/scripts/image/build-castd.sh "$out/castd"
    static_layer castd "$out/castd/opt/castd" /opt/castd
fi

# The baked dictation model (~640 MiB, image-packs/speech.Dockerfile), fetched at the revision and digests the
# speech package pins. The script skips a file already there at its digest, so a reused trees context fetches nothing.
if [ ! -f "$out/.speech-models-complete" ]; then
    node _sandbox/speech/scripts/fetch-speech-models.mjs "$out/speech-models" parakeet
    touch "$out/.speech-models-complete"
fi
static_layer speech-models "$out/speech-models" /opt/speech-models
# The voice activity detector a listening session cuts speech with (2.2 MiB), in a layer of its own beside Parakeet's,
# so adding it left that 640 MiB layer the same bytes it was.
if [ ! -f "$out/.speech-vad-complete" ]; then
    node _sandbox/speech/scripts/fetch-speech-models.mjs "$out/speech-vad" vad
    touch "$out/.speech-vad-complete"
fi
static_layer speech-vad "$out/speech-vad/vad" /opt/speech-models/vad

# The starter site a new sandbox opens on, scaffolded by this commit's CLI and installed (_sandbox/sandbox/starter/
# starter.Dockerfile, which says why it is built here and not in the image). Its output is already a layer root with
# pnpm's clocks taken out; intentic's own first page goes over the template's (starter-site/ replaces src/ and public/
# only, never the package or its install), and then every timestamp is fixed like the other static layers.
# STARTER_TEMPLATE_REF overrides the template revision pinned in starter.Dockerfile.
# It also hands back pnpm's metadata for the `pnpm` package, which the seeded starter's first `pnpm` resolves its pinned
# pnpm through (starter.Dockerfile says why it is kept apart); that tree is copied among the per-commit layers.
starter_build="$out/layers/.starter-build"
starter_args=()
if [ -n "${STARTER_TEMPLATE_REF:-}" ]; then
    starter_args+=(--build-arg "STARTER_TEMPLATE_REF=$STARTER_TEMPLATE_REF")
fi
# BOUNDED, because this is where a build was seen to hang for good: on rog, 2026-10-26, four rebuilds had sat in this
# very `docker buildx build` for one to five days, holding their sessions and everything they started. A cold starter is
# minutes; half an hour is a hang, and it then fails like any other step. Unbounded where there is no `timeout` (macOS).
# The hang seen since was BuildKit's local exporter deadlocking on the starter's ~43k files (moby/buildkit#2950), which
# is why the build now hands back two tars instead of the trees (starter.Dockerfile); the bound stays for whatever is next.
starter_bound=()
if command -v timeout >/dev/null 2>&1; then
    starter_bound=(timeout --kill-after=30 1800)
fi
buildkit_retry "${starter_bound[@]}" docker buildx build --file _sandbox/sandbox/starter/starter.Dockerfile --build-context cli="$out/cli" \
    "${starter_args[@]}" \
    --output "type=local,dest=$starter_build" _sandbox/sandbox/starter
for tree in starter pnpm-metadata; do
    [ -f "$starter_build/$tree.tar" ] || { echo "the starter build handed back no $tree.tar" >&2; exit 1; }
    mkdir -p "$out/layers/$tree"
    tar -xpf "$starter_build/$tree.tar" --no-same-owner -C "$out/layers/$tree"
done
rm -rf "$starter_build"
[ -f "$out/layers/starter/opt/starter/node_modules/.modules.yaml" ] || { echo "the starter build produced no installed starter" >&2; exit 1; }
cp -R _sandbox/sandbox/starter-site/. "$out/layers/starter/opt/starter/_apps/landing/"
normalize_times "$out/layers/starter"
echo "image trees ready in $out/"
