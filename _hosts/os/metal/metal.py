#!/usr/bin/env python3
"""Installs and tries Intentic OS on a real PC, again and again, from anywhere on its network.

    metal.py [--pc NAME] <command>

    stick <folder>            what goes on the PC's rescue stick, to be copied onto a FAT32 one (stick.ps1 does it on Windows)
    setup                     the first contact: lays the stick out, checks the way back, says what the PC is made of
    install <image>           erases the disk and installs the image the way its own stick would, then starts and checks it
        --erase SERIAL        the serial number of that disk, always: everything on it goes, somebody's sandboxes and sign-ins too
    enroll <file>             connects the PC to a sandbox by itself, now and after every install: `intentic-enroll.json`,
                              which "Save key file" on the computer's card there saves
    update <image>            puts a newer image in the spare slot, tries it, and says which of the two runs in the end
    check                     what a system that works must show; the system on the disk has to be up
    start                     starts the system on the disk once and waits for it
    rescue                    goes back to the rescue
        --new FILE            and puts this rescue.efi in its place, once it has started and answered
    use | no-use              lets the PC start its disk by itself from now on, or never again. After three starts in a row
                              that did not work it stays in the rescue
    status                    which system answers, and what happened last
    logs                      fetches everything the stick knows into the PC's folder here
    look [file.png]           what is on the screen: a desktop's picture, or a console's text
    sh [-t] <command>         runs a command as root in whichever system answers
    windows                   puts back the Windows the PC came with, from the drive with its backup

The first time:
    1. nix-build nix -A rescue, then `metal.py stick out --rescue result/rescue.efi`
    2. put `out` on an empty stick of 8 GB or more. On the PC's own Windows, as administrator: stick.ps1
    3. in the firmware's settings turn Secure Boot and Fast Boot off, and start the stick once from the firmware's menu
    4. `metal.py setup --host <the address on the PC's screen>`, and put the disk's serial number into its pc.json
    5. `metal.py install <image> --erase <serial>`. From here on nobody has to touch the PC, and the stick stays in it

What it cannot do: a PC that hangs before its watchdog is wound needs its power button held. It comes up in the rescue.

An <image> is a folder image/assemble.sh made with OS_HARNESS=1. The rescue comes first in the firmware's order and
everything else is started once, so a crash, a hang or a power cut ends in the rescue (rescue-start.sh, box.sh).

Only a PC somebody set up for it is ever touched: one with a folder here, that answers with the host key of the stick made
for it, and that has the disk its pc.json names. Any other is refused, whatever the command.

A PC's settings, keys and logs are in $METAL/<name>, never in the repository. Its pc.json: `disk`, the serial number of
the disk under test, and `host`, its address; without one, or when it moved, the network it was last seen on is searched.
With `card`, its name among the devices of the sandbox this runs in, the system on its disk is also reached through the
connection it keeps to that sandbox, wherever the two are.
"""
import argparse, datetime, hashlib, io, ipaddress, json, os, pathlib, re, shlex, shutil, subprocess, sys, tarfile, tempfile, time

HERE = pathlib.Path(__file__).resolve().parent
HOME = pathlib.Path("/work/.intentic/local/metal")
METAL = pathlib.Path(os.environ.get("METAL") or (HOME if HOME.parent.is_dir() else pathlib.Path.home() / ".config/intentic-metal"))


class Wrong(Exception):
    pass


def say(text):
    print(f"[{datetime.datetime.now():%H:%M:%S}] {text}", flush=True)


class Pc:
    def __init__(self, name):
        self.folder = METAL / name
        self.file = self.folder / "pc.json"
        self.facts = json.loads(self.file.read_text()) if self.file.exists() else {}
        self.key, self.known = self.folder / "key", self.folder / "known_hosts"
        self.enroll = self.folder / "enroll.json"
        self.through = None  # the port here that leads to it through its own connection, while that is the way taken

    def save(self, **facts):
        self.facts |= facts
        self.folder.mkdir(parents=True, exist_ok=True)
        self.file.write_text(json.dumps(self.facts, indent=4) + "\n")

    # ---- reaching it

    def ssh(self, *options):
        # Some ways to a PC (a NAT, a busy Wi-Fi) refuse connections for seconds on end, so each is tried for a while. The
        # tunnel's end is in this machine and says at once how it is.
        host, port = ("127.0.0.1", str(self.through)) if self.through else (self.facts.get("host", ""), str(self.facts.get("port", 22)))
        return ["ssh", "-q", "-i", str(self.key), "-p", port, "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "HostKeyAlias=pc",
                "-o", f"UserKnownHostsFile={self.known}", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=5", "-o", f"ConnectionAttempts={1 if self.through else 40}",
                "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=4", *options, f"root@{host}"]

    def run(self, command, send=b"", timeout=120, check=True, raw=False):
        try:
            r = subprocess.run([*self.ssh(), command], input=send, capture_output=True, timeout=timeout)
        except subprocess.TimeoutExpired:
            raise Wrong(f"no answer within {timeout} s: {command[:200]}") from None
        if check and r.returncode:
            raise Wrong((r.stderr + r.stdout).decode(errors="replace").strip() or f"{command[:200]} ended with {r.returncode}")
        return r.stdout if raw else r.stdout.decode(errors="replace").strip()

    def tunnel(self):
        """A port here that leads to the PC through the connection it keeps to this sandbox itself, or nothing. Only the system
        on the disk has one. Its own network may be closed to this side: a VPN on the computer this runs on takes over
        192.168.0.0/24, and jurek's Wi-Fi at times lets nobody in, while the PC is online all the same."""
        if not self.facts.get("card"):
            return None
        port = self.facts.get("tunnel", 2215)
        try:
            r = subprocess.run(["devices", "reach", self.facts["card"], "22", "--as", str(port)], capture_output=True, text=True, timeout=30)
            # One that somebody opened before is answered with the port it has.
            if r.returncode == 0 and (at := re.search(r"here at \S+:(\d+)", r.stdout)) and int(at[1]) != self.facts.get("tunnel"):
                self.save(tunnel=int(at[1]))
        except (OSError, subprocess.TimeoutExpired):
            pass
        # Whoever may not open one can still use one that is open.
        return self.facts.get("tunnel")

    def box(self, *words, **how):
        """A verb of box.sh, sent along each time: the stick needs nothing of this checkout."""
        self.run("cat > /run/rescue/box.sh", (HERE / "box.sh").read_bytes())
        return self.run(" ".join(["bash", "/run/rescue/box.sh", *map(lambda w: "'" + str(w).replace("'", "'\\''") + "'", words)]), **how)

    def who(self):
        """(`rescue` or `target`, the id of its start), or nothing. It is asked the way it answered last, and then the other.
        Everything here asks this first, so this is where another PC is turned away: the host key is the stick's, and goes
        with it when somebody puts it into another one."""
        before, disk = self.through, self.facts.get("disk")
        ask = "cat /run/rescue/role /run/metal/role 2> /dev/null; cat /proc/sys/kernel/random/boot_id"
        if disk:
            ask += f"; cat /sys/block/*/device/serial /sys/block/*/device/vpd_pg80 /sys/block/*/device/wwid 2> /dev/null | grep -aqF {shlex.quote(disk)} || echo another"
        for own in (bool(before), not before):
            self.through = self.tunnel() if own else None
            if not (self.through if own else self.facts.get("host")):
                continue
            try:
                # A network that lets nobody through says nothing, which is not waited for as long where there is another way.
                said = self.run(ask, timeout=6 if self.facts.get("card") and not own else 15).split()
            except Wrong:
                continue
            if said[2:] == ["another"]:
                raise Wrong(f"this is not {self.folder.name}: the PC that answers has no disk with the serial number {disk}. Its rescue stick may be in another PC. "
                            f"If {self.folder.name} got a new disk, take `disk` out of {self.file} and run `setup`")
            if len(said) == 2:
                if own and not before:
                    say(f"nothing gets to {self.facts.get('host', 'it')} from here: going through the PC's own connection")
                return tuple(said)
        self.through = before
        return None

    def find(self):
        """Looks for the PC by its host key among its last address's neighbours."""
        net = self.facts.get("network") or (self.facts.get("host") and str(ipaddress.ip_network(self.facts["host"] + "/24", strict=False)))
        if not net or self.facts.get("port", 22) != 22:
            return False
        hosts = [str(h) for h in ipaddress.ip_network(net).hosts()]
        key = self.known.read_text().split()[2]
        scan = ["ssh-keyscan", "-T", "3", "-t", "ed25519", *hosts]
        for line in (l for _ in range(3) for l in subprocess.run(scan, capture_output=True, text=True).stdout.splitlines()):
            if key in line and line.split()[0] != self.facts.get("host"):
                self.save(host=line.split()[0])
                say(f"the PC is at {self.facts['host']}")
                return True
        return False

    def wait(self, limit, not_start=None, want=None):
        """Who answers next: another start than `not_start`, and `want` when that is all that will do."""
        began = looked = time.time()
        while time.time() - began < limit:
            who = self.who()
            if who and who[1] != not_start and (want is None or who[0] == want):
                return who
            # Another address is no use where its network is closed to this side, and that may be somebody else's network then.
            if not self.through and time.time() - looked > 45:
                self.find()
                looked = time.time()
            time.sleep(2)
        return None

    def need(self, role=None):
        """Who answers, whichever it is or the one this needs; a PC that does not is an error."""
        who = self.who() or (self.find() and self.who())
        if not who:
            raise Wrong("the PC does not answer" + (", nor does its own connection" if self.facts.get("card") else "") + ". Its network may be closed to this side: by a VPN "
                        "on the computer this runs on, or by its router. If it shows the rescue's screen, its network is the problem; if it shows nothing or stands still, "
                        "hold its power button until it is off and start it again: it comes up in the rescue")
        if role and who[0] != role:
            raise Wrong(f"the PC runs the {who[0]}, and this needs the {role}")
        return who

    def rescue(self):
        """Brings the PC back to the rescue from wherever it is."""
        who = self.who() or (self.find() and self.who())
        if who and who[0] == "rescue":
            return who
        if who:
            say("leaving the system on the disk")
            # In use, the rescue would go straight on to the disk again.
            if self.run("cd /run/metal/stick/metal; if [ -e boot ]; then echo yes; rm -f boot; sync; fi; touch /run/metal/leave", check=False):
                say("from now on the PC waits in the rescue whenever it starts; `use` lets it start its disk by itself again")
        back = self.wait(300, who and who[1], "rescue")
        if not back:
            self.need("rescue")
        return back

    def disk(self):
        if not self.facts.get("disk"):
            raise Wrong(f"{self.file} names no `disk`: the serial number of the one to erase, as `setup` lists them")
        return self.facts["disk"]

    # ---- what happened there

    def fetch(self):
        """Brings the stick's records here and clears them there. Answers the folder they are in now."""
        self.run("cat > /run/rescue/box.sh", (HERE / "box.sh").read_bytes())
        r = subprocess.run([*self.ssh(), "bash /run/rescue/box.sh evidence"], capture_output=True, timeout=300)
        if r.returncode:
            raise Wrong("the records on the stick could not be read: " + r.stderr.decode(errors="replace").strip())
        to = self.folder / "runs" / f"{datetime.datetime.now():%Y%m%d-%H%M%S}"
        to.mkdir(parents=True)
        to.chmod(0o700)
        with tarfile.open(fileobj=io.BytesIO(r.stdout)) as t:
            t.extractall(to, filter="data")
        self.box("forget")
        return to

    def story(self, folder):
        """What the records say, in a few lines, and the last run's folder."""
        runs = sorted((folder / "runs").glob("*"), key=lambda p: int(p.name)) if (folder / "runs").is_dir() else []
        last = dict(l.split("=", 1) for l in (folder / "last").read_text().splitlines() if "=" in l) if (folder / "last").exists() else {}
        lines = []
        for r in runs:
            said = [l.split(";", 1) for l in text(r / "kernel.log").splitlines() if ";" in l[:60]]
            said = [(int(head.split(",")[2]) / 1e6, words) for head, words in said if head.count(",") >= 3]
            v = json.loads((r / "release.json").read_text())["version"] if (r / "release.json").exists() else "?"
            why = [words for _, words in said if words.startswith("verdict:")]
            if (r / "ended").exists():
                ended = text(r / "ended")
            elif why and "going back" in why[-1]:
                ended = f"gave itself up after {said[-1][0]:.0f} s: {why[-2].split(': ', 1)[1] if len(why) > 1 else 'see kernel.log'}"
            else:
                ended = "was cut off: a crash, a hang or no power" + (f". Its last words, after {said[-1][0]:.0f} s: {said[-1][1]}" if said else "")
            lines.append(f"{v}: " + (f"worked after {text(r / 'worked')} s, " if (r / "worked").exists() else "") + ended)
        for c in sorted((folder / "crashes").glob("*")) if (folder / "crashes").is_dir() else []:
            words = "\n".join(p.read_text(errors="replace") for p in sorted(c.glob("dmesg*")))
            panic = [l.split("] ", 1)[-1] for l in words.splitlines() if "Kernel panic" in l or "BUG:" in l or "lockup" in l]
            lines.append(f"the kernel died: {panic[0] if panic else 'see crashes/' + c.name}")
        if not runs:
            lines.append(f"what was started ({last.get('for', 'nothing')}) never got as far as its own programs")
        return lines, runs[-1] if runs else None


def text(path):
    return path.read_text(errors="replace").strip() if path.exists() else ""


def sums(path):
    h, n = hashlib.sha256(), 0
    with open(path, "rb") as f:
        while b := f.read(1 << 22):
            h.update(b)
            n += len(b)
    return h.hexdigest(), n


BOOT = 64 << 20


def image(folder):
    folder = pathlib.Path(folder)
    offer = json.loads((folder / "release.json").read_text())
    kernel, root = sums(folder / "kernel.efi"), sums(folder / "root.img")
    if kernel[0] != offer["kernelSha256"] or root[1] != offer["rootBytes"]:
        raise Wrong(f"{folder} is not one image: its parts do not belong together")
    return folder, offer, root


def send(pc, file, command):
    """A file as a stream of zstd into a command on the PC."""
    z = subprocess.Popen(["zstd", "-qc", "-3", "-T0", str(file)], stdout=subprocess.PIPE)
    r = subprocess.run([*pc.ssh(), command], stdin=z.stdout, capture_output=True, timeout=3600)
    z.stdout.close()
    if z.wait() or r.returncode:
        raise Wrong((r.stderr + r.stdout).decode(errors="replace").strip() or f"sending {file} broke off")


SLOW = 100 << 10


def follow(pc, sending, f, size, every=5, window=60, limit=7200):
    """Watches a file go out until its sender ends. A Wi-Fi can fall to a packet a second without breaking off, and stays
    so until it is joined again (seen on jurek), so a minute at next to nothing has the PC do that."""
    at = lambda: os.lseek(f.fileno(), 0, os.SEEK_CUR)  # the sender reads through this same place in the file
    began = said = time.time()
    seen = [(began, at())]
    while sending.poll() is None and time.time() - began < limit:
        try:
            sending.wait(every)
        except subprocess.TimeoutExpired:
            pass
        now, sent = time.time(), at()
        seen = [s for s in seen if now - s[0] <= window + every] + [(now, sent)]
        past = now - seen[0][0]
        speed = (sent - seen[0][1]) / past
        left = f", about {(size - sent) / speed / 60:.0f} min left" if speed > SLOW else ""
        if now - said >= 60:
            say(f"  {sent >> 20} of {size >> 20} MB, {speed / (1 << 20):.1f} MB/s{left}")
            said = now
        if past >= window and speed < SLOW and sent < size and not pc.through:
            say(f"only {speed / 1024:.0f} KB/s: having the PC join its Wi-Fi again")
            # Its init starts the key exchange again two seconds later. On a cable there is none, and nothing happens.
            try:
                pc.run("p=$(pidof wpa_supplicant) && { setsid sh -c \"sleep 1; kill $p\" > /dev/null 2>&1 < /dev/null & } || true", check=False)
            except Wrong:
                pass
            seen = [(time.time(), at())]


def carry(pc, file, to):
    """A large file onto the PC. A Wi-Fi breaks off now and then, so what has arrived counts, also the next time this is run."""
    size, whole, tries = file.stat().st_size, 1 << 20, 10
    while True:
        there = int(pc.run(f"stat -c %s {to} 2> /dev/null || echo 0"))
        have = there if there == size else 0 if there > size else there // whole * whole
        if have:
            with open(file, "rb") as f:
                mine = hashlib.sha256(f.read(have)).hexdigest()
            if pc.run(f"head -c {have} {to} | sha256sum", timeout=300).split()[0] != mine:
                have = 0
        if there and not have:
            pc.run(f"rm {to}")
        if have == size:
            return
        if not tries:
            raise Wrong(f"sending {file.name} broke off again and again; {have >> 20} MB of it are there")
        tries -= 1
        with open(file, "rb") as f:
            f.seek(have)
            # Written to its own place, so that what an earlier try still had under way does no harm.
            sending = subprocess.Popen([*pc.ssh(), f"dd of={to} ibs=64k obs={whole} seek={have // whole} conv=notrunc"], stdin=f,
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                follow(pc, sending, f, size)
            finally:
                sending.kill()
                sending.wait()
        # It may have broken off because the way to the PC is closed now: the other one is looked for too.
        pc.wait(180)


def tree(blocks):
    """How many blocks the sums over so many blocks take, level by level: 128 to a block, up to a single one."""
    levels = []
    while blocks > 1:
        blocks = (blocks + 127) // 128
        levels.append(blocks)
    return levels


def sums_there(pc):
    """The sum of every block of the system that runs. The PC has them ready: they are what its kernel checks each block it
    reads against, behind the system in its slot, the top level first. The root hash it was started with proves them."""
    said = re.search(r"verity 1 \S+ \S+ 4096 4096 (\d+) \1 sha256 ([0-9a-f]{64}) -", pc.run("cat /proc/cmdline"))
    if not said:
        return []
    blocks = int(said[1])
    levels = tree(blocks)
    all_of_it = sums = pc.run(f"dd if=/dev/$(ls /sys/block/dm-0/slaves) bs=4096 skip={blocks + sum(levels[1:])} count={levels[0]} 2> /dev/null", raw=True, timeout=600)
    for _ in levels:
        sums = b"".join(hashlib.sha256(sums[i:i + 4096]).digest() for i in range(0, len(sums), 4096))
        sums += bytes(-len(sums) % 4096 if len(sums) > 32 else 0)
    return [all_of_it[i * 32:i * 32 + 32] for i in range(blocks)] if sums.hex() == said[2] else []


def carry_system(pc, file, whole, to):
    """The system's image onto the PC. Most of it is in the system that runs there, so what goes is the blocks that are not,
    and a list of where each stretch comes from. Between two builds that is a tenth of the image."""
    known = {}
    for i, h in enumerate(sums_there(pc)):
        known.setdefault(h, i)
    parts, count = [], 0
    news = pc.folder / "new"
    with open(file, "rb") as f, open(news, "wb") as out:
        while b := f.read(4096):
            at = known.get(hashlib.sha256(b).digest())
            source, at = ("new", count) if at is None else ("/dev/dm-0", at)
            if source == "new":
                out.write(b)
                count += 1
            if parts and parts[-1][0] == source and parts[-1][1] + parts[-1][2] == at:
                parts[-1][2] += 1
            else:
                parts.append([source, at, 1])
    try:
        say(f"{news.stat().st_size >> 20} of {whole[1] >> 20} MB are not there yet")
        carry(pc, news, f"{to}/new")
    finally:
        news.unlink()
    pc.run(f"cd {to} && while read -r from at n; do dd if=$from bs=4096 skip=$at count=$n 2> /dev/null || exit 1; done > root.img; rm -f new",
           "".join(f"{source} {at} {n}\n" for source, at, n in parts).encode(), timeout=900)
    if pc.run(f"sha256sum {to}/root.img", timeout=600).split()[0] != whole[0]:
        raise Wrong("what was put together on the PC is not the image that was sent")


def report(pc):
    """Fetches the records and says what they hold. Answers the last run's folder."""
    folder = pc.fetch()
    lines, last = pc.story(folder)
    for l in lines:
        say(f"  {l}")
    say(f"  records: {folder}")
    return last


# ---- the commands


def cmd_stick(pc, a):
    to = pathlib.Path(a.folder)
    if to.exists() and any(to.iterdir()):
        raise Wrong(f"{to} is not empty")
    rescue = pathlib.Path(a.rescue or os.environ.get("RESCUE", ""))
    if not rescue.is_file():
        raise Wrong("--rescue names rescue.efi: nix-build nix -A rescue")
    pc.folder.mkdir(parents=True, exist_ok=True)
    pc.folder.chmod(0o700)
    host = pc.folder / "host_key"
    for k, who in ((pc.key, "metal.py"), (host, "a PC under test")):
        if not k.exists():
            subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", who, "-f", str(k)], check=True)
    pc.known.write_text("pc " + " ".join(host.with_suffix(".pub").read_text().split()[:2]) + "\n")
    (to / "EFI/BOOT").mkdir(parents=True)
    (to / "metal").mkdir()
    shutil.copyfile(rescue, to / "EFI/BOOT/BOOTX64.EFI")
    shutil.copyfile(host, to / "metal/host_key")
    shutil.copyfile(pc.key.with_suffix(".pub"), to / "metal/authorized_keys")
    pc.save()
    say(f"copy what is in {to} onto an empty FAT32 stick, and add metal/wifi: the network's name and its password, a line each")


def cmd_setup(pc, a):
    if a.host:
        pc.save(host=a.host)
    pc.need("rescue")
    before = pc.who()
    said = pc.box("settle-stick", timeout=900)
    say(f"the stick: {said}")
    # The way back is what everything else leans on, so it is walked once before there is anything to come back from.
    say("starting the rescue again, by the way everything else will come back")
    pc.box("go", "again", "setup")
    if not pc.wait(300, before[1], "rescue"):
        raise Wrong("the PC did not come back to the rescue: look at its screen")
    facts = pc.box("facts")
    (pc.folder / "facts.txt").write_text(facts + "\n")
    order = [l for l in facts.splitlines() if l.startswith(("BootOrder", "BootCurrent"))]
    current, first = order[0].split()[1], order[1].split()[1].split(",")[0]
    if current != first:
        raise Wrong(f"the firmware started {current} and keeps {first} first: it does not take the order it is given")
    print(facts.split("== devices")[0])
    if "Secure Boot: on" in facts:
        say("Secure Boot is on, and images made for testing are signed by nobody: turn it off in the firmware's settings")
    if "watchdog: none" in facts:
        say("this PC has no watchdog the rescue knows, so one that hangs needs its power button")
    if not pc.facts.get("disk"):
        say(f"now put the serial number of the disk to erase into {pc.file}, as `disk`")


def cmd_enroll(pc, a):
    said = json.loads(pathlib.Path(a.file).read_text())
    if not (str(said.get("sandbox", "")).startswith(("https://", "http://")) and said.get("key")):
        raise Wrong(f"{a.file} is not a key file: it names a `sandbox` and a `key`")
    pc.save()
    pc.enroll.touch(0o600)
    pc.enroll.chmod(0o600)
    pc.enroll.write_text(json.dumps({"sandbox": said["sandbox"], "key": said["key"]}) + "\n")
    say(f"every install from now on connects the PC to {said['sandbox']}")
    who = pc.who() or (pc.find() and pc.who())
    if who and who[0] == "target":
        enrolled(pc, hand_over=True)


def enrolled(pc, hand_over=False):
    """Sees the system on the disk connect itself, with what an install brought or with what it is handed now."""
    if hand_over:
        pc.run("umask 077; mkdir -p /var/lib/os/stick; cat > /var/lib/os/stick/enroll.json; setsid /usr/lib/os/enroll > /var/log/os/enroll.log 2>&1 < /dev/null &", pc.enroll.read_bytes())
    until = time.time() + 300
    while pc.run("ls /var/lib/os/stick/enroll.json 2> /dev/null || true"):
        if time.time() > until:
            raise Wrong("the PC works, and did not connect to its sandbox yet. It goes on trying: " + pc.run("tail -n 5 /var/log/os/enroll.log", check=False))
        time.sleep(3)
    if pc.run("ls /var/lib/os/stick/enroll.json.bad 2> /dev/null || true"):
        raise Wrong("the PC could not read its key file")
    say("it connected itself to its sandbox")


def put_stick(pc, folder, offer, root):
    """The two partitions of the image's own stick (../image/assemble.sh): a kernel looks its root up by the partition's id."""
    with tempfile.NamedTemporaryFile() as boot, open(folder / "disk.img", "rb") as disk:
        disk.seek(1 << 20)
        boot.write(disk.read(BOOT))
        boot.flush()
        send(pc, boot.name, f"bash /run/rescue/box.sh put-boot {sums(boot.name)[0]} {BOOT}")
    h = offer["rootHash"][32:]
    send(pc, folder / "root.img", f"bash /run/rescue/box.sh put-root {root[0]} {root[1]} {h[:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:]}")


def cmd_install(pc, a):
    folder, offer, root = image(a.image)
    version = offer["release"]["version"]
    d = pc.disk()
    # Before anything happens to the PC, which may be in use.
    if a.erase != d:
        strangers = pc.box("strangers", d) if pc.need()[0] == "rescue" else ""
        raise Wrong(f"installing erases {pc.folder.name}'s disk {d} with everything on it, somebody's sandboxes and sign-ins too"
                    + (f". It holds something that is not Intentic OS:\n{strangers}\n" if strangers else ". ") + f"To keep it all, `update`. To erase it: --erase {d}")
    pc.rescue()
    if ((records := pc.fetch()) / "runs").exists():
        say(f"what was on the stick from before is in {records}")
    say(f"sending {version} ({root[1] >> 20} MB) to the stick")
    pc.box("no-use")
    put_stick(pc, folder, offer, root)
    if pc.enroll.exists():
        pc.box("put-enroll", send=pc.enroll.read_bytes())
    pc.box("job", 900, send=f"""
set -e
name=
for s in /sys/block/*/device/serial /sys/block/*/device/vpd_pg80 /sys/block/*/device/wwid; do
    if grep -aq '{d}' "$s" 2> /dev/null; then name=${{s#/sys/block/}}; name=${{name%%/*}}; break; fi
done
[ -n "$name" ] || {{ echo 'the disk is not there: {d}'; exit 1; }}
os install /dev/$name --erase | tee "$OUT/install.json"
grep -q Installed "$OUT/install.json"
while [ -e /run/os/installing ]; do sleep 1; done
[ ! -e /run/os/install-failed ] || {{ cat /run/os/install-failed; exit 1; }}
os status
""".encode())
    start = pc.who()
    say(pc.box("go", "stick", f"installing {version}"))
    if not pc.wait(1500, start[1], "rescue"):
        pc.need("rescue")
    pc.box("drop-enroll")
    last = report(pc)
    if not last or text(last / "code") != "0":
        raise Wrong(f"{version} was not installed" + (": " + text(last / "log.txt")[-600:] if last else ""))
    key = json.loads(text(last / "install.json").splitlines()[0])["Installed"]["recovery"]
    pc.save(recovery=key, installed=version)
    pc.box("tidy")
    say(f"{version} is on the disk")
    cmd_start(pc, a)
    cmd_check(pc, a)
    if pc.enroll.exists():
        enrolled(pc)


def cmd_start(pc, a, quiet=False):
    """Starts the disk once. Comes back only with a system that works and stays."""
    start = pc.rescue()
    pc.box("no-job", 600)
    say(pc.box("go", "disk", "a start", pc.disk()))
    hold(pc, start[1])


def hold(pc, start):
    who = pc.wait(700, start)
    if who and who[0] == "target":
        pc.run("touch /run/metal/hold")
        until = time.time() + 180
        while time.time() < until:
            if pc.run("cat /run/metal/worked 2> /dev/null || true", check=False, timeout=20):
                say(f"it works, {pc.run('cat /run/metal/worked')} s after its kernel started")
                return who
            now = pc.who()
            if now and now[1] != who[1]:
                who = now
                break
            time.sleep(2)
        else:
            say("the system answers, but it does not work: " + pc.run("cat /run/os/services.json; cat /run/os/network.json", check=False)[:1500])
            pc.rescue()
    if not pc.wait(300, start, "rescue"):
        pc.need("rescue")
    report(pc)
    raise Wrong("the system on the disk did not work, and the PC is back in the rescue")


def cmd_update(pc, a):
    folder, offer, root = image(a.image)
    version = offer["release"]["version"]
    pc.disk()
    if (pc.who() or (pc.find() and pc.who()) or [""])[0] == "rescue":
        say("starting the system on the disk, which is what gets the update")
        cmd_start(pc, a)
    who = pc.need("target")
    status = json.loads(pc.run("os status"))["Status"]
    before = status["release"]["version"]
    to, offered = "/var/tmp/metal-update", ("release.json", "release.sig", "release.slh.sig")
    for f in offered:
        if not (folder / f).exists():
            raise Wrong(f"{folder} has no {f}: a release is signed (test/make-images.sh)")
    # The offer without the system first: what the PC has against it, a key it does not know above all, it says of that much,
    # and the rest is half an hour's copying.
    pc.run(f"rm -rf {to}-offer; mkdir -p {to} {to}-offer")
    for f in offered:
        carry(pc, folder / f, f"{to}-offer/{f}")
    said = pc.run(f"os stage {to}-offer; mv {to}-offer/* {to}/; rmdir {to}-offer")
    if "the release has no kernel" not in said:
        raise Wrong(f"it would be refused: {said}")
    say(f"sending {version} beside {before}")
    carry(pc, folder / "kernel.efi", f"{to}/kernel.efi")
    carry_system(pc, folder / "root.img", root, to)
    said = pc.run(f"os stage {to}; rm -rf {to}", timeout=900)
    if said != '"Done"':
        raise Wrong(f"it was refused: {said}")
    pc.run("echo 600 > /run/metal/stick/metal/limit; sync; touch /run/metal/leave")
    say("trying it")
    now = pc.wait(900, who[1])
    if now and now[0] == "target":
        try:
            hold_same(pc, now)
        except Wrong:
            now = pc.wait(300, now[1])
    if now and now[0] == "rescue":
        report(pc)
        say(f"{version} did not stay up; starting what the firmware has now")
        cmd_start(pc, a)
    pc.need("target")
    after = json.loads(pc.run("os status"))["Status"]
    runs = after["release"]["version"]
    say(f"{runs} runs" + (f"; {version} is remembered as one that failed" if after["failed"] == offer["rootHash"] else ""))
    if runs != version:
        # It answers before all of it is there, and whoever comes next would find it half started.
        hold_same(pc, pc.need("target"))
        raise Wrong(f"{version} was given up and {runs} is back, as it should be with a bad one")
    pc.save(installed=runs)


def hold_same(pc, who):
    until = time.time() + 240
    while time.time() < until:
        now = pc.who()
        if now and now[1] != who[1]:
            raise Wrong("it went away")
        if now and pc.run("cat /run/metal/worked 2> /dev/null || true", check=False, timeout=20):
            pc.run("touch /run/metal/hold")
            say(f"it works, {pc.run('cat /run/metal/worked')} s after its kernel started")
            return
        time.sleep(2)
    raise Wrong("it does not work")


CHECKS = r"""
bad=0
no() { echo "NO    $1"; bad=1; }
is() { if eval "$2" > /tmp/check 2>&1; then echo "ok    $1"; else no "$1: $(tail -c 300 /tmp/check | tr '\n' ' ')"; fi; }
status=$(os status)
is 'installed, and no update on trial' "echo '$status' | grep '\"installed\":true' && echo '$status' | grep '\"trial\":false'"
is 'the disk opens by itself with the security chip' "echo '$status' | grep '\"guard\":\"chip\"'"
is 'no service crashed' "! os services | grep -oE '\"name\":\"[a-z]+\",\"state\":\"[a-z]+\",\"upMs\":[0-9]+,\"crashes\":[1-9][0-9]*'"
is 'a network with an address' "os network | grep '\"online\":true'"
is 'names on the internet' 'nslookup cache.nixos.org'
is 'the clock is right' '[ $(date +%Y) -ge 2026 ]'
is 'a hang restarts it' "dmesg | grep 'watchdog: the machine restarts itself'"
# Bluetooth is not in the system yet (../README.md), and neither is its firmware.
is 'no driver lacks its firmware' "! dmesg | grep -v 'Bluetooth: ' | grep -iE 'firmware.*(fail|not found|missing)|failed to load.*(ucode|firmware)'"
# A program that waits for what is always there: more than half a processor for four seconds, by hundredths of a second, and
# no data moved, as the engine does that fetches the first sandbox's image; and still so half a minute later.
spent() { cat /proc/[0-9]*/stat 2> /dev/null | sed 's/ (.*) / x /' | awk '{ print $1, $14 + $15 }'; }
moved() { cat /proc/$1/io 2> /dev/null | awk '/^[rw]char/ { s += $2 } END { printf "%.0f", s }'; }
spins() {
  spent > /tmp/spent; sleep 4
  spent | awk 'NR == FNR { was[$1] = $2; next } $1 in was && $2 - was[$1] > 200 { print $1 }' /tmp/spent - | while read -r p; do
    before=$(moved $p); sleep 1
    [ $(($(moved $p) - before)) -gt 1000000 ] || echo "$p $(tr '\0' ' ' < /proc/$p/cmdline)"
  done
}
calm() { for _ in 1 2 3 4 5 6 7 8; do said=$(spins); [ -n "$said" ] || return 0; done; echo "$said"; return 1; }
is 'nothing keeps a processor busy' calm
# Its compositor puts one over the screen when it does not understand its own settings, and works on.
is 'no error across the screen' '! pidof swaynag'
is 'no kernel fault' "! dmesg | grep -E 'BUG:|WARNING: .*CPU#|Call Trace|Oops'"
mkdir -p /tmp/c/bin && cp /usr/bin/busybox /tmp/c/bin/ && ln -sf busybox /tmp/c/bin/sh
tar -C /tmp/c -c . | docker import - tiny > /dev/null 2>&1
is 'a container with a network' "docker run --rm tiny /bin/busybox ping -c1 -W5 1.1.1.1"
is 'an untrusted one in a machine of its own' "docker run --rm --runtime kata tiny /bin/busybox uname -r"
echo; echo 'Devices without a driver:'
for d in /sys/bus/pci/devices/*; do [ -e $d/driver ] || echo "      $(cat $d/class) $(cat $d/vendor):$(cat $d/device)"; done
exit $bad
"""


def cmd_check(pc, a):
    pc.need("target")
    # What it counts of its own use goes to the sandbox it is connected to: it is one of ours.
    pc.run("HOME=/var/home/intentic su -s /bin/sh intentic -c 'ic os telemetry set send'", check=False)
    r = subprocess.run([*pc.ssh(), "bash -s"], input=CHECKS.encode(), capture_output=True, timeout=400)
    print(r.stdout.decode(errors="replace").strip())
    if r.returncode:
        raise Wrong("not everything works; the system is still up, to be looked at (`metal.py sh`)")
    say("everything that was checked works")


def cmd_rescue(pc, a):
    who = pc.rescue()
    report(pc)
    if a.new:
        say("sending the new rescue")
        pc.box("put-rescue", sums(a.new)[0], send=pathlib.Path(a.new).read_bytes(), timeout=900)
        pc.box("go", "new", "a new rescue")
        if not pc.wait(400, who[1], "rescue"):
            raise Wrong("the new rescue does not answer. Switch the PC off and on again: the old one is still what it starts")
        pc.box("keep-rescue")
    say("the PC is in the rescue")


def cmd_use(pc, a):
    who = pc.who()
    if who and who[0] == "target":
        pc.run("echo 'use 0' > /run/metal/stick/metal/boot; sync")
    else:
        pc.rescue()
        pc.box("use")
    say("the PC starts its disk by itself, by way of the rescue")


def cmd_no_use(pc, a):
    who = pc.who()
    pc.run("rm -f /run/metal/stick/metal/boot; sync") if who and who[0] == "target" else (pc.rescue(), pc.box("no-use"))
    say("the PC waits in the rescue whenever it starts")


def cmd_status(pc, a):
    who = pc.need()
    say(f"the {who[0]} answers " + ("through its own connection" if pc.through else f"at {pc.facts['host']}"))
    if who[0] == "rescue":
        print(pc.run("cat /run/rescue/said; tail -n 8 /stick/metal/history"))
    else:
        print(pc.run("os status; tail -n 8 /run/metal/stick/metal/history"))


def cmd_logs(pc, a):
    pc.rescue()
    report(pc)


def cmd_look(pc, a):
    pc.need("target")
    if not pc.run("ls -d /run/user/1000/wayland-1 2> /dev/null || true"):
        print(pc.run("fold -w $(stty -F /dev/tty1 size | cut -d' ' -f2) /dev/vcs1 | sed 's/ *$//' | grep ."))
        return
    r = subprocess.run([*pc.ssh(), "su -s /bin/sh intentic -c 'XDG_RUNTIME_DIR=/run/user/1000 WAYLAND_DISPLAY=wayland-1 /usr/lib/os/programs/bin/grim -'"],
                       capture_output=True, timeout=60)
    if r.returncode:
        raise Wrong("no picture: " + r.stderr.decode(errors="replace").strip())
    pathlib.Path(a.file).write_bytes(r.stdout)
    say(f"the screen is in {a.file}")


def cmd_sh(pc, a):
    pc.need()
    sys.exit(subprocess.run([*pc.ssh(*(["-t"] if a.t else [])), " ".join(a.words)]).returncode)


def cmd_windows(pc, a):
    pc.rescue()
    pc.box("no-use")
    sys.exit(subprocess.run([*pc.ssh("-t"), f"bash /run/rescue/box.sh windows {pc.disk()}"]).returncode)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter, usage=argparse.SUPPRESS)
    p.add_argument("--pc", default=os.environ.get("METAL_PC", "jurek"))
    s = p.add_subparsers(dest="command", required=True)
    c = s.add_parser("stick"); c.add_argument("folder"); c.add_argument("--rescue")
    c = s.add_parser("setup"); c.add_argument("--host")
    c = s.add_parser("install"); c.add_argument("image"); c.add_argument("--erase", default="")
    c = s.add_parser("enroll"); c.add_argument("file")
    c = s.add_parser("update"); c.add_argument("image")
    c = s.add_parser("sh"); c.add_argument("-t", action="store_true"); c.add_argument("words", nargs=argparse.REMAINDER)
    c = s.add_parser("rescue"); c.add_argument("--new")
    c = s.add_parser("look"); c.add_argument("file", nargs="?", default="screen.png")
    for name in ("check", "start", "use", "no-use", "status", "logs", "windows"):
        s.add_parser(name)
    a = p.parse_args()
    pc = Pc(a.pc)
    try:
        if a.command != "stick" and not pc.file.exists():
            known = ", ".join(sorted(f.parent.name for f in METAL.glob("*/pc.json"))) or "none"
            raise Wrong(f"{a.pc} is no test PC of Intentic OS (there is: {known}). One becomes it with a rescue stick made for it: --help")
        # Two runs at once would restart the PC under each other.
        if a.command not in ("status", "sh", "look", "stick"):
            pc.folder.mkdir(parents=True, exist_ok=True)
            import fcntl

            lock = open(pc.folder / "lock", "w")
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                raise Wrong("another metal.py is at work on this PC") from None
        globals()["cmd_" + a.command.replace("-", "_")](pc, a)
    except Wrong as e:
        say(f"STOP: {e}")
        sys.exit(1)


main()
