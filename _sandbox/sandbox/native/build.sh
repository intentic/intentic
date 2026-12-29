#!/bin/bash
# Builds the native helpers into native/build (or the directory given):
#   pane-log-clean        what a pane printed, as text; the image's /usr/local/bin/pane-log-clean
#   opencode-shell        the shell OpenCode's bash tool runs (runtimes/opencode/shell)
#   intentic_accel.node   system calls and byte scans node has no way to make (seams/native-accel.ts)
#
# Nothing needs them: a daemon started without them runs the TypeScript each one stands in for. The image builds them in
# its own runtime stage (Dockerfile), and a checkout with `bash native/build.sh`.
#
# Built for the baseline of the CPU family, never -march=native: an image is built on one machine and started on others.
# What wants AVX2 carries it beside a portable body and asks the CPU at run time (simd.h).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
out="${1:-$here/build}"
mkdir -p "$out"

# The system's own compiler before anything else on PATH: what another toolchain (nix) links loads that toolchain's libc,
# which goes when the toolchain does and is not the one node runs on. And only one whose programs run here at all.
probe="$(mktemp -d)"
trap 'rm -rf "$probe"' EXIT
echo 'int main(void) { return 0; }' > "$probe/probe.c"
compiler=""
for candidate in ${CC:-/usr/bin/clang /usr/bin/gcc /usr/bin/cc clang gcc cc}; do
    if command -v "$candidate" > /dev/null && "$candidate" -o "$probe/probe" "$probe/probe.c" 2> /dev/null && "$probe/probe"; then
        compiler="$candidate"
        break
    fi
done
if [ -z "$compiler" ]; then
    echo "native: no working C compiler; the TypeScript versions stay in use" >&2
    exit 1
fi

# node's headers ship with node, beside the binary.
node_include="$(dirname "$(readlink -f "$(command -v node)")")/../include/node"
flags=(-std=gnu11 -O3 -Wall -Wextra -Werror -Wshadow -Wconversion -Wno-sign-conversion -fstack-protector-strong -D_FORTIFY_SOURCE=2)
hardened=(-fPIE -pie -Wl,-z,relro,-z,now -s)

# Each is linked beside its name and renamed over it: the one there may be running, or loaded.
program() {
    "$compiler" "${flags[@]}" "${hardened[@]}" -o "$out/.$1.new" "$here/$1.c"
    mv -f "$out/.$1.new" "$out/$1"
}
program pane-log-clean
program opencode-shell
"$compiler" "${flags[@]}" -fPIC -shared -fvisibility=hidden -Wl,-z,relro,-z,now -s -isystem "$node_include" \
    -o "$out/.intentic_accel.node.new" "$here/intentic_accel.c"
mv -f "$out/.intentic_accel.node.new" "$out/intentic_accel.node"
