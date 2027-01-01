#!/usr/bin/env python3
"""../metal against a PC that is a virtual machine: rehearse.py <work folder> <images> <rescue.efi> [part ...]

The PC is made like a laptop somebody hands over: one NVMe disk with a Windows on it, a stick with one FAT partition, a
security chip, a watchdog, and a firmware that keeps its own order of what it starts. <images> is what make-images.sh
made. The driver is the real one, over SSH, and is told nothing it would not know of a real PC.

An overloaded machine can lose the signal that starts a virtual processor, and an OVMF without the patches of
../nix/default.nix waits for that processor for ever: "BdsDxe: starting" is then the console's last line, and
`info registers -a` shows a processor at f000:fff0. Take $OVMF from there.
"""
import contextlib, json, os, pathlib, re, shutil, subprocess, sys, threading, time

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from door import KEY, Door
from vm import VM, blank

work, images, rescue = pathlib.Path(sys.argv[1]).resolve(), pathlib.Path(sys.argv[2]).resolve(), pathlib.Path(sys.argv[3]).resolve()
PORT = int(os.environ.get("PORT", 22022))
os.environ["METAL"] = str(work / "metal")
SERIAL = "main"


def sh(command, **how):
    return subprocess.run(command, shell=True, check=True, capture_output=True, text=True, **how).stdout


class Pc(VM):
    """Its firmware's order is its own: QEMU is not told what to start first, which OVMF would obey at every start."""

    def __init__(self, folder):
        super().__init__(folder, [("main", folder / "disk.img", "nvme"), ("stick", folder / "stick.img", "usb")], memory=4096, cpus=4,
                         forward=f"hostfwd=tcp:127.0.0.1:{PORT}-:22", order=False,
                         args=["-global", "ICH9-LPC.noreboot=false"])

    def starts(self):
        return re.findall(rb"BdsDxe: starting (Boot[0-9A-F]{4}) \"([^\"]*)\"", self.console.data)


def metal(*words, fails=False, limit=1500):
    """Runs the driver and answers what it said."""
    began = time.time()
    r = subprocess.run([sys.executable, "-B", str(HERE / "../metal/metal.py"), "--pc", "vm", *map(str, words)], capture_output=True, text=True, timeout=limit)
    said = r.stdout + r.stderr
    print("    $ metal.py " + " ".join(map(str, words)) + f"   ({time.time() - began:.0f} s)\n" + "".join("      " + l + "\n" for l in said.splitlines()), flush=True)
    assert (r.returncode != 0) == fails, f"metal.py {words} ended with {r.returncode}"
    return said


def make(folder):
    """The disk with a Windows on it as a table shows it, and the stick the way stick.ps1 makes one."""
    shutil.rmtree(work / "metal", ignore_errors=True)
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(parents=True)
    blank(folder / "disk.img", 24)
    sh(f"sgdisk -n 1:2048:+100M -t 1:ef00 -c 1:'EFI system partition' -n 2:0:+16M -t 2:0c01 -c 2:'Microsoft reserved partition' "
       f"-n 3:0:0 -t 3:0700 -c 3:'Basic data partition' {folder}/disk.img")
    with open(folder / "disk.img", "r+b") as f:
        f.seek((100 + 16 + 1) << 20)
        f.write(b"\xeb\x52\x90NTFS    " + bytes(499) + b"\x55\xaa")
    metal("stick", folder / "files", "--rescue", rescue)
    blank(folder / "stick.img", 8)
    sh(f"printf 'label: dos\\nstart=2048, type=c, bootable\\n' | sfdisk {folder}/stick.img")
    size = (8 << 30) - (1 << 20)
    blank(folder / "fat.img", size / (1 << 30))
    sh(f"mkfs.vfat -F 32 -n STICK {folder}/fat.img; mcopy -s -i {folder}/fat.img {folder}/files/EFI {folder}/files/metal ::/; dd if={folder}/fat.img of={folder}/stick.img bs=1M seek=1 conv=notrunc,sparse; rm {folder}/fat.img",
       env=os.environ | {"MTOOLS_SKIP_CHECK": "1"})
    (work / "metal/vm/pc.json").write_text(f'{{"host": "127.0.0.1", "port": {PORT}, "disk": "{SERIAL}"}}')


@contextlib.contextmanager
def closed_network():
    """Nothing gets to the PC at its address, and `devices reach` leads to it, as behind a VPN that took its network over."""
    file, tools = work / "metal/vm/pc.json", work / "tools"
    facts, path = json.loads(file.read_text()), os.environ["PATH"]
    tools.mkdir(exist_ok=True)
    (tools / "devices").write_text(f"#!/bin/sh\necho \"vm's 127.0.0.1:22 answers here at http://127.0.0.1:{PORT} (until the daemon restarts, or --off).\"\n")
    (tools / "devices").chmod(0o755)
    file.write_text(json.dumps(facts | {"host": "127.0.0.9", "card": "vm"}))
    os.environ["PATH"] = f"{tools}:{path}"
    try:
        yield
    finally:
        os.environ["PATH"] = path
        file.write_text(json.dumps(json.loads(file.read_text()) | {"host": facts["host"], "card": None}))


@contextlib.contextmanager
def another_pc():
    """The stick is in a PC with another disk than the one written down."""
    file = work / "metal/vm/pc.json"
    before = file.read_text()
    file.write_text(json.dumps(json.loads(before) | {"disk": "other"}))
    try:
        yield
    finally:
        file.write_text(before)


def answers(limit=240):
    until = time.time() + limit
    while time.time() < until:
        r = subprocess.run([sys.executable, "-B", str(HERE / "../metal/metal.py"), "--pc", "vm", "status"], capture_output=True, text=True)
        if r.returncode == 0:
            return r.stdout
        time.sleep(2)
    raise TimeoutError("the PC does not answer")


def part_setup(pc):
    """The stick somebody made on Windows starts, is laid out anew from memory, and the way back holds."""
    assert "the rescue answers" in answers()
    said = metal("setup")
    assert "watchdog: iTCO_wdt" in said and "chip: 2" in said, said


def part_wifi(pc):
    """It joins the network whose name and password are on the stick: here a second simulated radio is that network."""
    name, password = "Home1234", ' a\\b "c" #1'
    metal("sh", f"printf '%s\\n%s\\n' '{name}' '{password}' > /stick/metal/wifi; sync; (sleep 1; systemctl reboot) > /dev/null 2>&1 &")
    time.sleep(8)
    answers()
    metal("sh", f"modprobe mac80211_hwsim radios=2; sleep 3; iwctl device wlan1 set-property Mode ap; sleep 1; iwctl ap wlan1 start '{name}' '{password}' > /dev/null; "
          "for i in $(seq 20); do iwctl station wlan0 show | grep -qE 'State +connected' && break; iwctl station wlan0 scan > /dev/null 2>&1; sleep 2; done; "
          "iwctl station wlan0 show | grep -E 'State +connected' && rm /stick/metal/wifi && sync")


def part_renew(pc):
    """A newer rescue takes the old one's place without anybody at the PC."""
    metal("rescue", "--new", rescue)
    metal("sh", "ls /stick/EFI/BOOT; efibootmgr | grep -i 'rescue\\|BootOrder'; ! ls /stick/EFI/BOOT/NEW.EFI 2> /dev/null")
    metal("sh", "(sleep 1; systemctl reboot) > /dev/null 2>&1 &")
    time.sleep(8)
    assert "the rescue answers" in answers()


def part_strangers(pc):
    """A disk with a Windows on it is not erased for the asking, nor is a PC that is not the one written down."""
    said = metal("install", images / "one", fails=True)
    assert "Basic data partition" in said, said
    with another_pc():
        for words in (["install", images / "one", "--erase", "other"], ["update", images / "one"], ["use"]):
            assert "this is not vm" in metal(*words, fails=True)
    assert "is no test PC" in metal("--pc", "nobody", "status", fails=True)
    assert "Basic data partition" in metal("sh", "sgdisk -p /dev/nvme0n1")


def part_install(pc):
    """And with its number it is: through the image's own installer, from the stick, and started from the disk."""
    door = Door()
    metal("enroll", door.file(work / "enroll.json"))
    said = metal("install", images / "one", "--erase", SERIAL)
    assert "2099.12.1.0 is on the disk" in said and "everything that was checked works" in said, said
    # It was told which sandbox it belongs to, and the stick that stays in it does not say so any more.
    assert "it connected itself to its sandbox" in said and door.asked[-1][1] == KEY, said
    metal("sh", "mkdir -p /tmp/b; mount -t vfat -o ro /dev/sda2 /tmp/b; "
          "ls /tmp/b; ! ls /tmp/b/intentic-enroll.json 2> /dev/null; r=$?; umount /tmp/b; exit $r")
    (work / "metal/vm/enroll.json").unlink()


def part_update(pc):
    """A good update stays. One whose engine cannot start and one that finds no root are given up for the one before."""
    with closed_network():
        said = metal("update", images / "two")
    # Two builds of one source: next to nothing of the second has to be sent.
    left = re.search(r"(\d+) of (\d+) MB are not there yet", said)
    assert "going through the PC's own connection" in said and left and int(left[1]) * 4 < int(left[2]), said
    said = metal("update", images / "bad", fails=True)
    assert "2099.12.2.0 is back" in said, said
    said = metal("update", images / "dead", fails=True)
    assert "2099.12.2.0 is back" in said and "Kernel panic" in said, said
    metal("check")
    # It holds nothing but this system, and somebody's data all the same. Asked while it runs, it goes on running.
    assert f"--erase {SERIAL}" in metal("install", images / "one", fails=True)
    metal("check")


def part_hang(pc):
    """Nothing winds the watchdog: the machine restarts by itself, into the rescue."""
    # Stopped, not ended: what is ended is started again.
    metal("sh", "for p in /proc/[0-9]*; do grep -q watchdog0 $p/maps 2> /dev/null; ls -l $p/fd 2> /dev/null | grep -q /dev/watchdog && kill -STOP ${p#/proc/}; done; true")
    before, began = len(pc.starts()), time.time()
    while len(pc.starts()) == before:
        # This chip lets the time pass twice, and the firmware says what it starts once it has read it from the stick.
        assert time.time() - began < 240, "nothing restarted it"
        time.sleep(1)
    print(f"    restarted by its watchdog after {time.time() - began:.0f} s")
    assert "the rescue answers" in answers()
    assert "cut off" in metal("logs")


def part_panic(pc):
    """The kernel dies while the system runs: its last words are in the rescue."""
    metal("start")
    metal("sh", "(sleep 1; echo c > /proc/sysrq-trigger) > /dev/null 2>&1 &")
    time.sleep(5)
    assert "the rescue answers" in answers()
    assert "Kernel panic" in metal("logs")


def part_dead(pc):
    """An image that cannot start from its own stick, and then a good one again."""
    said = metal("install", images / "dead", "--erase", SERIAL, fails=True)
    assert "never got as far" in said and "Kernel panic" in said, said
    metal("install", images / "one", "--erase", SERIAL)


def part_wrecked(pc):
    """The disk's table and the firmware's order are gone, and the power with them. Installing again is all it takes."""
    metal("sh", "for f in /sys/firmware/efi/efivars/BootOrder-*; do chattr -i $f; printf '\\007\\000\\000\\000' > /tmp/none; dd if=/tmp/none of=$f; done; dd if=/dev/zero of=/dev/nvme0n1 bs=1M count=8; true")
    pc.qmp("system_reset")
    said = answers()
    assert "the rescue answers" in said, said
    metal("install", images / "one", "--erase", SERIAL)


def part_use(pc):
    """In use it starts its disk by itself, and after three starts that did not work it stays in the rescue."""
    metal("use")
    metal("sh", "(sleep 1; os restart) > /dev/null 2>&1 &")
    time.sleep(8)
    until = time.time() + 200
    while "the target answers" not in answers():
        assert time.time() < until, "it stayed in the rescue"
        time.sleep(3)
    until = time.time() + 90
    while metal("sh", "cat /run/metal/stick/metal/boot").strip().splitlines()[-1].strip() != "use 0":
        assert time.time() < until, "a start that worked still counts against it"
        time.sleep(3)
    # It can be had back, and then stays.
    metal("rescue")
    assert "the rescue answers" in answers()
    metal("use")
    for n in range(3):
        # The power goes as soon as the disk is started, before anything could work.
        seen = len(pc.starts())
        pc.qmp("system_reset")
        until = time.time() + 200
        while not any(b"Intentic OS" == title for _, title in pc.starts()[seen + (1 if n else 0):]):
            assert time.time() < until, f"start {n + 1} did not get to the disk"
            time.sleep(0.05)
    pc.qmp("system_reset")
    time.sleep(5)
    said = answers()
    assert "the rescue answers" in said and "not started again" in said, said
    metal("no-use")


PARTS = ["setup", "wifi", "renew", "strangers", "install", "update", "hang", "panic", "dead", "wrecked", "use"]

if __name__ == "__main__":
    wanted = sys.argv[4:] or PARTS
    folder = work / "pc"
    if "setup" in wanted:
        make(folder)
    with Pc(folder) as pc:
        for name in wanted:
            began = time.time()
            print(f"{name}: {globals()['part_' + name].__doc__}", flush=True)
            globals()["part_" + name](pc)
            print(f"  ok, {time.time() - began:.0f} s", flush=True)
    print("everything holds")
