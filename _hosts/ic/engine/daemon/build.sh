#!/usr/bin/env bash
# engined-<version>-x86_64.tar.gz: the fork of Kiri the engine can run in dockerd's place (README.md). Needs git and docker.
#
#   build.sh [out-dir]        build it: Kiri at the pinned commit, patches/ on it
#   build.sh source <dir>     the patched source as a git checkout, a commit per patch, to change or rebase
#   build.sh patches <dir>    write that checkout's commits back into patches/
#   build.sh name             the tarball's name, which has the version in it
#
# KIRI_SOURCE names a clone to take Kiri from instead of its own address.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
# Not an address: git wants one for a commit, and this names nobody.
WHO=(-c user.name=intentic -c user.email=engined@intentic.invalid)

pin() {
  sed -n "s/^$1 = \"\(.*\)\"/\1/p" "$ROOT/pins.toml" | head -n 1
}
COMMIT="$(pin kiri_commit)"
VERSION="$(pin kiri_version)-intentic.$(pin revision)"
NAME="engined-$VERSION"

# One version is one source: a release that carried a version already is fetched again rather than built again
# (_tools/scripts/build/build-engined.sh).
patches_sha256() {
  cat "$ROOT"/patches/*.patch | sha256sum | awk '{ print $1 }'
}

source_into() {
  if [ -e "$1" ] && [ -n "$(ls -A "$1")" ]; then
    echo "error: $1 is not empty" >&2
    exit 1
  fi
  git init -q "$1"
  # A clone gives out any commit it has only when it is asked for a branch's, so its whole history is taken.
  if [ -n "${KIRI_SOURCE:-}" ]; then
    git -C "$1" fetch -q "$KIRI_SOURCE" '+refs/*:refs/kiri/*'
  else
    git -C "$1" fetch -q --depth 1 "$(pin kiri_url)" "$COMMIT"
  fi
  git -C "$1" checkout -q -b engined "$COMMIT"
  git -C "$1" "${WHO[@]}" am -q "$ROOT"/patches/*.patch
}

case "${1:-}" in
  name)
    echo "$NAME-x86_64.tar.gz"
    exit
    ;;
  source)
    source_into "${2:?which folder}"
    echo "Kiri $(pin kiri_version) with $(git -C "$2" rev-list --count "$COMMIT..HEAD") patches in $2"
    exit
    ;;
  patches)
    rm -f "$ROOT"/patches/*.patch
    git -C "${2:?which folder}" format-patch -q --no-signature --zero-commit --no-stat -N -o "$ROOT/patches" "$COMMIT"
    ls "$ROOT/patches"
    if [ "$(patches_sha256)" != "$(pin patches_sha256)" ]; then
      sed -i "s/^patches_sha256 = .*/patches_sha256 = \"$(patches_sha256)\"/" "$ROOT/pins.toml"
      echo "changed: raise \`revision\` in pins.toml if engined $VERSION was ever in a release"
    fi
    exit
    ;;
esac

if [ "$(patches_sha256)" != "$(pin patches_sha256)" ]; then
  echo "error: patches/ is not what pins.toml calls $VERSION: raise \`revision\` and set patches_sha256 = \"$(patches_sha256)\"" >&2
  exit 1
fi
OUT_DIR="${1:-$(git -C "$ROOT" rev-parse --show-toplevel)/_hosts/ic/dist-bin}"
mkdir -p "$OUT_DIR"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
source_into "$WORK/src"
mkdir "$WORK/$NAME"

# The compiler reads the source and answers on stdout: what it writes stays in the container, and this user owns the rest.
docker run --rm -i -v "$WORK/src:/src:ro" "$(pin build_image)" sh -euc '
  exec 3>&1 >&2
  umask 022
  apk add --no-cache build-base cmake linux-headers perl
  cp -r /src /build
  cd /build
  # A checkout says 0.0.0 and a release build writes its version here, as upstream does. Only the workspace itself changes
  # in Cargo.lock for that, so what was fetched by the lock is what is built.
  cargo fetch --locked
  sed -i "s/^version = \"0\.0\.0\"\$/version = \"$1\"/" Cargo.toml
  cargo build --offline --release -p kiri -p kiri-init
  cd target/release
  mv kiri engined
  mv kiri-init engined-init
  ./engined --version | grep -F "$1"
  tar -cf - engined engined-init >&3
' sh "$VERSION" | tar -xf - -C "$WORK/$NAME"

# Kiri is Apache-2.0: its licence, its notices, and that this is a changed copy go with every build of it.
cp "$WORK/src/LICENSE" "$WORK/src/NOTICE" "$WORK/$NAME/"
{
  echo "engined $VERSION is Kiri at commit $COMMIT of $(pin kiri_url), $(pin kiri_version) or later, as changed for Intentic:"
  echo
  git -C "$WORK/src" log --reverse --format='- %s' "$COMMIT..HEAD"
  echo
  echo "It is not made or supported by Kiri's authors."
} >"$WORK/$NAME/CHANGES"
echo "$VERSION" >"$WORK/$NAME/version"

TARBALL="$OUT_DIR/$NAME-x86_64.tar.gz"
tar -C "$WORK/$NAME" --sort=name --owner=0 --group=0 --numeric-owner -czf "$TARBALL" .
sha256sum "$TARBALL" | awk '{ print $1 }' >"$TARBALL.sha256"
echo "built $TARBALL ($(du -h "$TARBALL" | awk '{ print $1 }'))"
