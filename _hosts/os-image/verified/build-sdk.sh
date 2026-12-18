#!/usr/bin/env bash
# Resolve the shared hsig/1 implementation from the checkout. The VM lab has no network or node_modules.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out=$(realpath -m -- "${1:?Usage: build-sdk.sh OUTPUT_DIRECTORY}")
cd "$here"
types=$(mktemp -d)
trap 'rm -rf "$types"' EXIT
../node_modules/.bin/tsc -p .. --noEmit false --emitDeclarationOnly --declarationMap false --removeComments false \
    --tsBuildInfoFile "$types/buildinfo" --rootDir . --outDir "$types"
# Exercise the exact SDK file that callers import, including in the offline VM tests.
../../../node_modules/.bin/esbuild integrity-sdk.mts integrity.test.mts --external:./integrity-sdk.mjs \
    --bundle --platform=node --format=esm --conditions=@intentic/src --target=node22 \
    --out-extension:.js=.mjs --outdir="$out"
cp "$types/integrity-sdk.d.mts" "$out/"
cp ../../../LICENSE "$out/LICENSE.intentic"
for package in curves hashes post-quantum; do
    cp "$here/../../../_shared/sandbox-contract/node_modules/@noble/$package/LICENSE" "$out/LICENSE.noble-$package"
done
cp "$here/../node_modules/zod/LICENSE" "$out/LICENSE.zod"
