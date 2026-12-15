# syntax=docker/dockerfile:1
# Build the starter separately into .image-out/layers/starter; normalize volatile pnpm metadata so identical inputs retain a layer digest.
# Match sandbox Node, pnpm, Debian and absolute store paths so native binaries and seeded store references work in the runtime image.
# prepare-image-trees.sh exports it as two tars and unpacks them; the sandbox Dockerfile copies the trees context.
FROM node:24.22.1-trixie-slim@sha256:43b9ba1142b8dcf33fa8f922ca1be85714adc444e0586c7cf7726daaeabc1bea AS build
# git: the scaffold inits the repo it lays down (dropped below; the daemon inits its own). curl: pnpm's installer.
# libatomic1: the template's own pnpm (11, which pnpm 12 fetches for it) is a binary that links it; the image has it
# through g++, a slim base does not.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends git ca-certificates curl libatomic1
ENV PNPM_HOME=/usr/local/share/pnpm
ENV PATH=$PNPM_HOME/bin:$PATH
RUN curl -fsSL --retry 5 --retry-all-errors https://get.pnpm.io/install.sh -o /tmp/pnpm-install.sh \
    && env PNPM_VERSION=12.29.0 SHELL=/bin/sh ENV=/tmp/pnpm-env.sh sh /tmp/pnpm-install.sh \
    && rm -f /tmp/pnpm-install.sh /tmp/pnpm-env.sh \
    && pnpm --version
# The normalizer's one dependency: msgpackr reads and writes pnpm's store index. Pure JS (its native accelerator is
# optional and skipped), outside every path the layer takes.
ARG MSGPACKR_VERSION=2.1.0
RUN --mount=type=cache,target=/root/.npm \
    npm install --prefix /opt/normalize --no-save --no-package-lock --omit=optional --no-audit --no-fund "msgpackr@${MSGPACKR_VERSION}"
COPY normalize-starter.mjs /opt/normalize/normalize-starter.mjs
COPY --from=cli . /opt/intentic-cli
# Built by the SAME CLI the Add-app button runs, so the baked starter and a hand-added landing app cannot drift. One RUN
# from scaffold to normalized layer root: the store and the starter's node_modules are hard links of each other, and
# moving them into /layer inside the layer that made them keeps them so (a move across layers would copy, and ship
# every file twice). The `.git` the scaffold leaves is dropped: the daemon inits the repo itself when it seeds it.
# pnpm's metadata cache and /tmp are tmpfs mounts, so neither reaches the layer; nor does pnpm-state.json (its
# update-check clock), which is outside what the layer takes. ONE metadata document is kept, apart: the `pnpm` package's
# own. pnpm 12 resolves the project's pinned pnpm through it before it will run the copy already in the
# package-manager store, so without it the seeded starter's first `pnpm` needs the registry (measured: offline, it
# fails "Failed to resolve pnpm@11.9.0"; online, a 1.9 MB fetch). It moves whenever pnpm publishes, so it leaves here
# as its own small tree and the image copies it among the per-commit layers, never into the starter's. Its root/ is 700,
# /root's own mode: a layer's directory entry replaces the one below it, and mkdir would have made it 755.
# Match the canonical revision exercised by CI's scaffold integration tests. Upstream main removed the Astro
# landing template (2026-10-26); the starter overlays Astro source and cannot use the Vue web template instead.
ARG STARTER_TEMPLATE_REF=1ddb300d7f0c5dcaaf105255ab7e29ed0df4907d
# Resolve against fresh registry metadata on every build. A persistent cache can mix an old @volar/typescript
# version list with a newly resolved @volar/kit that pins a version missing from that list (CI, 2026-10-23).
RUN --mount=type=tmpfs,target=/root/.cache/pnpm \
    --mount=type=tmpfs,target=/tmp \
    node /opt/intentic-cli/dist/cli.js scaffold monorepo --dir /opt --name starter --ref "$STARTER_TEMPLATE_REF" \
    && node /opt/intentic-cli/dist/cli.js scaffold add-app --dir /opt/starter --apps landing --ref "$STARTER_TEMPLATE_REF" \
    && rm -rf /opt/starter/.git \
    && mkdir -p /layer/opt /layer/usr/local/share/pnpm \
    && mv /opt/starter /layer/opt/starter \
    && mv "$PNPM_HOME/store" "$PNPM_HOME/package-manager-store" /layer/usr/local/share/pnpm/ \
    && node --disable-warning=ExperimentalWarning /opt/normalize/normalize-starter.mjs /layer /opt/normalize/node_modules/msgpackr \
    && for doc in /root/.cache/pnpm/v*/metadata/*/pnpm.jsonl; do \
        [ -f "$doc" ] || { echo "no metadata for the pnpm package under /root/.cache/pnpm" >&2; exit 1; }; \
        mkdir -p "/meta$(dirname "$doc")" && cp "$doc" "/meta$doc"; \
    done \
    && chmod 700 /meta/root

# TWO TARS, NOT TWO TREES. prepare-image-trees.sh exports this stage to a local directory, and BuildKit's local exporter
# deadlocks on a tree of tens of thousands of files (moby/buildkit#2950: gRPC flow control, likelier on a loaded
# machine). On rog, 2026-11-05, it created all 43,166 files, filled 2,549 of them and sat until the bound killed it;
# a one-file export in the same run went through at once. GNU tar keeps the store's hard links, modes and mtimes.
RUN mkdir /out && tar -C /layer -cf /out/starter.tar . && tar -C /meta -cf /out/pnpm-metadata.tar .

FROM scratch
COPY --from=build /out/ /
