#!/bin/sh
# Compile an agent that runs on the USER's machine into standalone binaries — the release assets the install
# one-liners download (computer.sh/computer.ps1 and sync.sh/sync.ps1 both fetch intentic-machine). Each target goes
# through compile-agent.sh: ahead of time for this computer's own platform, taken from INTENTIC_AGENT_PREBUILT for the
# platforms the release's native jobs compiled, and otherwise bundled with Bun's runtime (that script says why).
#
#   bash _tools/scripts/build/build-agent-binaries.sh _devices/machine intentic-machine linux-x64 linux-arm64 darwin-x64 …
#
# Targets are explicit per agent rather than a shared list: shipping a binary for a platform no card can hand a
# command for implies support that does not exist.
set -eu
. "$(dirname "$0")/../lib/repo-root.sh"
# Resolved before the cd below, which a relative $0 would not survive.
here="$(cd "$(dirname "$0")" && pwd)"
cd "$(repo_root)"

pkg="${1:?usage: build-agent-binaries.sh <package-dir> <binary-name> <bun-target>...}"
name="${2:?usage: build-agent-binaries.sh <package-dir> <binary-name> <bun-target>...}"
shift 2

# THE VERSION THE BINARY WILL REPORT, taken from the package.json set-versions.sh has already stamped — so it is
# the release version by construction, with no second place to bump and forget. A working-tree build reads the
# repo's own 0.0.0 sentinel, which is exactly what an unreleased agent should say it is.
#
# Compiled IN rather than read at runtime because the artifact is a single binary with no package.json beside it.
# The agents guard the identifier with `typeof` (see their version.ts), so a define that never arrives degrades to
# the sentinel instead of a binary that will not start.
version="$(node -p "require('./${pkg}/package.json').version")"

out="${pkg}/dist-bin"
mkdir -p "$out"
for target in "$@"; do
    os="${target%-*}"
    arch="${target#*-}"
    # Asset names use go-style arch (amd64) to match what the install scripts request.
    [ "$arch" = "x64" ] && arch=amd64
    ext=""
    [ "$os" = "windows" ] && ext=".exe"
    bash "$here/compile-agent.sh" "$pkg" "bun-${target}" "${out}/${name}-${os}-${arch}${ext}" "$version"
    # The Windows agents are downloaded and executed on a user's PC exactly as `ic` is, so they carry the
    # mark-of-the-web and face the same publisher question. No-op unless signing is configured.
    [ "$os" = "windows" ] && bash "$here/sign-windows.sh" "${out}/${name}-${os}-${arch}${ext}"
done

# …and prove the stamp actually landed, by ASKING one of the binaries just built. A define that silently stops
# being applied — a bun flag renamed, an identifier renamed on one side only — produces binaries that build,
# ship, install and run, and report 0.0.0 forever. That failure is invisible at every stage except the one this
# whole signal exists to serve, which is a user being told their agent is current when it is not.
#
# Only the runner's OWN os/arch can be executed here, which is enough: every target comes off the same source
# through the same flag, and the release's native job for each other platform runs this same check on its own build.
# An agent with no `version` command is not failed for lacking one — it simply is not covered yet, and says so rather
# than passing quietly.
native_ext=""
case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
        native_os=windows
        native_ext=".exe"
        ;;
    *) native_os="$(uname -s | tr '[:upper:]' '[:lower:]')" ;;
esac
native_arch="$(uname -m)"
case "$native_arch" in
    x86_64 | amd64) native_arch=amd64 ;;
    arm64 | aarch64) native_arch=arm64 ;;
esac
native="${out}/${name}-${native_os}-${native_arch}${native_ext}"
if [ ! -x "$native" ]; then
    echo "note: ${name} built no ${native_os}-${native_arch} binary — version stamp not verified on this runner." >&2
elif ! reported="$("$native" version 2>/dev/null)"; then
    echo "note: ${name} has no \`version\` command — its stamp is not verified." >&2
elif [ "$reported" != "$version" ]; then
    echo "error: ${name} was stamped ${version} but reports '${reported}' — the --define did not reach the binary." >&2
    exit 1
else
    echo "${name}: version stamp verified (${reported})"
fi
