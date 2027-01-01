# syntax=docker/dockerfile:1
# One Blood program for Linux, built with docker and nothing else on the machine: what the images carry is compiled here
# (../scripts/image/build-blood.sh). The context is the repository's root, and build.Dockerfile.dockerignore keeps
# everything out of it that no Blood package reads. The program links against glibc 2.28, so the release under it does
# not matter to where it runs.
FROM debian:trixie-20261218-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS build
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates clang cmake curl git make nasm ninja-build patch python3 python3-venv xz-utils
WORKDIR /src
COPY . .
ARG ENTRY
ARG NAME
# The compiler and the C libraries stay on the builder between runs, and so does what Blood compiled. Both are locked: two
# builds at once would unpack the same thing twice, and before Blood 0.0.28 one would end the other in a store they share.
RUN --mount=type=cache,id=blood-home,target=/root/.blood,sharing=locked \
    --mount=type=cache,id=blood-store,target=/src/.blood,sharing=locked \
    case "$(uname -m)" in x86_64) target=linux-x64 ;; aarch64) target=linux-arm64 ;; *) exit 1 ;; esac \
    && _tools/blood/build.sh "$target" "$ENTRY" "/out/$NAME"

FROM scratch
COPY --from=build /out/ /
