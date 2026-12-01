#!/usr/bin/env bash
# semantic-release prepareCmd: require the exact artifacts already built and verified by this commit's workflow jobs.
# Assemble updater metadata, verify archives and sign SHA256SUMS; do not rebuild tested artifacts here.
# Failure aborts before tagging, creating a Release or publishing npm packages.
set -euo pipefail
VERSION="${1:?usage: release-prepare.sh <version>}"
. "$(dirname "$0")/../lib/repo-root.sh"
: "${PLANNED_RELEASE_VERSION:?PLANNED_RELEASE_VERSION is required}"
: "${PREBUILT_WINDOWS_DESKTOP_DIR:?PREBUILT_WINDOWS_DESKTOP_DIR is required}"
if [ "$VERSION" != "$PLANNED_RELEASE_VERSION" ]; then
  echo "error: semantic-release selected $VERSION after the candidates were built at $PLANNED_RELEASE_VERSION" >&2
  exit 1
fi
DIR="$(cd "$(dirname "$0")" && pwd)"
source "$DIR/../lib/packages.sh"
cd "$(repo_root)"

# Fail before anything publishes if PUB has drifted from the dependency graph — a listed package depending on
# an unlisted one publishes an unresolvable specifier, and finding that out mid-publish is a half-shipped
# release. (preflight runs the same check per pipeline; this copy is what guards a by-hand release.)
# Named from the repo root, which the `cd` above already put us at — counting levels out of this directory is
# the coupling repo-root.sh exists to remove, and the paths check refuses it by name.
node _tools/checks/publish-set.mjs "${PUB[@]}"

# The machine agents from linux-build's artifact: present and stamped at THIS version, checked by asking a
# binary rather than trusting a directory listing — an artifact from a stale or differently-versioned run
# would ship agents that report the wrong version forever. The chmod is not cosmetic: Actions artifacts do
# not preserve file modes, so the downloaded binaries arrive non-executable — harmless to the Release (the
# install one-liners chmod what they download), fatal to this probe without it.
for probe in _devices/machine/dist-bin/intentic-machine-linux-amd64 _devices/keyring/dist-bin/intentic-keyring-linux-amd64 _devices/remoted/dist-bin/intentic-remoted-linux-amd64 _hosts/ic/dist-bin/ic-linux-amd64; do
  if [ ! -f "$probe" ]; then
    echo "error: $probe is missing — the linux-build artifact did not arrive" >&2
    exit 1
  fi
  chmod +x "$probe"
done
reported="$(_devices/machine/dist-bin/intentic-machine-linux-amd64 version 2>/dev/null || true)"
if [ "$reported" != "$VERSION" ]; then
  echo "error: the staged intentic-machine reports '${reported}', not ${VERSION} — the linux-build artifact was built at a different version" >&2
  exit 1
fi
# The keyring too: `intentic-machine keyring setup` downloads the keyring of the machine's own release, and one stamped
# otherwise would read as a keyring that is always behind, offering an upgrade that never lands.
reported="$(_devices/keyring/dist-bin/intentic-keyring-linux-amd64 version 2>/dev/null || true)"
if [ "$reported" != "$VERSION" ]; then
  echo "error: the staged intentic-keyring reports '${reported}', not ${VERSION} — the linux-build artifact was built at a different version" >&2
  exit 1
fi
# And remoted: the machine agent replaces a remoted whose version is not its own, so one stamped otherwise would be
# downloaded again at every start of people's remote access.
reported="$(_devices/remoted/dist-bin/intentic-remoted-linux-amd64 version 2>/dev/null || true)"
if [ "$reported" != "$VERSION" ]; then
  echo "error: the staged intentic-remoted reports '${reported}', not ${VERSION} — the linux-build artifact was built at a different version" >&2
  exit 1
fi

# Assemble the desktop release set: validate the staged Linux bundles by exact versioned name, stage the
# Windows candidate the Windows runner approved, write latest.json, and re-run the archive verification over the
# complete set.
bash "$DIR/../desktop/build-desktop.sh" "$VERSION" --assemble "$PREBUILT_WINDOWS_DESKTOP_DIR"

# A gzip -9 copy beside every binary a device downloads (under half the bytes; the downloaders ask for it first and fall
# back to the binary), written before the sums so SHA256SUMS lists the copies too.
node "$DIR/release-compress.mjs"

# The release's SHA256SUMS, over every asset the Release attaches (the one build-desktop.sh just wrote covers only the
# installers), and SHA256SUMS.sig, the updater key's signature over it, which agents check before they replace
# themselves or ic. Both land in the desktop dist-bin, so publish-github.sh uploads them and the attestation covers them.
node "$DIR/release-checksums.mjs" "$VERSION"

# The second, post-quantum signature over those sums (hsig-root/1), SHA256SUMS.slh.sig, written after them so they never
# list it, and checked against the committed key the way agents check it. Without RELEASE_PQ_SIGNING_SEED it says so
# and signs nothing, which CI refuses only once a post-quantum key is committed (release-pq-sign.mjs).
pnpm exec bun --conditions=@intentic/src "$DIR/release-pq-sign.mjs" sums "$VERSION"

# This script ENDS HERE, with the artifacts staged, verified and unpublished. Nothing below the prepare step
# belongs in it: semantic-release creates and pushes the `v<version>` tag itself the moment prepare returns, so
# a script that also tagged would hand it a tag that already exists — which is exactly what happened, `fatal:
# tag 'v1.2.0' already exists`, on every release that ever cut a version. publish-github.sh moved to publishCmd
# in .releaserc.json, which runs after that tag is on the remote.
