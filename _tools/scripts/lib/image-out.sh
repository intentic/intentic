#!/usr/bin/env bash
# Source this and call `mark_image_out <dir>` from the repository's root before building into <dir>: a build under
# .image-out tags that folder as a cache (CACHEDIR.TAG, bford.info/cachedir), which is what tells a backup and a sandbox
# retiring a conversation's checkout that nothing in it needs keeping. Untagged, each one a finished conversation had
# built sat in the sandbox's trash for two weeks, 2.5 GB apiece. An output folder anywhere else is the caller's own.
mark_image_out() {
    case "$1/" in
    .image-out/*) ;;
    *) return 0 ;;
    esac
    mkdir -p .image-out
    [ -f .image-out/CACHEDIR.TAG ] ||
        printf 'Signature: 8a477f597d28d172789f06886806bc55\n# The sandbox image'"'"'s build output (_tools/scripts/image); a build makes all of it again.\n' >.image-out/CACHEDIR.TAG
}
