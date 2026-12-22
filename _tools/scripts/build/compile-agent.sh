#!/usr/bin/env bash
# Compile one agent that runs on a person's own computer (intentic-machine, intentic-keyring, intentic-files) into the
# standalone executable that ships, for one Bun target:
#
#   bash _tools/scripts/build/compile-agent.sh <package-dir> <bun-target> <outfile> [<version>]
#
# <bun-target> is Bun's (bun-linux-x64, bun-darwin-arm64, bun-windows-x64), or `native` for this computer's own.
#
# AHEAD OF TIME WHEREVER IT CAN BE. `bun compile` turns the agent into machine code instead of shipping its JavaScript
# beside Bun's JIT. These agents stay resident on the person's computer, so what that saves is theirs: on Windows 11 the
# machine agent's `status` took 347 ms and peaked at 47 MiB where the JIT build took 525 ms and 94 MiB, and on Linux
# intentic-files starts in 60 ms where it took 310 (measured 2026-12-21 on Bun 1.5.0). Bun compiles only for the
# platform it runs on, so the binary comes from the first of:
#   1. INTENTIC_AGENT_PREBUILT, a folder holding a file of the outfile's name: copied as it is. The release's native job
#      for that platform compiled it there (release.yml `agent-binaries`).
#   2. This computer's own platform: compiled ahead of time here.
#   3. Any other: bundled with Bun's runtime (`bun build --compile --trim`), which cross-compiles, unless
#      INTENTIC_AGENT_REQUIRE_AOT=1, which the release sets so that no build of its ships without the compiler.
# INTENTIC_AGENT_AOT=0 takes 3 even for this platform: the way back if a Bun release miscompiles an agent.
#
# THE SAME PROGRAM EITHER WAY. Neither build reads the .env or bunfig.toml of the folder it is started in, which is the
# person's (Bun's bundle does unless told not to), and neither turns a string into code: eval and new Function throw, so
# zod takes the validators it would otherwise generate and have interpreted (measured compiled: 33 µs a parse for 45),
# and nothing that reaches the keyring's process can write it a function. Neither can act as Bun (BUN_BE_BUN): a program
# that needs Bun for something else fetches it (_devices/host-agents/src/bun.ts).
#
# Not --trim on top of the compiler: it took 2% off intentic-machine and intentic-files, whose compiled code is most of
# them, for a second way to ship a binary that is missing something (2026-12-21).
#
# From the package's src/cli.ts under the @intentic/src condition, so the compiler reads the workspace's TypeScript with
# its types (what lets it compile a property read to a load) instead of emitted JavaScript. The compiler type-checks,
# and a workspace package's `types` name its dist/ ahead of that condition: with no dist/ it falls through to source,
# but one left by an older commit (CI's runners keep theirs between jobs) is believed over the source, and fails the
# build on whatever was added since (run 51190119034). So where any is lying about, the dependencies are built first.
# INTENTIC_AGENT_VERSION is defined in, as every agent's version.ts reads it.
set -euo pipefail
. "$(dirname "$0")/../lib/repo-root.sh"
ROOT="$(repo_root)"

usage="usage: compile-agent.sh <package-dir> <bun-target> <outfile> [<version>]"
pkg="${1:?$usage}"
target="${2:?$usage}"
out="${3:?$usage}"
version="${4:-0.0.0}"

# The Bun target this computer is, in Bun's spelling (bun-linux-x64, bun-darwin-arm64, bun-windows-x64).
host_target() {
    local os arch
    case "$(uname -s)" in
        Linux) os=linux ;;
        Darwin) os=darwin ;;
        MINGW* | MSYS* | CYGWIN*) os=windows ;;
        *) os=unknown ;;
    esac
    case "$(uname -m)" in
        x86_64 | amd64) arch=x64 ;;
        arm64 | aarch64) arch=arm64 ;;
        *) arch=unknown ;;
    esac
    printf 'bun-%s-%s\n' "$os" "$arch"
}

[ "$target" = native ] && target="$(host_target)"

# The lockfile's Bun (the root devDependency), not whichever one a PATH holds: the compiler is part of the build.
bun="$ROOT/node_modules/.bin/bun"
[ -x "$bun" ] || bun=bun

mkdir -p "$(dirname "$out")"
out="$(cd "$(dirname "$out")" && pwd)/$(basename "$out")"
name="$(basename "$out")"

if [ -n "${INTENTIC_AGENT_PREBUILT:-}" ] && [ -f "$INTENTIC_AGENT_PREBUILT/$name" ]; then
    cp "$INTENTIC_AGENT_PREBUILT/$name" "$out"
    chmod +x "$out"
    echo "${name}: compiled ahead of time on its own platform, taken from ${INTENTIC_AGENT_PREBUILT}"
    exit 0
fi

cd "$ROOT/$pkg"
flags=(--conditions=@intentic/src --disallow-code-generation-from-strings --define "INTENTIC_AGENT_VERSION=\"${version}\"" --outfile "$out")
if [ "$target" = "$(host_target)" ] && [ "${INTENTIC_AGENT_AOT:-1}" != 0 ]; then
    if compgen -G "$ROOT/_*/*/dist/*.d.ts" >/dev/null; then
        (cd "$ROOT" && pnpm turbo run build --filter="$(node -p 'require(process.argv[1]).name' "$ROOT/$pkg/package.json")^..." --output-logs=errors-only)
    fi
    "$bun" compile src/cli.ts "${flags[@]}"
    echo "${name}: compiled ahead of time"
elif [ "${INTENTIC_AGENT_REQUIRE_AOT:-0}" = 1 ]; then
    echo "error: ${name} is for ${target}, which this $(host_target) computer cannot compile ahead of time, and no build of it is in INTENTIC_AGENT_PREBUILT${INTENTIC_AGENT_PREBUILT:+ (${INTENTIC_AGENT_PREBUILT})}" >&2
    exit 1
else
    "$bun" build --compile --trim --no-compile-autoload-dotenv --no-compile-autoload-bunfig --target="$target" src/cli.ts "${flags[@]}"
    echo "${name}: bundled with Bun's runtime for ${target} (not compiled ahead of time: that needs a ${target#bun-} computer)"
fi
