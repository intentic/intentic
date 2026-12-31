#!/usr/bin/env python3
"""Puts this checkout's Intentic OS on a real PC: the `os` job of .intentic/run.json, which is jurek's (`devices run os`).

    run.py <pc>                   builds the desktop edition and puts it beside what the PC runs. Its data, sign-ins and
                                  connection stay, and an image that does not work is given up for the last one
    run.py <pc> --erase SERIAL    erases the PC's disk, which has this serial number, and installs it anew. The PC connects
                                  itself to its sandbox when it has a key file (metal.py enroll)

A PC nobody set up for it is refused, and so is another one that answers in its place (metal.py). The job never erases.

Everything on it is from this checkout, the app included: a release would lack what landed since. The system is built
from a copy taken at the start, because others land into the checkout meanwhile: on 2026-12-28 a PC got a sway of 08:30
with a sway.conf of 08:37 that it did not understand. Nix and Docker have to be here, and the PC was set up once with
metal.py. The build is kept in $METAL/build and the image in $METAL/images/now. The first run compiles for the better
part of an hour, the next ones take about 20 minutes. It ends with its exit code; its last line says what came of it.
"""
import argparse, atexit, json, os, pathlib, re, shutil, signal, subprocess, sys, tempfile, threading

HERE = pathlib.Path(__file__).resolve().parent
OS, REPO = HERE.parent, HERE.parents[2]
HOME = pathlib.Path("/work/.intentic/local/metal")
METAL = pathlib.Path(os.environ.get("METAL") or (HOME if HOME.parent.is_dir() else pathlib.Path.home() / ".config/intentic-metal"))
NIX = "/nix/var/nix/profiles/intentic-nix/bin"

p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
p.add_argument("pc")
p.add_argument("--erase", metavar="SERIAL")
a = p.parse_args()

APP = """
set -euo pipefail
# Not in `dist`, which a build from a conversation's checkout only writes to for as long as it runs (in-desktop-image.sh).
export INTENTIC_BROWSER_PROGRAM=_editor/browser-engine/dist-bin/program
bash _editor/browser-engine/scripts/program.sh "$INTENTIC_BROWSER_PROGRAM"
bash _tools/scripts/desktop/in-desktop-image.sh _tools/scripts/desktop/build-desktop.sh 0.0.0 --linux-only
"""
BUILD = """
set -euo pipefail
export IC=$REPO/_hosts/ic/dist-bin/ic-linux-amd64 OS_WORK=$METAL/build OS_EDITION=desktop
# A kernel that can be traced, which only PCs of our own get.
export OS_TRACE=1
export OS_APP=$REPO/_editor/desktop-app/dist-bin/Intentic-0.0.0-amd64.deb OS_KEYRING=$REPO/_devices/keyring/dist-bin/intentic-keyring-os
mkdir -p "$OS_WORK" "$METAL/images"
OS_ONLY=inputs "$OS/build.sh" "$METAL/images"
. "$OS_WORK/inputs"
# As its owner sees it: a quiet start. The test hook keeps the kernel's log on the stick.
export OS_EXTRA_CMDLINE='quiet loglevel=3' OS_ZSTD_LEVEL=12
"$OS/test/make-images.sh" "$METAL/images" now
# All that metal.py takes of the stick is its boot partition: the root is root.img again.
truncate -s 65M "$METAL/images/now/disk.img"
"""
metal = [sys.executable, "-u", str(HERE / "metal.py"), "--pc", a.pc]
facts = METAL / a.pc / "pc.json"
# metal.py asks the same, after an hour of building.
if a.erase is not None and facts.exists() and a.erase != (disk := json.loads(facts.read_text()).get("disk")):
    sys.exit(f"{a.erase or 'nothing'} is not the serial number of {a.pc}'s disk, which is {disk}. With it, everything on that disk goes, somebody's sandboxes and sign-ins too")
image = str(METAL / "images/now")
steps = [
    ("Look for the PC", [*metal, "status"]),
    ("Build ic", ["bash", str(REPO / "_tools/scripts/build/build-ic.sh"), "linux-x64"]),
    ("Build the app", ["bash", "-c", APP]),
    ("Build what keeps passwords", ["bash", str(REPO / "_tools/scripts/build/compile-agent.sh"), "_devices/keyring", "native", str(REPO / "_devices/keyring/dist-bin/intentic-keyring-os")]),
    ("Build the system", ["flock", str(METAL / "build.lock"), "bash", "-c", BUILD]),
    ("Erase the disk and install it", [*metal, "install", image, "--erase", a.erase]) if a.erase else ("Put it beside what runs, and try it", [*metal, "update", image]),
    # An install leaves the PC waiting in the rescue at every start, and this one is somebody's.
    # It checks what it installed by itself; an update only waits until the system works.
    ("Let it start by itself from now on", [*metal, "use"]) if a.erase else ("Check it", [*metal, "check"]),
]
running = None


def stop(*_):
    # The whole group: a build has children of its own. The PC minds nothing of it, and what runs there goes on.
    if running and running.poll() is None:
        os.killpg(running.pid, signal.SIGTERM)
    shutil.rmtree(copy, ignore_errors=True)
    os._exit(130)


METAL.mkdir(parents=True, exist_ok=True)
copy = tempfile.mkdtemp(prefix="source-", dir=METAL)
atexit.register(shutil.rmtree, copy, ignore_errors=True)
for s in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
    signal.signal(s, stop)
path = os.environ["PATH"] if shutil.which("nix-build") else f"{NIX}:{os.environ['PATH']}"
shutil.copytree(OS, f"{copy}/os", symlinks=True, ignore=shutil.ignore_patterns("node_modules", "__pycache__"))
env = os.environ | {"REPO": str(REPO), "OS": f"{copy}/os", "METAL": str(METAL), "PATH": path}
if not shutil.which("nix-build", path=path):
    sys.exit("the image is built with Nix, and it is not here: https://nixos.org/download")
last = b""


def hear(out):
    global last
    for line in out:
        sys.stdout.buffer.write(line)
        sys.stdout.flush()
        last = line.strip() or last


for name, command in steps:
    print(f"\n== {name}", flush=True)
    running, last = subprocess.Popen(command, cwd=REPO, env=env, start_new_session=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT), b""
    # Beside the wait: something a build leaves running would keep its output open for good.
    listener = threading.Thread(target=hear, args=(running.stdout,), daemon=True)
    listener.start()
    code = running.wait()
    listener.join(5)
    if code:
        # With its own last words: the Apps view shows this last line, beside "Failed".
        print(f"\n== failed\n{name}: {re.sub(r'^\[[0-9:]+\] (STOP: )?', '', last.decode(errors='replace'))}", flush=True)
        sys.exit(1)
print(f"\n{a.pc} runs it", flush=True)
