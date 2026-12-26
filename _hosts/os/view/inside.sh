#!/bin/bash
# The inside of run.sh's container, which has Nix and nothing else: builds the image out of what is beside this folder, and
# starts a machine with it. With words, they go to the view.py that runs already.
set -euo pipefail
os=$(cd "$(dirname "$0")/.." && pwd)
export OS_WORK=$OUT/work
if [ $# -gt 0 ]; then
    # shellcheck source=/dev/null
    . "$OS_WORK/inputs"
    exec python3 -B "$os/view/view.py" "$@"
fi

# Nix's own tools are not where scripts and programs from elsewhere look for a shell and a C library.
mkdir -p "$OS_WORK" /lib64 /var/tmp
ln -sf "$(command -v bash)" /bin/bash
echo "view: fetching what shows the machine"
nix-build -Q "$os/nix" -A viewEnv -o "$OS_WORK/view-env" > /dev/null
# shellcheck source=/dev/null
. "$OS_WORK/view-env"
ln -sf "$LOADER" /lib64/

build() {
    echo "view: building the kernel, the system and the programs in it; the first time takes about an hour"
    # Its release files are for updates (OS_VIEW_KEEP=1), and its shell is how view.py installs it.
    OS_EDITION=desktop OS_ONLY=inputs OS_APP=$os/app.deb "$os/build.sh"
    # shellcheck source=/dev/null
    . "$OS_WORK/inputs"
    echo "view: making the image"
    # No firmware: a virtual machine's devices need none.
    IC=$os/ic OS_EDITION=desktop OS_FIRMWARE='' "$os/test/make-images.sh" "$OUT/images" now
    # The app of the last run, and what was only fetched for it.
    nix-store --gc > /dev/null 2>&1 || true
}
# In a group of its own, so that a stop ends all of it at once.
set -m
build &
trap 'kill -TERM -- -$! 2> /dev/null; echo "view: stopped while building"; exit 0' TERM INT
wait $!
trap - TERM INT
set +m

# shellcheck source=/dev/null
. "$OS_WORK/inputs"
# shellcheck source=/dev/null
. "$OS_WORK/view-env"
web=$os/web
[ -s "$web/index.html" ] || web=
exec python3 -B "$os/view/view.py" "$OUT/images/now" ${web:+"$web"}
