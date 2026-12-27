#!/usr/bin/env python3
"""Intentic OS in a virtual machine a person can use, from an image ../test/make-images.sh made. inside.sh starts it.

    view.py <image> [<editor>]            starts the machine and follows it until it is turned off. <editor> is a build of
                                          the editor for its app to open (_editor/web/dist)
    view.py shot | type | key | click | sh ...    says something to the machine that runs (run.sh has the list)

OUT               what is kept: the machine's disk, chip and firmware in vm/, pictures of its screen in shots/
OS_VIEW_KEEP=1    goes on with the machine of the last run, updated to this image, rather than with a new one
OS_VIEW_SIZE      its screen, 1600x900 unless told; OS_VIEW_MEMORY its memory in MiB

Its screen is QEMU's window, which fills an X display of its own; the computer's intentic-remoted finds that display by
QEMU's environment and streams it to the editor as the computer's screen. Its log is what the machine says at its console.
"""
import base64, contextlib, json, os, pathlib, re, shutil, signal, socket, struct, subprocess, sys, threading, time

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / "test"))
import editor, person
from vm import VM, blank

out = pathlib.Path(os.environ["OUT"])
machine, asked = out / "vm", out / "ask"
width, height = map(int, os.environ.get("OS_VIEW_SIZE", "1600x900").split("x"))
# One command at a time goes to the machine's shell.
shell = threading.Lock()


def say(text):
    print(f"view: {text}", flush=True)


def run(vm, command, timeout=120):
    with shell:
        return vm.run(command, timeout)


# ---- what is said to a machine that runs

NAMED = {"super": "meta_l", "win": "meta_l", "cmd": "meta_l", "control": "ctrl", "enter": "ret", "escape": "esc", "space": "spc", "del": "delete", "altgr": "alt_r"}


def shot(vm):
    to = out / "shots" / time.strftime("%Y%m%d-%H%M%S.png")
    to.parent.mkdir(exist_ok=True)
    vm.qmp("screendump", filename=str(to), format="png")
    return str(to)


def type_text(vm, text):
    vm.type(text.replace("\\n", "\n").replace("\\t", "\t"))


def key(vm, *combinations):
    for combination in combinations:
        person.press(vm, *(NAMED.get(part, part) for part in combination.lower().split("-")))


def click(vm, x, y, button="left"):
    seen = pathlib.Path(shot(vm))
    size = struct.unpack(">II", seen.read_bytes()[16:24])
    seen.unlink()
    # The tablet has 32768 places each way, whatever the size of the screen.
    vm.qmp("input-send-event", events=[{"type": "abs", "data": {"axis": axis, "value": int(at) * 32767 // (most - 1)}} for axis, at, most in zip("xy", (x, y), size)])
    person.click(vm, button)


SAID = {"shot": shot, "type": type_text, "key": key, "click": click, "sh": lambda vm, *words: run(vm, " ".join(words))}


def listen(vm):
    asked.unlink(missing_ok=True)
    server = socket.socket(socket.AF_UNIX)
    server.bind(str(asked))
    server.listen()
    while True:
        # Whoever asked may be gone by the time there is an answer; the next one is still to be heard.
        with contextlib.suppress(OSError), server.accept()[0] as caller, caller.makefile("rw") as line:
            try:
                what, *words = json.loads(line.readline())
                answer = [0, SAID[what](vm, *words) or ""]
            except Exception as e:
                answer = [1, f"{type(e).__name__}: {e}"]
            line.write(json.dumps(answer))


def ask(words):
    caller = socket.socket(socket.AF_UNIX)
    try:
        caller.connect(str(asked))
    except OSError:
        sys.exit("no machine is up yet: the run's log says how far it is")
    with caller.makefile("rw") as line:
        line.write(json.dumps(words) + "\n")
        line.flush()
        code, said = json.loads(line.read())
    if said:
        print(said, file=sys.stderr if code else sys.stdout)
    sys.exit(code)


# ---- the machine

def display():
    """An X display of the screen's size, that this computer's own programs can open too. It is in DISPLAY from here on."""
    for n in range(70, 100):
        at = pathlib.Path(f"/tmp/.X11-unix/X{n}")
        if at.exists():
            try:
                socket.socket(socket.AF_UNIX).connect(str(at))
                continue
            except OSError:
                # What a server left that was killed.
                at.unlink()
        break
    else:
        sys.exit("no free X display between :70 and :99")
    # For any host name (the family of all ones), so that it opens outside of this container as well.
    counted = lambda b: struct.pack(">H", len(b)) + b
    cookie = out / "xauthority"
    cookie.unlink(missing_ok=True)
    cookie.touch(0o600)
    cookie.write_bytes(b"\xff\xff" + b"".join(map(counted, (b"", str(n).encode(), b"MIT-MAGIC-COOKIE-1", os.urandom(16)))))
    os.environ |= {"DISPLAY": f":{n}", "XAUTHORITY": str(cookie), "GDK_BACKEND": "x11", "NO_AT_BRIDGE": "1"}
    log = open(out / "display.log", "w")
    server = subprocess.Popen(["Xvfb", f":{n}", "-screen", "0", f"{width}x{height}x24", "-auth", cookie, "-nolisten", "tcp", "-noreset"], stdout=log, stderr=log)
    until = time.time() + 15
    while not at.exists():
        if time.time() > until or server.poll() is not None:
            sys.exit("no X display: " + (out / "display.log").read_text())
        time.sleep(0.05)
    # QEMU's window is as large as the display only with somebody to make it so, and the machine takes that size.
    subprocess.Popen(["matchbox-window-manager", "-use_titlebar", "no", "-use_cursor", "no"], stdout=log, stderr=log)
    return server


# This graphics card has a pointer of its own, so the machine's is not painted into the picture: QEMU's window wears it, and
# the editor shows it without a way there and back. The tablet puts it where the person's is.
SCREEN = ["-vga", "none", "-device", f"virtio-vga,edid=on,xres={width},yres={height}",
          "-display", "gtk,zoom-to-fit=off,show-menubar=off,show-tabs=off,grab-on-hover=on,window-close=off,gl=off"]
TABLET = ["-device", "usb-tablet,bus=xhci.0"]


def follow(port):
    """What the machine says at its console, without what only moves a cursor."""
    at = 0
    while not port.data.endswith(b"<<closed>>"):
        with port.lock:
            if len(port.data) == at:
                port.lock.wait()
            new, at = port.data[at:], len(port.data)
        sys.stdout.write(re.sub(r"\x1b\[[0-9;?=]*[A-Za-z]|\r", "", new.decode(errors="replace")))
        sys.stdout.flush()


def point(vm, certificate):
    """The machine finds the editor under its real name and believes it. Its system is read-only, so this is laid over it and
    gone with the next start."""
    both = "/run/view/certificates"
    run(vm, f"mkdir -p /run/view && cd /run/view && echo {base64.b64encode(certificate.encode()).decode()} | base64 -d > ours"
            " && cat /etc/ssl/certs/ca-certificates.crt ours > certificates && (cat /etc/hosts; echo 10.0.2.2 app.intentic.dev) > hosts"
            f" && mount --bind hosts /etc/hosts && mount --bind {both} /etc/ssl/certs/ca-certificates.crt")


def install(vm):
    """Onto the empty disk, from the stick, which then comes out. The machine goes on without a restart."""
    vm.until("test -b /dev/nvme0n1", 30)
    said = run(vm, "os install /dev/nvme0n1 --erase")
    if "Installed" not in said:
        raise RuntimeError(f"the system would not be installed: {said}")
    say("installed; its screen is up while the rest is copied")
    vm.until("! test -e /run/os/installing", 600, 0.5)
    if failed := run(vm, "cat /run/os/install-failed 2> /dev/null || true"):
        raise RuntimeError(f"copying the system failed: {failed}")
    vm.qmp("device_del", id="dev-stick")


def update(vm, image):
    """What an update does on any machine, with the release taken from the stick."""
    size = json.loads((image / "release.json").read_text())["rootBytes"]
    notes = "".join(f" && echo {base64.b64encode(f.read_bytes()).decode()} | base64 -d > {f.name}" for f in sorted(image.glob("release.*")))
    vm.until("test -d /var/lib/os && test -b /dev/sda2", 60)
    said = run(vm, "rm -rf /var/tmp/view /tmp/stick; mkdir -p /var/tmp/view /tmp/stick && mount -t vfat -o ro /dev/sda1 /tmp/stick && cd /var/tmp/view"
                   f" && cp /tmp/stick/EFI/BOOT/BOOTX64.EFI kernel.efi && umount /tmp/stick && head -c {size} /dev/sda2 > root.img"
                   f"{notes} && os stage /var/tmp/view; rm -rf /var/tmp/view", 600)
    if '"Done"' not in said:
        raise RuntimeError(f"the update was not taken: {said}")
    vm.qmp("device_del", id="dev-stick")
    say("updated; it restarts into this build")
    run(vm, "os restart")


def main(image, web=None):
    image = pathlib.Path(image)
    known, new = machine / "release.json", (image / "release.json").read_text()
    kept = os.environ.get("OS_VIEW_KEEP") == "1" and known.exists()
    if not kept:
        shutil.rmtree(machine, ignore_errors=True)
        machine.mkdir()
        blank(machine / "disk.img", 64)
    certificate = editor.serve(web, out / "tls") if web else None
    screen = display()

    disk, stick = ("main", machine / "disk.img", "nvme"), ("~stick", image / "disk.img", "usb")
    disks = [stick, disk] if not kept else [disk] if known.read_text() == new else [disk, stick]
    vm = VM(machine, disks, memory=int(os.environ.get("OS_VIEW_MEMORY", "6144")), args=TABLET, screen=[*SCREEN])
    stopping = threading.Event()

    def stop(*_):
        """The power button, and a minute for the machine to end in order."""
        if stopping.is_set():
            return
        stopping.set()

        def press():
            say("turning the machine off")
            vm.qmp("system_powerdown")
            try:
                vm.ended(60)
            except subprocess.TimeoutExpired:
                say("it did not turn off within a minute")
                vm.process.kill()

        # Not here: whoever is interrupted may be the one who talks to QEMU.
        threading.Thread(target=press).start()

    for s in (signal.SIGTERM, signal.SIGINT):
        signal.signal(s, stop)
    threading.Thread(target=follow, args=[vm.console], daemon=True).start()
    say(f"the machine is starting, on display {os.environ['DISPLAY']}: see it as this computer's screen in the editor")

    starts = 0
    try:
        while vm.process.poll() is None:
            # The shell speaks first at every start.
            seen = vm.harness.data.count(b"<<here>>")
            if seen > starts:
                first, starts = starts == 0, seen
                if certificate:
                    point(vm, certificate)
                if first:
                    if stick in disks:
                        update(vm, image) if kept else install(vm)
                    known.write_text(new)
                    threading.Thread(target=listen, args=[vm], daemon=True).start()
                # An update goes on with a restart, and what it is for comes after that.
                if starts == (2 if kept and stick in disks else 1):
                    say("ready")
            time.sleep(0.2)
    except (OSError, RuntimeError, TimeoutError) as e:
        if not stopping.is_set():
            say(str(e))
            vm.stop()
            sys.exit(1)
        vm.ended(90)
    finally:
        asked.unlink(missing_ok=True)
        screen.terminate()
        screen.wait()
    say("the machine is off")


if __name__ == "__main__":
    if sys.argv[1] in SAID:
        ask(sys.argv[1:])
    main(*sys.argv[1:])
