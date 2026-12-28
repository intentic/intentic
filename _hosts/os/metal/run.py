#!/usr/bin/env python3
"""Puts this checkout's Intentic OS on a real PC: what the Run targets for one start (.intentic/run.json).

    run.py <pc>            builds the desktop edition and puts it beside what the PC runs. Its data, sign-ins and connection
                           stay, and an image that does not work is given up for the last one
    run.py <pc> --fresh    erases the PC's disk and installs it anew. The PC connects itself to its sandbox when it has a
                           key file (metal.py enroll)

Everything on it is from this checkout, the app included: a release would lack what landed since. The system is built
from a copy taken at the start, because others land into the checkout meanwhile: on 2026-12-28 a PC got a sway of 08:30
with a sway.conf of 08:37 that it did not understand. Nix and Docker have to be here, and the PC was set up once with
metal.py. The build is kept in $METAL/build and the image in $METAL/images/now. The first run compiles for the better
part of an hour, the next ones take about 20 minutes. While it works, and until it is stopped, a page at $PORT says how
far it is; what the tools say is in the terminal, and only there.
"""
import argparse, atexit, html, http.server, os, pathlib, shutil, signal, subprocess, sys, tempfile, threading, time

HERE = pathlib.Path(__file__).resolve().parent
OS, REPO = HERE.parent, HERE.parents[2]
HOME = pathlib.Path("/work/.intentic/local/metal")
METAL = pathlib.Path(os.environ.get("METAL") or (HOME if HOME.parent.is_dir() else pathlib.Path.home() / ".config/intentic-metal"))
PROGRESS = METAL / f"progress-{os.getpid()}"  # what metal.py says of a long copy
NIX = "/nix/var/nix/profiles/intentic-nix/bin"

p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
p.add_argument("pc")
p.add_argument("--fresh", action="store_true")
a = p.parse_args()

APP = """
set -euo pipefail
export INTENTIC_BROWSER_PROGRAM=_editor/browser-engine/dist/program
bash _editor/browser-engine/scripts/program.sh "$INTENTIC_BROWSER_PROGRAM"
bash _tools/scripts/desktop/in-desktop-image.sh _tools/scripts/desktop/build-desktop.sh 0.0.0 --linux-only
"""
BUILD = """
set -euo pipefail
export IC=$REPO/_hosts/ic/dist-bin/ic-linux-amd64 OS_WORK=$METAL/build OS_EDITION=desktop
export OS_APP=$REPO/_editor/desktop-app/dist-bin/Intentic-0.0.0-amd64.deb
mkdir -p "$OS_WORK" "$METAL/images"
OS_ONLY=inputs "$OS/build.sh" "$METAL/images"
. "$OS_WORK/inputs"
# As its owner sees it: a quiet start. The test hook keeps the kernel's log on the stick.
export OS_EXTRA_CMDLINE='quiet loglevel=3' OS_ZSTD_LEVEL=12
"$OS/test/make-images.sh" "$METAL/images" now
rm -f "$METAL/images/now/disk.img"
"""
metal = [sys.executable, "-u", str(HERE / "metal.py"), "--pc", a.pc]
image = str(METAL / "images/now")
steps = [
    ("Look for the PC", [*metal, "status"]),
    ("Build ic", ["bash", str(REPO / "_tools/scripts/build/build-ic.sh"), "linux-x64"]),
    ("Build the app", ["bash", "-c", APP]),
    ("Build the system", ["flock", str(METAL / "build.lock"), "bash", "-c", BUILD]),
    ("Erase the disk and install it" if a.fresh else "Put it beside what runs, and try it", [*metal, "install" if a.fresh else "update", image]),
    # An install leaves the PC waiting in the rescue at every start, and this one is somebody's.
    # It checks what it installed by itself; an update only waits until the system works.
    ("Let it start by itself from now on", [*metal, "use"]) if a.fresh else ("Check it", [*metal, "check"]),
]
began, state = [0.0] * len(steps), ["waits"] * len(steps)
running = None


class Page(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        going = "works" in state or "waits" in state and "failed" not in state
        lines = "".join(f"<li class={s}><b>{html.escape(name)}</b> <span>{s}{html.escape(took(i))}</span></li>" for i, ((name, _), s) in enumerate(zip(steps, state)))
        body = f"""<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width">{'<meta http-equiv=refresh content=3>' if going else ''}
<title>Intentic OS on {html.escape(a.pc)}</title>
<style>body{{font:15px/1.6 system-ui;max-width:34rem;margin:3rem auto;padding:0 1rem;color-scheme:light dark}}ol{{padding-left:1.2rem}}b{{font-weight:500}}
span{{opacity:.6}}.failed span{{color:#d33;opacity:1}}.waits{{opacity:.5}}</style>
<h1 style="font-size:1.2rem;font-weight:500">Intentic OS on {html.escape(a.pc)}</h1><ol>{lines}</ol>""".encode()
        self.send_response(200)
        self.send_header("content-type", "text/html")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def took(i):
    if state[i] != "works":
        return ""
    far = PROGRESS.read_text() if PROGRESS.exists() else ""
    return f", {int(time.time() - began[i]) // 60} min" + (f": {far}" if far else "")


def stop(*_):
    # The whole group: a build has children of its own. The PC minds nothing of it, and what runs there goes on.
    if running and running.poll() is None:
        os.killpg(running.pid, signal.SIGTERM)
    PROGRESS.unlink(missing_ok=True)
    shutil.rmtree(copy, ignore_errors=True)
    os._exit(130)


METAL.mkdir(parents=True, exist_ok=True)
copy = tempfile.mkdtemp(prefix="source-", dir=METAL)
atexit.register(shutil.rmtree, copy, ignore_errors=True)
for s in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
    signal.signal(s, stop)
if port := os.environ.get("PORT"):
    threading.Thread(target=http.server.ThreadingHTTPServer(("0.0.0.0", int(port)), Page).serve_forever, daemon=True).start()
path = os.environ["PATH"] if shutil.which("nix-build") else f"{NIX}:{os.environ['PATH']}"
shutil.copytree(OS, f"{copy}/os", symlinks=True, ignore=shutil.ignore_patterns("node_modules", "__pycache__"))
env = os.environ | {"REPO": str(REPO), "OS": f"{copy}/os", "METAL": str(METAL), "METAL_PROGRESS": str(PROGRESS), "PATH": path}
env.pop("PORT", None)
if not shutil.which("nix-build", path=path):
    sys.exit("the image is built with Nix, and it is not here: https://nixos.org/download")
for i, (name, command) in enumerate(steps):
    print(f"\n== {name}", flush=True)
    began[i], state[i] = time.time(), "works"
    running = subprocess.Popen(command, cwd=REPO, env=env, start_new_session=True)
    state[i] = "done" if running.wait() == 0 else "failed"
    PROGRESS.unlink(missing_ok=True)
    if state[i] == "failed":
        print(f"\n== failed: {name}", flush=True)
        break
else:
    print(f"\n== {a.pc} runs it", flush=True)
# What it came to stays to be read until somebody stops it.
if port:
    signal.pause()
sys.exit("failed" in state)
