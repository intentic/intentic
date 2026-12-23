#!/usr/bin/env bash
# The CodeQL languages a push has to scan, as a JSON array on stdout:
#   bash _tools/scripts/ci/codeql-languages.sh [<base-sha>]
#
# A language nobody touched since <base> gives the alerts it gave last time, and each costs a runner: Rust alone took 20
# minutes of every push, and 26 of 90 had touched any (week of 2026-12-16). No base, or one this clone does not hold (a
# schedule, a first push, a force push), scans all three, and so does a change to the scan itself.
set -euo pipefail

all='["javascript-typescript","rust","actions"]'
base="${1:-}"
if [[ "$base" =~ ^0*$ ]] || ! git cat-file -e "$base^{commit}" 2>/dev/null; then
    echo "$all"
    exit 0
fi

changed() { ! git diff --quiet "$base" HEAD -- "$@"; }

if changed .github/workflows/codeql.yml .github/codeql _tools/scripts/ci/codeql-languages.sh; then
    echo "$all"
    exit 0
fi
languages=()
if changed '*.ts' '*.tsx' '*.mts' '*.cts' '*.js' '*.jsx' '*.mjs' '*.cjs' '*.vue' '*.astro' '*.html' '*package.json'; then
    languages+=('"javascript-typescript"')
fi
if changed '*.rs' '*Cargo.toml' '*Cargo.lock'; then languages+=('"rust"'); fi
if changed .github; then languages+=('"actions"'); fi
(IFS=,; echo "[${languages[*]-}]")
