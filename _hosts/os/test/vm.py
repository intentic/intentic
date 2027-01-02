"""Machines to test the system in: QEMU with UEFI firmware, driven through a root shell on a virtio port.

OS_ARCH        amd64 (Q35) or arm64 (virt with ACPI, emulated where KVM cannot run it)
QEMU, OVMF     the program and the folder with OVMF_CODE.fd and OVMF_VARS.fd
SWTPM          the program that plays the security chip
VM_ROOT        when QEMU runs in a root of its own (WRAP starts it there), where that is; paths are given to it from there
WRAP           words put before QEMU's own
CACHE          what QEMU does with the disks' writes: `none` unless told, and `unsafe` spares the disk under them
"""
import json, os, pathlib, re, shlex, socket, subprocess, threading, time

ARCH = os.environ.get("OS_ARCH", "amd64")
ARM = ARCH == "arm64"
EMULATED = ARM and (os.uname().machine != "aarch64" or not os.access("/dev/kvm", os.R_OK | os.W_OK))
# More time for the test driver alone. Timeouts inside the system still apply.
PATIENCE = 6 if EMULATED else 1
QEMU = os.environ.get("QEMU", "qemu-system-aarch64" if ARM else "qemu-system-x86_64")
OVMF = os.environ.get("OVMF", "/usr/share/OVMF")
VM_ROOT = os.environ.get("VM_ROOT", "")
SWTPM = os.environ.get("SWTPM", "swtpm")
CACHE = os.environ.get("CACHE", "none")
WRAP = shlex.split(os.environ.get("WRAP", ""))


def inside(path):
    path = str(path)
    return path[len(VM_ROOT) :] if VM_ROOT and path.startswith(VM_ROOT) else path


# Where a character is on a US keyboard, by QEMU's names, and what Shift makes of the key next to it.
KEYS = dict(zip(" \n\t-=[];'`\\,./", "spc ret tab minus equal bracket_left bracket_right semicolon apostrophe grave_accent backslash comma dot slash".split()))
SHIFTED = dict(zip('!@#$%^&*()_+{}:"~|<>?', "1234567890-=[];'`\\,./"))
HIDDEN = ("-display", "none", "-vga", "none", "-device", "virtio-gpu-pci")


class Port:
    """A Unix socket QEMU serves, read by a thread that notes when each byte came."""

    def __init__(self, path):
        self.path, self.data, self.marks, self.lock = str(path), b"", [], threading.Condition()

    def connect(self, until, heard=True):
        while True:
            self.sock = socket.socket(socket.AF_UNIX)
            try:
                self.sock.connect(self.path)
                break
            except OSError:
                self.sock.close()
                if time.time() > until:
                    raise
                time.sleep(0.002)
        if heard:
            threading.Thread(target=self.pump, daemon=True).start()

    def pump(self):
        while True:
            try:
                got = self.sock.recv(65536)
            except OSError:
                got = b""
            with self.lock:
                if not got:
                    self.data += b"\n<<closed>>"
                    self.lock.notify_all()
                    return
                self.marks.append((len(self.data), time.time()))
                self.data += got
                self.lock.notify_all()

    def wait(self, pattern, timeout, start=0):
        """The first match after `start`, and when its first byte came."""
        until = time.time() + timeout * PATIENCE
        with self.lock:
            while True:
                m = re.compile(pattern, re.S).search(self.data, start)
                if m:
                    return m, [t for at, t in self.marks if at <= m.start()][-1]
                left = until - time.time()
                if left <= 0 or b"<<closed>>" in self.data[start:]:
                    raise TimeoutError(f"no {pattern!r} in: {self.data[start:][-1500:].decode(errors='replace')}")
                self.lock.wait(left)


class VM:
    # Whether the machines find the sandbox image's registry. One that is not paired yet fetches that image ahead of its owner, 8 GB
    # on the disk of each, which took the whole of a hosted runner's (2027-01-02) and the room the tests themselves need.
    registry = False

    def __init__(self, folder, disks, memory=3072, cpus=4, args=(), vars_from=None, network=True, forward="", chip=True, order=True, sleeps=False):
        """`disks`: (name, file, kind) with kind nvme, virtio, sata or usb; a name starting with `~` keeps no changes.
        `chip`: with a security chip, whose memory is in the folder like the firmware's settings are.
        `order`: the firmware is told to start them in the order given, rather than keep an order of its own.
        `sleeps`: it can sleep. Its screen, network and shell then keep over a sleep what they were told, for the drivers of
        QEMU's own devices do not tell them again."""
        self.folder = pathlib.Path(folder)
        self.folder.mkdir(parents=True, exist_ok=True)
        self.vars = self.folder / "vars.fd"
        if not self.vars.exists():
            code = pathlib.Path(VM_ROOT + OVMF)
            self.vars.write_bytes((pathlib.Path(vars_from) if vars_from else code / "OVMF_VARS.fd").read_bytes())
        for s in ("console", "harness", "qmp"):
            (self.folder / s).unlink(missing_ok=True)
        f = inside(self.folder)
        machine = "virt,acpi=on,gic-version=3" if ARM else "q35"
        cpu = ["-accel", "tcg", "-cpu", "max"] if EMULATED else ["-enable-kvm", "-cpu", "host"]
        line = [*WRAP, QEMU, "-name", self.folder.name, *cpu, "-smp", str(cpus), "-m", str(memory)]
        # All its memory at once: left to itself QEMU hands over each piece when the machine first touches it, which no real
        # machine waits for and which took a quarter of a desktop's start.
        line += ["-object", f"memory-backend-ram,id=ram,size={memory}M,prealloc=on,prealloc-threads={cpus}", "-machine", f"{machine},memory-backend=ram"]
        # The firmware is one that wakes a processor again whose wake-up KVM dropped (../nix/default.nix, `ovmf`). With another,
        # a few starts in a hundred on a busy host stop for good after "BdsDxe: starting", before the kernel runs.
        # KVM drops the timer of a running machine too (2026-12-29, Linux 6.12): it stands still for 20 s, its console then has
        # "rcu_preempt kthread timer wakeup didn't happen", or it takes itself for hung and restarts.
        line += ["-drive", f"if=pflash,format=raw,readonly=on,file={OVMF}/OVMF_CODE.fd", "-drive", f"if=pflash,format=raw,file={f}/vars.fd"]
        line += [*HIDDEN, "-device", "qemu-xhci,id=xhci"]
        line += ["-device", "virtio-serial-pci", "-chardev", f"socket,id=con,path={f}/console,server=on,wait=off"]
        if ARM:
            # ArmVirtQemu writes to the PL011. There is no PS/2 keyboard on this machine.
            line += ["-serial", "chardev:con", "-device", "usb-kbd,bus=xhci.0"]
        else:
            line += ["-serial", "none", "-device", "virtconsole,chardev=con"]
        line += ["-chardev", f"socket,id=har,path={f}/harness,server=on,wait=off", "-device", "virtserialport,chardev=har,name=harness"]
        line += ["-qmp", f"unix:{f}/qmp,server=on,wait=off"]
        if network:
            line += ["-netdev", "user,id=net0" + (f",{forward}" if forward else ""), "-device", "virtio-net-pci,netdev=net0,romfile="]
        else:
            # Told of none, QEMU brings one of its own.
            line += ["-nic", "none"]
        for i, (name, file, kind) in enumerate(disks):
            keep = "off" if not name.startswith("~") else "on"
            name = name.lstrip("~")
            line += ["-drive", f"file={inside(file)},format=raw,if=none,id={name},snapshot={keep},cache={CACHE},aio=threads,discard=unmap"]
            first = f",bootindex={i + 1}" if order else ""
            line += ["-device", {
                "nvme": f"nvme,drive={name},serial={name},id=dev-{name}{first}",
                "virtio": f"virtio-blk-pci,drive={name},id=dev-{name}{first}",
                "sata": f"ide-hd,drive={name},id=dev-{name}{first}",
                "usb": f"usb-storage,bus=xhci.0,drive={name},id=dev-{name},removable=on{first}",
            }[kind]]
        if sleeps:
            line += ["-global", "ICH9-LPC.disable_s3=0"]
            kept = [i for i, word in enumerate(line) if word.startswith(("virtio-serial-pci", "virtio-gpu-pci", "virtio-net-pci"))]
            for n, i in enumerate(kept, 1):
                line[i] += f",bus=awake{n},x-pcie-pm-no-soft-reset=on"
            first = kept[0] - 1
            line[first:first] = [word for n in range(1, len(kept) + 1) for word in ("-device", f"pcie-root-port,id=awake{n},chassis={n},slot={n}")]
        self.log = open(self.folder / "qemu.log", "wb")
        self.chip = None
        if chip:
            (self.folder / "chip").mkdir(exist_ok=True)
            (self.folder / "chip" / "sock").unlink(missing_ok=True)
            self.chip = subprocess.Popen([*WRAP, SWTPM, "socket", "--tpm2", "--tpmstate", f"dir={f}/chip", "--ctrl", f"type=unixio,path={f}/chip/sock"], stdout=self.log, stderr=self.log, stdin=subprocess.DEVNULL)
            until = time.time() + 15
            while not (self.folder / "chip" / "sock").exists():
                if time.time() > until or self.chip.poll() is not None:
                    raise RuntimeError("the chip did not start: " + (self.folder / "qemu.log").read_text())
                time.sleep(0.005)
            tpm = "tpm-tis-device" if ARM else "tpm-crb"
            line += ["-chardev", f"socket,id=chip,path={f}/chip/sock", "-tpmdev", "emulator,id=tpm0,chardev=chip", "-device", f"{tpm},tpmdev=tpm0"]
        self.started = time.time()
        self.process = subprocess.Popen([*line, *args], stdout=self.log, stderr=self.log, stdin=subprocess.DEVNULL)
        try:
            self.console, self.harness = Port(self.folder / "console"), Port(self.folder / "harness")
            self.console.connect(time.time() + 15)
            self.harness.connect(time.time() + 15)
        except OSError:
            self.stop()
            raise RuntimeError((self.folder / "qemu.log").read_text())
        self.seq = self.mark = 0
        self.talking = threading.Lock()
        # QEMU makes this one last, on a busy host a moment after the others. There as a file it does not answer yet.
        monitor = Port(self.folder / "qmp")
        try:
            monitor.connect(time.time() + 15, heard=False)
        except OSError:
            self.stop()
            raise RuntimeError((self.folder / "qemu.log").read_text())
        self.monitor = monitor.sock.makefile("rw")
        self.monitor.readline()
        self.qmp("qmp_capabilities")
        if chip:
            threading.Thread(target=self.pulse, daemon=True).start()

    def ready(self, timeout=60):
        """Waits for the shell. Answers how long after the firmware handed over it answered."""
        _, at = self.harness.wait(rb"<<here>>\r?\n", timeout, self.mark)
        if not self.registry:
            self.run("grep -q ghcr.io /etc/hosts || { (cat /etc/hosts; echo 0.0.0.0 ghcr.io) > /run/hosts; mount --bind /run/hosts /etc/hosts; }", check=False)
        starts = [m.start() for m in re.finditer(rb"BdsDxe: starting", self.console.data)]
        if not starts:
            return at - self.started
        return at - [t for a, t in self.console.marks if a <= starts[-1]][-1]

    def run(self, command, timeout=60, check=True):
        """The output of a command in the machine."""
        self.seq += 1
        start, end = f"<{self.seq}<", f">{self.seq}>"
        at = len(self.harness.data)
        self.harness.sock.sendall(f"echo '{start}'; ( {command} ) 2>&1; echo \"{end}$?;\"\n".encode())
        m, _ = self.harness.wait(re.escape(start).encode() + rb"\n(.*?)" + re.escape(end).encode() + rb"(\d+);", timeout, at)
        said, code = m[1].decode(errors="replace").rstrip("\n"), int(m[2])
        if check and code:
            raise RuntimeError(f"{command!r} ended with {code}: {said}")
        return said

    def os(self, *words, timeout=60, check=True):
        said = self.run("os " + " ".join(map(shlex.quote, words)), timeout, check)
        return json.loads(said) if said.startswith(("{", '"')) else said

    def until(self, command, timeout=30, every=0.02):
        """How long until a command succeeds."""
        began = time.time()
        while True:
            try:
                self.run(command, timeout)
                return time.time() - began
            except RuntimeError:
                if time.time() - began > timeout * PATIENCE:
                    raise
                time.sleep(every)

    def qmp(self, command, **arguments):
        with self.talking:
            return self.say(command, arguments)

    def say(self, command, arguments):
        self.monitor.write(json.dumps({"execute": command, "arguments": arguments}) + "\n")
        self.monitor.flush()
        while True:
            r = json.loads(self.monitor.readline())
            if "error" in r:
                raise RuntimeError(r["error"]["desc"])
            if "return" in r:
                return r["return"]

    def pulse(self):
        """QEMU passes on what the emulated chip answered only when its main loop happens to wake, which can take a
        second and does on no real machine. Asking it something every few milliseconds keeps it awake."""
        while self.process.poll() is None:
            try:
                self.qmp("query-status")
            except (OSError, ValueError):
                return
            time.sleep(0.004)

    def type(self, text):
        """Presses keys on the machine's keyboard."""
        for c in text:
            plain = SHIFTED.get(c, c.lower())
            keys = [{"type": "qcode", "data": KEYS.get(plain, plain)}]
            if plain != c:
                keys.insert(0, {"type": "qcode", "data": "shift"})
            self.qmp("send-key", keys=keys, **{"hold-time": 20})
            time.sleep(0.05)

    def press(self, *names):
        """Keys that write nothing, by QEMU's names: `down`, `ret`."""
        for name in names:
            self.qmp("send-key", keys=[{"type": "qcode", "data": name}], **{"hold-time": 20})
            time.sleep(0.3)

    def restarted(self, timeout=60):
        """Waits for the next start after the machine was told to restart, and answers how long it took from the firmware."""
        if ARM:
            # Release builds of ArmVirtQemu need not print BdsDxe messages.
            self.mark = len(self.harness.data)
            self.started = time.time()
            return self.ready(timeout)
        seen = len(re.findall(rb"BdsDxe: starting", self.console.data))
        until = time.time() + timeout * PATIENCE
        while len(re.findall(rb"BdsDxe: starting", self.console.data)) <= seen:
            if time.time() > until or self.process.poll() is not None:
                raise TimeoutError("the machine did not start again")
            time.sleep(0.01)
        self.mark = len(self.harness.data)
        return self.ready(timeout)

    def ended(self, timeout=90):
        """Waits for the machine to turn itself off. All it still had to write goes to the host's disk first, which others use too."""
        return self.process.wait(timeout * PATIENCE)

    def stop(self):
        self.process.kill()
        self.process.wait()
        if hasattr(self, "monitor"):
            try:
                self.monitor.close()
            except OSError:
                pass
        if self.chip:
            self.chip.kill()
            self.chip.wait()
        if hasattr(self, "harness"):
            (self.folder / "console.log").write_bytes(self.console.data.replace(b"\r", b""))
            (self.folder / "harness.log").write_bytes(self.harness.data)

    def __enter__(self):
        return self

    def __exit__(self, wrong, *_):
        if wrong:
            # Of a machine that says nothing any more, this tells whether its processors work, wait or were never woken.
            try:
                (self.folder / "processors.log").write_text(self.qmp("human-monitor-command", **{"command-line": "info registers -a"}))
            except (OSError, ValueError, RuntimeError):
                pass
        self.stop()


def blank(path, gigabytes):
    with open(path, "wb") as f:
        f.truncate(int(gigabytes * (1 << 30)))
    return path


def copied(disk, path):
    """A copy of a disk, written out whole. What the host still keeps of it in memory goes to its disk when the machine first asks
    for something of its own to be kept, and the machine waits for all of that: for 43 s once, with 3 GB of it on a busy host."""
    subprocess.run(["cp", "--sparse=always", disk, path], check=True)
    with open(path, "r+b") as f:
        os.fsync(f.fileno())
    return path
