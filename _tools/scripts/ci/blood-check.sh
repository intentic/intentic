#!/usr/bin/env bash
# Called after libs, pkg fetch and lint. Tests use the main store and each build has its own build-<target>
# (setup.sh and build.sh). Keep the builds serial with one another: both batches write build-windows-x64.
set -euo pipefail

_tools/blood/blood.sh test &
tests=$!
trap 'kill "$tests" 2>/dev/null || true' EXIT

windows() {
    bash _tools/scripts/build/build-ic.sh windows-x64 &&
    bash _tools/scripts/build/build-win-launcher.sh windows-x64 &&
    _tools/blood/build.sh windows-x64 _editor/desktop-app/explorer-menu "$RUNNER_TEMP/intentic_explorer_menu.dll" --emit cdylib &&
    _tools/blood/build.sh windows-x64 _editor/desktop-app/terminals "$RUNNER_TEMP/intentic_terminals.dll" --emit cdylib
}

# These binaries alone gate the integration suites. Run them even when the Windows build or a Blood test fails.
failed=()
windows || failed+=(windows)
if _tools/blood/build.sh linux-x64 netd.main _sandbox/netd/dist-bin/intentic-netd &&
    _tools/blood/build.sh linux-x64 run_holder.main _sandbox/run-holder/dist-bin/intentic-run-holder &&
    _tools/blood/build.sh linux-x64 filesd.main _sandbox/filesd/dist-bin/intentic-filesd &&
    bash _tools/scripts/build/build-remoted.sh linux-x64 windows-x64; then
    echo "netd=true" >> "$GITHUB_OUTPUT"
else
    failed+=(netd/remoted)
fi
echo "Blood builds finished after ${SECONDS}s"
wait "$tests" || failed+=(tests)
trap - EXIT
if (( ${#failed[@]} )); then
    echo "::error::Blood checks failed: ${failed[*]}" >&2
    exit 1
fi
