#!/usr/bin/env python3
"""The whole system, end to end, in virtual machines: system.py <work folder> <images> [test ...]

<images> holds folders assemble.sh made with OS_HARNESS=1: `one`, and for the update tests `two` (newer), `bad` (newer
still, its engine cannot start) and `dead` (newer still, its kernel looks for a root nobody has). Each needs its two
signatures except `one`. See make-images.sh.
"""
import functools, http.server, json, os, pathlib, re, shutil, subprocess, sys, threading, time

sys.path.insert(0, str(pathlib.Path(__file__).parent))
import person
from door import CODE, KEY, ORGANISATION_KEY, Door
from vm import VM, WRAP, blank, inside

CRYPTSETUP = os.environ.get("CRYPTSETUP", "cryptsetup")

work, images = pathlib.Path(sys.argv[1]).resolve(), pathlib.Path(sys.argv[2]).resolve()
work.mkdir(parents=True, exist_ok=True)
numbers = {}
for tool, given in ("wpa_cli", "WPA_CLI"), ("router", "STUCK_ROUTER"):
    if given in os.environ:
        (images / "tools").mkdir(exist_ok=True)
        # make-images.sh left one here already, read-only as the Nix store has it, which only root could write over.
        (images / "tools" / tool).unlink(missing_ok=True)
        shutil.copy(os.environ[given], images / "tools" / tool)


def note(name, value):
    numbers[name] = value
    print(f"    {name}: {value:.3f} s" if isinstance(value, float) else f"    {name}: {value}", flush=True)


def say(vm, pattern=""):
    return vm.run(f"dmesg | grep -E '\\] (init|network|devices|clock|control|install|data|keys|chip|trial|verdict|update|memory|welcome): {pattern}' || true")


def install(vm, disk, passphrase=""):
    """Installs and answers the recovery key, or nothing when the disk is not encrypted."""
    if passphrase:
        said = json.loads(vm.run(f"echo '{passphrase}' | os install {disk} --erase --passphrase"))
    else:
        said = vm.os("install", disk, "--erase")
    return said["Installed"]["recovery"]


def status(vm):
    return vm.os("status")["Status"]


def test_stick():
    """Starts from the stick, gets an address and the time, and installs without a restart."""
    folder = work / "stick"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    disk = blank(folder / "disk.img", 24)
    with VM(folder, [("~stick", images / "one" / "disk.img", "usb"), ("main", disk, "nvme")]) as vm:
        note("stick to a shell", vm.ready())
        assert vm.os("status")["Status"]["installed"] is False
        assert "verity" in vm.run("cat /proc/mounts /sys/block/dm-0/dm/uuid /sys/block/dm-0/dm/name; ls /sys/block/dm-0/slaves; dmesg | grep -i verity || true")
        vm.until("grep -q '\"online\":true' /run/os/network.json", 15)
        note("address", say(vm, ".* is [0-9.]+/"))
        refused = vm.os("install", "/dev/sda", "--erase", check=False)
        assert "Refused" in refused, refused
        began = time.time()
        (folder / "recovery").write_text(install(vm, "/dev/nvme0n1"))
        vm.until("test -d /var/lib/os")
        note("install to a usable machine", time.time() - began)
        vm.until("os services | grep -q '\"name\":\"engine\",\"state\":\"up\"'", 40)
        note("install to a running engine", time.time() - began)
        vm.until("! test -e /run/os/installing", 60)
        note("install to a stick that can come out", time.time() - began)
        assert not vm.run("cat /run/os/install-failed 2> /dev/null || true"), say(vm)
        assert status(vm)["guard"] == "chip", status(vm)
        assert vm.os("recovery-key")["RecoveryKey"]["key"] == (folder / "recovery").read_text()
        vm.qmp("device_del", id="dev-stick")
        time.sleep(1)
        assert "sda" not in vm.run("ls /sys/block")
        vm.run("echo 3 > /proc/sys/vm/drop_caches; cat /usr/bin/* /usr/lib/modules/*/modules.* > /dev/null", 60)
        container(vm)
        print(say(vm))
        vm.run("echo kept > /var/home/intentic/note; sync")
        vm.os("off")
        vm.ended()


def up_ms(vm, name):
    return next(s["upMs"] for s in vm.os("services")["Services"]["services"] if s["name"] == name)


def container(vm):
    vm.run("mkdir -p /tmp/c/bin && cp /usr/bin/busybox /tmp/c/bin/ && ln -sf busybox /tmp/c/bin/sh && tar -C /tmp/c -c . | docker import - tiny", 60)
    began = time.time()
    said = vm.run("docker run --rm tiny /bin/busybox sh -c 'echo from inside; /bin/busybox nslookup -type=a localhost > /dev/null 2>&1; /bin/busybox ip route'", 60)
    note("a container's whole life", time.time() - began)
    assert "from inside" in said and "default via" in said, said


def test_drives():
    """A USB stick is listed by its name, opened to read, and let go of."""
    folder = work / "stick"
    usb = blank(folder / "usb.img", 1)
    with VM(folder, [("main", folder / "disk.img", "nvme"), ("other", usb, "usb")]) as vm:
        started(vm)
        vm.until("test -b /dev/sda", 10)
        assert vm.os("drives")["Drives"]["drives"] == []
        vm.run("/usr/bin/busybox mkfs.vfat -n HOLIDAY /dev/sda; mkdir -p /tmp/u; mount -t vfat /dev/sda /tmp/u; mkdir /tmp/u/Photos; echo sea > /tmp/u/Photos/one.txt; umount /tmp/u")
        [d] = vm.os("drives")["Drives"]["drives"]
        assert d["label"] == "HOLIDAY" and d["filesystem"] == "vfat" and d["kind"] == "usb" and d["mountedAt"] == "", d
        at = vm.os("drives", "open", "/dev/sda")["Opened"]["folder"]
        assert at == "/run/media/intentic/HOLIDAY" and vm.run(f"cat {at}/Photos/one.txt") == "sea"
        assert vm.run(f"echo x > {at}/new && echo written || true", check=False) != "written"
        assert "Refused" in vm.os("drives", "open", "/dev/nvme0n1p4", check=False)
        s = json.loads(vm.run(owner("ic os drives files /dev/sda --json 2> /dev/null")))
        assert [e["name"] for e in s["entries"]] == ["Photos"], s
        vm.run(owner("ic os drives eject /dev/sda"))
        vm.until("! test -e /sys/block/sda", 5)
        assert vm.os("drives")["Drives"]["drives"] == [] and not vm.run(f"ls -d {at} 2> /dev/null || true")
        vm.os("off")
        vm.ended()
    usb.unlink()


SANDBOX = os.environ.get("SANDBOX_IMAGE", "ghcr.io/intentic/sandbox:stable")
# No account: these name a platform that is not there, and the sandbox runs without one.
SANDBOX_SETUP = (f"CONNECT_TOKEN=test-token SANDBOX_GRANT=none INGRESS_URL=https://ingress.e2e.test SANDBOX_HOSTNAME=box.e2e.test "
                 f"SANDBOX_IMAGE={SANDBOX} PLATFORM_URL=https://platform.e2e.test WEB_ORIGIN=http://localhost:47145")
HEALTHY = "docker exec intentic-sandbox-box curl -fsS --max-time 5 localhost:8787/health"


def test_sandbox():
    """A real sandbox, from the image everybody gets: made by `ic`, back by itself after a restart."""
    folder = work / "sandbox"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    disk = blank(folder / "disk.img", 48)
    with VM(folder, [("~stick", images / "one" / "disk.img", "usb"), ("main", disk, "nvme")], memory=5120) as vm:
        vm.ready()
        vm.until("grep -q '\"online\":true' /run/os/network.json", 15)
        install(vm, "/dev/nvme0n1")
        vm.until("os services | grep -q '\"name\":\"engine\",\"state\":\"up\"' && ! test -e /run/os/installing", 60)
        began = time.time()
        vm.run(f"docker pull -q {SANDBOX}", 900)
        note("the sandbox image fetched and unpacked", time.time() - began)
        # Not trusted, it has a machine and a kernel of its own. Trusted, it runs on this one's.
        vm.run("mkdir -p /var/lib/intentic-os/etc; echo '{\"isolation\": \"vm\"}' > /var/lib/intentic-os/etc/os.json; chown -R intentic /var/lib/intentic-os/etc")
        ours = vm.run("uname -r")
        for kind, runtime in (("microvm", "kata"), ("trusted", "runc")):
            began = time.time()
            if kind == "trusted":
                print("    " + vm.run(owner("ic os trust box") + " 2>&1"))
                vm.run(owner("ic sandbox remove box --yes") + " || docker rm -f intentic-sandbox-box", 120, check=False)
            vm.run(f"rm -f /tmp/well; (while ! {HEALTHY} > /dev/null 2>&1; do sleep 0.2; done; echo $(($(date +%s) - $(date -d \"$(docker inspect -f '{{{{.State.StartedAt}}}}' intentic-sandbox-box | tr T ' ' | cut -c1-19)\" +%s))) > /tmp/well) > /dev/null 2>&1 &")
            said = vm.run(owner(f"{SANDBOX_SETUP} ic sandbox connect -y") + " 2>&1", 600, check=False)
            print("    " + "\n    ".join(line for line in said.split("\n") if re.search("ok |FAIL|microVM|trusted|started|rror", line)))
            vm.until(HEALTHY, 240, 0.5)
            note(f"a sandbox made and healthy, {kind}", time.time() - began)
            vm.until("test -s /tmp/well")
            note(f"of it, from its start to its first answer, {kind}", int(vm.run("cat /tmp/well")))
            assert vm.run("docker inspect -f '{{.HostConfig.Runtime}}' intentic-sandbox-box") == runtime
            theirs = vm.run("docker exec intentic-sandbox-box uname -r")
            assert (theirs == ours) == (kind == "trusted"), theirs
        vm.run("docker exec intentic-sandbox-box sh -c 'echo kept > /work/note'")
        vm.os("restart")
        note("restart to a shell", vm.restarted())
        vm.until("test -d /var/lib/os", 20)
        vm.until(HEALTHY, 240, 0.2)
        note("sandbox healthy, on the machine's clock", float(vm.run("cut -d' ' -f1 /proc/uptime")))
        assert vm.run("docker exec intentic-sandbox-box cat /work/note") == "kept"
        print(say(vm))
        vm.os("off")
        vm.ended(60)


def test_settings():
    """The owner's tool reads and sets the clock and the network through the system."""
    folder = work / "stick"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        started(vm)
        vm.until("grep -q '\"online\":true' /run/os/network.json", 15)
        def ic(words):
            return json.loads(vm.run(owner(f"ic os {words} --json 2> /dev/null")))
        assert ic("network status")["kind"] == "ethernet"
        assert ic("network wifi list")["adapter"] is False
        assert "Europe/Warsaw" in json.dumps(ic("clock zones"))
        vm.run(owner("ic os clock set-timezone Asia/Tokyo"))
        assert ic("clock status")["timezone"] == "Asia/Tokyo" and vm.run("date +%Z") == "JST"
        # The key is the machine's to show and not the owner's programs' to read.
        assert vm.run(owner("os recovery-key")) == '"Done"'
        assert (folder / "recovery").read_text() in vm.run("cat /dev/vcs1")
        # The power button stops the machine in order.
        vm.qmp("system_powerdown")
        vm.ended()
    with VM(folder, [("main", folder / "disk.img", "nvme")], args=USB_ONLY) as vm:
        started(vm)
        assert vm.run("date +%Z") == "JST"
        # So does a keyboard's, also one that was away and came back under its old name; and one that is away keeps nobody busy.
        there = "ls /sys/class/input | grep event"
        spent = "cat /proc/[0-9]*/stat 2> /dev/null | awk '$2 == \"(init)\" { s += $14 + $15 } END { print s }'"
        for turn in range(2):
            person.plug(vm, "usb-kbd", f"keyboard{turn}")
            vm.until("grep -q 'QEMU USB Keyboard' /proc/bus/input/devices", 10)
            time.sleep(1)
            if turn == 0:
                events = vm.run(there)
                person.unplug(vm, "keyboard0")
                vm.until("! grep -q 'QEMU USB Keyboard' /proc/bus/input/devices", 10)
                before = int(vm.run(spent))
                time.sleep(3)
                assert int(vm.run(spent)) - before < 100
        assert vm.run(there) == events
        person.press(vm, "power")
        vm.ended()


def radios():
    """The kernel's pretend radios, and what makes the second an access point: the first is the machine's."""
    air = (f"rm -rf /var/tmp/t; modprobe -q -- mac80211_hwsim; mkdir -p /var/tmp/t; cd /var/tmp/t; wget -q {served()}/tools/wpa_cli; chmod +x wpa_cli")
    point = ("cli() { /var/tmp/t/wpa_cli -s /tmp -p /run/os/wpa -i wlan1 \"$@\"; }; n=$(cli add_network); cli set_network $n ssid '\"Kawiarnia Ł\"'; "
             "cli set_network $n mode 2; cli set_network $n frequency 2412; cli set_network $n key_mgmt WPA-PSK; cli set_network $n psk '\"correct horse\"'; cli select_network $n; "
             "nft insert rule inet os input iifname wlan1 accept; ip addr add 192.168.77.1/24 dev wlan1; printf 'start 192.168.77.20\\nend 192.168.77.30\\ninterface wlan1\\noption subnet 255.255.255.0\\noption router 192.168.77.1\\n' > /var/tmp/t/d.conf; touch /var/tmp/t/l; "
             "printf 'lease_file /var/tmp/t/l\\n' >> /var/tmp/t/d.conf; udhcpd /var/tmp/t/d.conf")
    return air, point


def test_wifi():
    """A radio finds a network, joins it with its password and nothing else, and joins it again after a restart."""
    folder = work / "stick"
    air, point = radios()
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        started(vm)
        vm.until("grep -q '\"online\":true' /run/os/network.json", 15)
        vm.run(air, check=False)
        vm.until("test -S /run/os/wpa/wlan0 && test -S /run/os/wpa/wlan1", 20)
        assert vm.run(point).split() == ["OK"] * 6
        vm.os("wifi", "forget", "Kawiarnia Ł")
        began = time.time()
        seen = {n["ssid"]: n for n in vm.os("wifi")["Wifi"]["networks"]}
        note("looking for networks", time.time() - began)
        assert seen["Kawiarnia Ł"]["asks"] == "password" and seen["Kawiarnia Ł"]["signal"] > 50, seen
        assert vm.run("echo | os wifi join 'Kawiarnia Ł'", check=False) == '"NeedsPassword"'
        assert vm.run("echo wrong password | os wifi join 'Kawiarnia Ł'", 60, check=False) == '"NeedsPassword"'
        began = time.time()
        assert vm.run("echo correct horse | os wifi join 'Kawiarnia Ł'", 60, check=False) == '"Done"'
        note("joining one", time.time() - began)
        vm.until("grep -q 192.168.77.2 /run/os/network.json", 20)
        note("and its address", time.time() - began)
        [link] = [l for l in vm.os("network")["Network"]["links"] if l["name"] == "wlan0"]
        assert link["network"] == "Kawiarnia Ł" and link["kind"] == "wifi", link
        s = json.loads(vm.run(owner("ic os network wifi list --json 2> /dev/null")))
        assert [n["active"] for n in s["networks"] if n["ssid"] == "Kawiarnia Ł"] == [True], s
        # It comes before what was joined earlier, also after a restart.
        vm.run("sed -i 's/^network={/network={\\n\\tssid=\"earlier\"\\n\\tkey_mgmt=NONE\\n\\tpriority=4\\n}\\n&/' /run/os/wifi.conf; /var/tmp/t/wpa_cli -s /tmp -p /run/os/wpa -i wlan0 reconfigure")
        assert vm.run("echo | os wifi join 'Kawiarnia Ł'", 60, check=False) == '"Done"'
        assert "priority=5" in vm.run("cat /var/lib/os/wifi.conf")
        # The others stay in use, for when this one is out of reach.
        assert "disabled=1" not in vm.run("cat /var/lib/os/wifi.conf")
        # Picked again while in use it is joined anew, which is what somebody whose Wi-Fi is stuck tries first.
        began = time.time()
        assert vm.run("echo | os wifi join 'Kawiarnia Ł'", 60, check=False) == '"Done"'
        note("joining the one in use again", time.time() - began)
        assert "correct horse" in vm.run("cat /var/lib/os/wifi.conf") and vm.run("stat -c %a /var/lib/os/wifi.conf") == "600"
        vm.os("restart")
        vm.restarted()
        vm.until("test -d /var/lib/os && grep -q '\"online\":true' /run/os/network.json", 15)
        vm.run(air)
        vm.until("test -S /run/os/wpa/wlan0 && test -S /run/os/wpa/wlan1", 20)
        vm.run(point)
        note("joined again by itself", vm.until("grep -q 192.168.77.2 /run/os/network.json", 60))
        vm.os("wifi", "forget", "Kawiarnia Ł")
        vm.os("wifi", "forget", "earlier")
        assert "network=" not in vm.run("cat /var/lib/os/wifi.conf")
        vm.os("off")
        vm.ended()


def test_stuck_wifi():
    """A Wi-Fi that is joined but does not work is joined again by itself, and one that works is left alone."""
    folder = work / "stick"
    air, point = radios()
    # The way out is a pretend router beside the access point, which gets stuck when told to.
    point = point.replace("option router 192.168.77.1", "option router 192.168.77.2")
    online = "grep -q '192.168.77.2[0-9]/24' /run/os/network.json"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        started(vm)
        vm.until("grep -q '\"online\":true' /run/os/network.json", 15)
        vm.run(air, check=False)
        vm.until("test -S /run/os/wpa/wlan0 && test -S /run/os/wpa/wlan1", 20)
        vm.run(point)
        vm.run(f"cd /var/tmp/t; wget -q {served()}/tools/router; chmod +x router; (setsid ./router wlan1 2 /var/tmp/t > /dev/null 2>&1 < /dev/null &)")
        assert vm.run("echo correct horse | os wifi join 'Kawiarnia Ł'", 60, check=False) == '"Done"'
        vm.until(online, 20)
        joined = lambda: int(vm.run("dmesg | grep -c 'wlan0: associated'"))
        for fault, said in ("bunched", "lets packets through only once a second"), ("silent", "stopped answering"):
            # Long enough for a look at it while it works, which finds nothing to do.
            before = joined()
            time.sleep(70)
            assert joined() == before, say(vm)
            vm.run(f"touch /var/tmp/t/{fault}")
            note(f"{fault}, noticed after", vm.until(f"dmesg | grep -q '192.168.77.2 {said}, joining again'", 90))
            note("and online again", vm.until(f"test ! -e /var/tmp/t/{fault} && {online}", 30))
            assert joined() == before + 1, say(vm)
        vm.os("wifi", "forget", "Kawiarnia Ł")
        vm.os("off")
        vm.ended()


def test_microvm():
    """An untrusted container runs on a kernel of its own, with its own network and the folders it was given."""
    folder = work / "stick"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        started(vm)
        vm.until("os services | grep -q '\"name\":\"engine\",\"state\":\"up\"'", 40)
        vm.until("grep -q '\"online\":true' /run/os/network.json", 15)
        container(vm)
        ours = vm.run("uname -r")
        vm.run("mkdir -p /var/lib/shared && echo given > /var/lib/shared/in")
        inside_it = "uname -r; cat /shared/in; echo back > /shared/out; ip route; ping -c 1 -W 2 1.1.1.1 > /dev/null 2>&1; wget -q -O - http://10.0.2.2:18780/one/release.json | head -c 20"
        served()
        for again in ("first", "second"):
            began = time.time()
            said = vm.run(f"docker run --rm --runtime kata -v /var/lib/shared:/shared -e PATH=/bin tiny /bin/busybox sh -c 'for a in uname cat ip wget head ping; do /bin/busybox ln -sf busybox /bin/$a; done; {inside_it}'", 240, check=False)
            note(f"a container's whole life in a microVM, {again}", time.time() - began)
            assert said.count("\n") >= 3, said + say(vm) + vm.run("tail -40 /run/log/engine* /var/log/engine* 2> /dev/null; dmesg | tail -30", check=False)
        print("    " + said.replace("\n", "\n    "))
        assert ours not in said and "given" in said and "default via" in said and "{" in said, said
        assert vm.run("cat /var/lib/shared/out") == "back"
        # Privileged, it is root in its own machine and still has no disk of this one's.
        said = vm.run("docker run --rm --privileged --runtime kata tiny /bin/busybox sh -c '/bin/busybox ls /dev; /bin/busybox mkdir -p /mnt; /bin/busybox mount -t tmpfs none /mnt && echo mounted; /bin/busybox cat /proc/partitions' 2>&1", 240, check=False)
        assert "mounted" in said and not re.search(r"nvme|dm-|loop0|tpm|mapper", said), said
        # Its kernel breaks down, and it is started again. It breaks down by running out of memory, so it is given little: a
        # container's limit is its machine's size, and without one that is most of this machine. On GitHub's machines, themselves
        # virtual, filling that much was not done after four minutes.
        vm.run("docker run -d --restart unless-stopped --name broken --memory 256m --privileged --runtime kata tiny /bin/busybox sleep 1000", 240)
        vm.run("docker exec broken /bin/busybox sh -c 'echo 2 > /proc/sys/vm/panic_on_oom'; (timeout 240 docker exec broken /bin/busybox tail /dev/zero > /dev/null 2>&1 &)", 240)
        try:
            note("a virtual machine that broke down, started again", vm.until("docker inspect -f '{{.RestartCount}} {{.State.Running}}' broken | grep -q '1 true'", 240, 0.2))
        except RuntimeError as e:
            raise RuntimeError(f"{e}\n" + vm.run("docker inspect -f '{{.RestartCount}} {{json .State}}' broken; ps -o pid,stat,args | grep -E '[k]ata|[m]icrovm|[t]ail /dev/zero'; free -m; tail -n 20 /var/log/os/containerd.log /var/log/os/engine.log; dmesg | tail -n 20", check=False)) from e
        vm.run("docker rm -f broken", 240)
        vm.os("off")
        vm.ended()


def screen(vm):
    """What the first terminal shows."""
    return re.sub(r" +\n", "\n", vm.run("fold -w $(( $(od -An -tu1 -j1 -N1 /dev/vcsa1) )) /dev/vcs1") + "\n")


def shows(vm, pattern, timeout=30):
    until = time.time() + timeout
    while not re.search(pattern, screen(vm)):
        if time.time() > until:
            raise TimeoutError(f"no {pattern!r} on the screen:\n{screen(vm)}")
        time.sleep(0.1)


def test_welcome():
    """At the console, with a keyboard: picks the disk, spells out that it is erased, is given the key, and goes on to pairing."""
    folder = work / "welcome"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    disk = blank(folder / "disk.img", 24)
    with VM(folder, [("~stick", images / "one" / "disk.img", "usb"), ("main", disk, "nvme")]) as vm:
        vm.ready()
        shows(vm, "Number:")
        vm.type("7\n")
        shows(vm, "Number:.*Number:|Number: *7")
        vm.type("1\n")
        shows(vm, "Type ERASE")
        vm.type("yes\n")
        shows(vm, "Nothing was changed")
        vm.type("1\n")
        vm.type("ERASE\n")
        shows(vm, "Take the stick out", 90)
        seen = screen(vm)
        print("    " + seen.strip().replace("\n", "\n    "))
        assert vm.os("recovery-key")["RecoveryKey"]["key"] in seen, seen
        shows(vm, "(?s)Take the stick out.*(code|pair|connect)", 60)
        vm.os("off")
        vm.ended()
    # Asked nothing any more: the machine is somebody's.
    with VM(folder, [("main", disk, "nvme")]) as vm:
        started(vm)
        assert "Which disk" not in screen(vm)
        vm.os("off")
        vm.ended()


def test_programs():
    """The machine's agent, as it is released, runs here; and what the owner puts among the programs that start does."""
    folder = work / "stick"
    agent = "https://github.com/intentic/intentic/releases/latest/download/intentic-machine-linux-amd64.gz"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        started(vm)
        vm.until("grep -q '\"online\":true' /run/os/network.json", 15)
        said = vm.run(owner(f"mkdir -p ~/bin && curl -fsSL {agent} | gunzip > ~/bin/agent && chmod 755 ~/bin/agent && ~/bin/agent --version") + " 2>&1", 180)
        note("the machine's agent", said.split("\n")[-1])
        entry = "/var/home/intentic/.config/autostart/note.desktop"
        vm.run(owner(f"printf \"[Desktop Entry]\\nType=Application\\nExec=/usr/bin/sleep 4711\\n\" > {entry}"))
        vm.until("ps -o user,args | grep -q '^intentic .*[s]leep 4711'", 10)
        first = vm.run("pgrep -f '[s]leep 4711'")
        vm.run("pkill -9 -f '[s]leep 4711'")
        vm.until(f"p=$(pgrep -f '[s]leep 4711') && [ $p != {first} ]", 20)
        # One that ended badly waits a while, and not when its file is written again: that is how an updated agent is started.
        text, last = vm.run(f"cat {entry} | base64 -w0"), vm.run("pgrep -f '[s]leep 4711'")
        vm.run("pkill -9 -f '[s]leep 4711'; sleep 1; ! pgrep -f '[s]leep 4711'")
        vm.run(owner(f"echo {text} | base64 -d > {entry}"))
        vm.until(f"p=$(pgrep -f '[s]leep 4711') && [ $p != {last} ]", 2)
        vm.run(f"rm {entry}")
        vm.until("! pgrep -f '[s]leep 4711'", 10)
        vm.os("off")
        vm.ended()


def stick_with(folder, *files, image="one"):
    """A stick with key files on it, the way anybody puts them there."""
    stick = folder / "stick.img"
    shutil.copyfile(images / image / "disk.img", stick)
    subprocess.run([str(pathlib.Path(__file__).parent.parent / "image" / "stick.sh"), str(stick), *map(str, files)], check=True)
    return stick


def done_what_it_said(vm, limit):
    """Until the machine did all the stick said, and nothing of it is left."""
    try:
        vm.until("os services | grep -q '\"name\":\"enroll\",\"state\":\"done\"'", limit, 1)
    except RuntimeError:
        raise RuntimeError(vm.run("cat /var/log/os/enroll.log /run/os/enroll.log 2> /dev/null; ls -la /var/lib/os /var/lib/os/stick; os services", check=False)) from None
    assert not vm.run("ls -d /var/lib/os/stick* 2> /dev/null || true") and not re.search("isk_|iok_|correct horse", vm.run("cat /var/log/os/*.log; dmesg"))


def test_enroll():
    """A stick that says which sandbox the machine belongs to, and which Wi-Fi: installed from it, it connects by itself, for good."""
    folder = work / "enroll"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    door = Door()
    stick = stick_with(folder, door.file(folder / "key.json", wifi={"ssid": "Kawiarnia Ł", "password": "correct horse"}))
    disk = blank(folder / "disk.img", 24)
    air, point = radios()
    with VM(folder, [("~stick", stick, "usb"), ("main", disk, "nvme")]) as vm:
        vm.ready()
        vm.until("grep -q '\"online\":true' /run/os/network.json", 15)
        # Without a word about it on the stick, an install is asked for.
        shows(vm, "Number:")
        began = time.time()
        install(vm, "/dev/nvme0n1")
        vm.until("test -d /var/lib/os/stick", 90)
        vm.run(air, check=False)
        vm.until("test -S /run/os/wpa/wlan0 && test -S /run/os/wpa/wlan1", 20)
        assert vm.run(point).split() == ["OK"] * 6
        done_what_it_said(vm, 240)
        note("install to a connected machine", time.time() - began)
        assert "Kawiarnia Ł".encode().hex() in vm.run("cat /var/lib/os/wifi.conf").lower(), vm.run("cat /var/lib/os/wifi.conf")
        [refused, taken] = door.asked
        assert refused[:2] == taken[:2] == ("/system/hosts/enroll", KEY) and taken[2]["machineId"], door.asked
        # Who it is comes from the computer, so the next install is the same one.
        assert taken[2]["machineId"] == vm.run("cat /var/home/intentic/.intentic/machine/machine-id") and len(taken[2]["machineId"]) == 64, taken
        assert vm.os("computer")["Computer"]["id"] == taken[2]["machineId"]
        # The agent belongs to the owner's programs from here on, not to the service that brought it.
        vm.until("ps -o user,args | grep -q '^intentic .*[i]ntentic-machine run'", 40)
        vm.os("restart")
        vm.restarted()
        started(vm)
        assert door.rings(60) and len(door.asked) == 2, "it did not come back by itself"
        vm.os("off")
        vm.ended()
    stick.unlink()


def test_organisation():
    """A stick of an organisation's, with nobody there: the machine erases its disk, and runs the sandbox it is given."""
    folder = work / "organisation"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    door = Door()
    stick = stick_with(folder, door.organisation_file(folder / "key.json", unattended=True))
    disk = blank(folder / "disk.img", 48)
    disks = [("~stick", stick, "usb"), ("main", disk, "nvme")]
    with VM(folder, disks, memory=5120) as vm:
        vm.ready()
        shows(vm, r"\(/dev/nvme0n1\)\.\s+Everything on it will be erased in 15 seconds")
        assert not vm.run("ls -d /var/lib/os 2> /dev/null || true"), "it did not wait"
        began = time.time()
        shows(vm, "Take the stick out", 120)
        note("nobody there: from the warning to a stick that can come out", time.time() - began)
        shows(vm, "Joining its organisation", 60)
        # The image it fetches is gigabytes. Nothing answers under the name this sandbox has, so its setup does not end well.
        # It is looked at again, and let be.
        waits = "grep -c 'does not reach it yet' /var/log/os/enroll.log || true"
        vm.until(f"[ $({waits}) -ge 1 ]", 1200, 2)
        note("and to a sandbox of its organisation", time.time() - began)
        vm.run(HEALTHY)
        made = vm.run("docker inspect -f '{{.Id}}' intentic-sandbox-box")
        vm.until(f"[ $({waits}) -ge 2 ]", 120, 1)
        assert vm.run("docker inspect -f '{{.Id}}' intentic-sandbox-box") == made, "a sandbox that ran was put anew"
        # Taken away, it is made again, and with nothing left to wait for the machine is done.
        door.hostname = ""
        vm.run("docker rm -f intentic-sandbox-box", 120)
        done_what_it_said(vm, 600)
        asked = [(path, key, said) for path, key, said in door.asked if path == "/org-computer"]
        assert [key for _, key, _ in asked] == [ORGANISATION_KEY] * 3 and asked[0] == asked[1] == asked[2], door.asked
        assert re.fullmatch("[0-9a-f]{64}", asked[0][2]["computer"]) and asked[0][2]["name"].endswith(asked[0][2]["computer"][:4]), asked
        assert [said["code"] for path, _, said in door.asked if path == "/setup/claim"] == [CODE] * 2, door.asked
        shows(vm, "Joined")
        shows(vm, "already has a sandbox", 60)
        assert json.loads(vm.run("cat /var/lib/intentic-os/etc/os.json"))["ownSandbox"] is False, "somebody could claim one of their own"
        assert "Number:" not in screen(vm), screen(vm)
        sandbox = vm.run("docker ps --format '{{.Names}}' | grep '^intentic-sandbox-'")
        vm.os("off")
        vm.ended(60)
    # The stick was left in, and the firmware prefers it: nothing is erased again, and the sandbox comes back.
    with VM(folder, disks, memory=5120) as vm:
        started(vm)
        vm.until(HEALTHY.replace("intentic-sandbox-box", sandbox), 240, 0.5)
        shows(vm, "already has a sandbox", 60)
        assert "will be erased" not in screen(vm), screen(vm)
        assert len([1 for path, _, _ in door.asked if path == "/org-computer"]) == 3, door.asked
        vm.os("off")
        vm.ended(60)
    stick.unlink()
    disk.unlink()


def test_choices():
    """A desktop's stick with choices and no key: installed with nobody there, and nobody who signs in is given a sandbox."""
    folder = work / "choices"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    choices = folder / "intentic-install.json"
    choices.write_text(json.dumps({"unattended": True, "ownSandbox": False}))
    stick = stick_with(folder, choices, image="desktop")
    disk = blank(folder / "disk.img", 24)
    with VM(folder, [("~stick", stick, "usb"), ("main", disk, "nvme")]) as vm:
        vm.ready()
        shows(vm, "Take the stick out", 300)
        vm.until("test -e /var/lib/intentic-os/own-sandbox.json", 30)
        assert json.loads(vm.run(owner("ic os own-sandbox status --json"))) == {"wanted": False, "computer": None, "of": None}
        assert not vm.run("ls -d /var/lib/os/stick* 2> /dev/null || true"), "the choices are kept"
        vm.os("off")
        vm.ended()
    stick.unlink()


def test_cut():
    """The power goes while the system is still being copied: the disk starts nothing, and installing again works."""
    folder = work / "cut"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    stick, disk = ("~stick", images / "one" / "disk.img", "usb"), blank(folder / "disk.img", 24)
    with VM(folder, [stick, ("main", disk, "nvme")]) as vm:
        vm.ready()
        install(vm, "/dev/nvme0n1")
        assert vm.run("cat /run/os/installing 2> /dev/null; test -e /run/os/installing && echo copying").endswith("copying")
    with VM(folder, [("main", disk, "nvme")]) as vm:
        vm.console.wait(rb"No bootable option", 60)
    with VM(folder, [stick, ("main", disk, "nvme")]) as vm:
        vm.ready()
        install(vm, "/dev/nvme0n1")
        vm.until("! test -e /run/os/installing", 60)
        assert not vm.run("cat /run/os/install-failed 2> /dev/null || true"), say(vm)
        vm.os("off")
        vm.ended()
    with VM(folder, [("main", disk, "nvme")]) as vm:
        vm.ready()
        vm.until("test -d /var/lib/os")


def test_signed():
    """With Secure Boot on, a firmware that trusts one key starts what was signed with it, from the stick and then the disk, and nothing that was changed."""
    folder = work / "signed"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    stick, disk, locked = images / "one" / "disk.img", blank(folder / "disk.img", 24), images / "tools" / "locked.fd"
    with VM(folder, [("~stick", stick, "usb"), ("main", disk, "nvme")], vars_from=locked) as vm:
        vm.ready()
        on = "od -An -tu1 /sys/firmware/efi/efivars/SecureBoot-8be4df61-93ca-11d2-aa0d-00e098032b8c"
        assert vm.run(on).split()[-1] == "1", "the firmware does not check what it starts"
        install(vm, "/dev/nvme0n1")
        vm.until("! test -e /run/os/installing", 60)
        assert not vm.run("cat /run/os/install-failed 2> /dev/null || true"), say(vm)
        vm.os("off")
        vm.ended()
    with VM(folder, [("main", disk, "nvme")]) as vm:
        note("disk to a shell, with Secure Boot", vm.ready())
        vm.until("test -d /var/lib/os")
        vm.os("off")
        vm.ended()
    # One byte of the kernel on the stick.
    piece = (images / "one" / "kernel.efi").read_bytes()[8 << 20:][:4096]
    whole = bytearray(stick.read_bytes()[: 64 << 20])
    at = whole.index(piece)
    changed = folder / "changed.img"
    shutil.copy(stick, changed)
    with open(changed, "r+b") as f:
        f.seek(at)
        f.write(bytes([piece[0] ^ 1]))
    (folder / "vars.fd").unlink()
    with VM(folder, [("~stick", changed, "usb")], vars_from=locked) as vm:
        said, _ = vm.console.wait(rb"BdsDxe: failed to load[^\r\n]*(Access Denied|Security Violation)[^\r\n]*", 40)
        print("    " + said[0].decode(errors="replace"))
        assert b"<<here>>" not in vm.harness.data
    changed.unlink()


def test_attest():
    """The chip signs what the machine started with, for whoever asked; ../attest/machine.test.mts reads what this leaves."""
    folder = work / "stick"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        started(vm)
        nonce = os.urandom(32).hex()
        vm.until("grep -q . /run/os/data", 20)
        time.sleep(1)
        began = time.time()
        proof = vm.os("attest", nonce)
        note("a proof", time.time() - began)
        assert proof["Attested"]["key"] == vm.os("attest", "00" * 16)["Attested"]["key"]
        assert "Refused" in vm.os("attest", "00", check=False)
        (work / "proof").mkdir(exist_ok=True)
        (work / "proof" / "proof.json").write_text(json.dumps(proof))
        (work / "proof" / "nonce").write_text(nonce)
        shutil.copy(images / "one" / "kernel.efi", work / "proof" / "kernel.efi")
        vm.os("off")
        vm.ended()


def picture(vm, name):
    """The screen as a picture, among this machine's files."""
    vm.qmp("screendump", filename=inside(vm.folder / f"{name}.png"), format="png")


def drawn(vm, timeout=90):
    """Until the app's own background is on the screen, by its many colours. No picture is taken before the app has a window,
    and then one a second, as plain bytes: while QEMU makes one, the machine's chip and its screen wait. With ten a second
    from the start on, a session that takes 4 s took 16."""
    until = time.time() + timeout
    vm.until(f"{SWAY} -t get_tree 2> /dev/null | grep -q '\"name\": \"Intentic Browser\"'", timeout, 0.1)
    while True:
        vm.qmp("screendump", filename=inside(vm.folder / "drawn.ppm"), format="ppm")
        seen = (vm.folder / "drawn.ppm").read_bytes()
        if len({seen[i : i + 3] for i in range(15, len(seen) - 3, 291)}) > 600:
            return
        if time.time() > until:
            raise TimeoutError("the app is not on the screen")
        time.sleep(1)


SETTINGS = [
    ("status --json", r'"edition":"desktop"'),
    ("network status --json", r'"connected":true'),
    ("network wifi list --json", r'"networks":\[\]'),
    ("sound set --volume 40 --json", r'"volume":40'),
    ("sound status --json", r'"volume":40'),
    ("sound outputs --json", r'"outputs":\[\{'),
    ("sound inputs --json", r'"inputs":\['),
    ("power status --json", r'^\{'),
    ("display list --json", r'Virtual-1'),
    ("keyboard set pl", r''),
    ("keyboard status --json", r'"pl"'),
    ("keyboard set us", r''),
    ("pointer set mouse --speed 10 --json", r'"speed":10'),
    ("pointer set mouse --acceleration off --json", r'"acceleration":false'),
    ("pointer status --json", r'"speed":10'),
    ("pointer high-visibility on --json", r'"highVisibility":true'),
    ("pointer status --json", r'"highVisibility":true'),
    ("pointer high-visibility off --json", r'"highVisibility":false'),
    ("clock status --json", r'^\{'),
    ("drives list --json", r'"drives":\[\]'),
    ("lock status --json", r'^\{'),
    ("recovery show --json", r"on this machine's own screen"),
    ("health --wait 60", r'(?i)healthy|answers'),
    ("bar < /dev/null & sleep 4; kill $!; true", r'"version":1'),
    ("watch --json < /dev/null & sleep 4; kill $!; true", r'"network"'),
]


def test_desktop():
    """The desktop edition: installs at the screen, then sway, the app, sound and the browser run as who they should be."""
    folder = work / "desktop"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    disk = blank(folder / "disk.img", 24)
    with VM(folder, [("~stick", images / "desktop" / "disk.img", "usb"), ("main", disk, "nvme")]) as vm:
        note("desktop, stick to a shell", vm.ready())
        shows(vm, "Number:")
        vm.until("test -e /run/os/devices", 60)
        picture(vm, "install")
        # Whoever is asked for a disk takes a moment to answer, and the session's programs are read meanwhile.
        time.sleep(4)
        vm.type("1\n")
        shows(vm, "Type ERASE")
        began = time.time()
        vm.type("ERASE\n")
        shows(vm, "Write it down now", 60)
        note("desktop, install to a usable machine", time.time() - began)
        # Promised before the copy is done: the app asks as it starts, and fetches the sandbox's image from then on.
        vm.until("test -e /var/lib/intentic-os/own-sandbox.json", 5)
        assert vm.run("test -e /run/os/installing && echo copying"), "promised only once the copy was done"
        shows(vm, "Take the stick out", 300)
        note("desktop, install to a stick that can come out", time.time() - began)
        assert not vm.run("cat /run/os/install-failed 2> /dev/null || true"), say(vm)
        # The key stays on the screen until its owner says so.
        time.sleep(2)
        assert not vm.run("ls /run/user/1000/sway.sock 2> /dev/null || true") and "Press Enter" in screen(vm), screen(vm)
        began = time.time()
        vm.type("\n")
        drawn(vm)
        note("desktop, the key put away to the app drawn", time.time() - began)
        # What this session opened is noted for the next start.
        vm.until("test -e /var/lib/os/ahead", 60)
        print("    " + vm.run("wc -l < /var/lib/os/ahead; grep -c browser-engine /var/lib/os/ahead || true").replace("\n", " files, the browser engine's "))
        print(say(vm))
        vm.os("off")
        vm.ended()
    with VM(folder, [("main", disk, "nvme")]) as vm:
        note("desktop, disk to a shell", vm.ready())
        vm.until("test -d /var/lib/os", 20, 0.05)
        drawn(vm)
        note("desktop, the app drawn, on the machine's clock", int(vm.run("cut -d' ' -f1 /proc/uptime | tr -d .")) / 100)
        vm.until("test -e /var/lib/os/ahead", 5)
        vm.os("off")
        vm.ended()
    with VM(folder, [("main", disk, "nvme")]) as vm:
        note("desktop, disk to a shell", vm.ready())
        sway = "XDG_RUNTIME_DIR=/run/user/1000 SWAYSOCK=/run/user/1000/sway.sock /usr/lib/os/programs/bin/swaymsg"
        vm.until("test -S /run/user/1000/sway.sock", 60)
        note("desktop, session up, on the machine's clock", int(vm.run("cut -d' ' -f1 /proc/uptime | tr -d .")) / 100)
        try:
            vm.until(f"{sway} -t get_tree | grep -q intentic", 90)
            note("desktop, the app is there, on the machine's clock", int(vm.run("cut -d' ' -f1 /proc/uptime | tr -d .")) / 100)
            time.sleep(8)
            picture(vm, "app")
            who = vm.run("ps -o user,args | grep -v grep | grep -E 'sway|seatd|pipewire|wireplumber|portal|mako|intentic-desktop|dbus-daemon' | cut -c1-110")
            print("    " + who.replace("\n", "\n    "))
            for program in ("sway", "pipewire", "wireplumber", "mako", "intentic-desktop"):
                assert re.search(rf"^intentic +.*{program}", who, re.M), f"{program} does not run as the owner"
            # The screen is Intentic Browser on our own Chromium, found in the image with nothing to fetch.
            assert '"name": "Intentic Browser"' in vm.run(f"{sway} -t get_tree"), "the screen is not Intentic Browser"
            assert "intentic-browser-engine" in vm.run("cat /proc/[0-9]*/maps 2> /dev/null | grep -m 1 libcef.so || true"), "our Chromium does not draw it"
            print("    " + vm.run(owner("XDG_RUNTIME_DIR=/run/user/1000 /usr/lib/os/programs/bin/wpctl status"), check=False)[:1500].replace("\n", "\n    "))
            # What the settings of the app stand on: each `ic` command answers in JSON, and a change is there afterwards.
            session = "export PATH=/usr/bin:/usr/lib/os/programs/bin XDG_RUNTIME_DIR=/run/user/1000 SWAYSOCK=/run/user/1000/sway.sock"
            asked = lambda words: vm.run(owner(f"{session}; ic os {words}") + " 2>&1", 40, check=False).strip()
            wrong = []
            for words, has in SETTINGS:
                said = asked(words)
                if not re.search(has, said):
                    wrong.append(f"ic os {words}: {said[:400]}")
            assert not wrong, "\n".join(wrong)
            # A sandbox is still to come, for whoever signs in first.
            own = json.loads(asked("own-sandbox status --json"))
            assert own["wanted"] and own["of"] is None and re.fullmatch("[0-9a-f-]{36}", own["computer"]["request"]) and own["computer"]["name"], own
            # Locked with a PIN, a wrong one keeps it shut.
            vm.run(owner("echo 4711 | XDG_RUNTIME_DIR=/run/user/1000 ic os lock set-pin"))
            vm.run(f"{sway} exec /usr/lib/os/desktop/screen-lock")
            vm.until("pgrep -f '[s]waylock -f'", 20)
            time.sleep(3)
            vm.type("9999\n")
            time.sleep(4)
            vm.run("pgrep -f '[s]waylock -f'")
            vm.type("4711\n")
            vm.until("! pgrep -f '[s]waylock -f'", 20)
            # A website is a tab of that same browser: the image has no other, and no page process may see the machine's.
            page = person.Page()
            opens(vm, page)
            assert "Chrome/" in page.wait("owner", "ready", timeout=60), page.seen
            time.sleep(3)
            picture(vm, "browser")
            assert not vm.run("ls -d /nix/store/*chromium* /nix/store/*firefox* 2> /dev/null || true"), "another browser is in the image"
            apart = "for p in $(pgrep -f 'browser-engine/intentic-browser'); do echo $(readlink /proc/$p/ns/pid) $(awk '/^Seccomp:/ { print $2 }' /proc/$p/status); done | sort -u"
            assert re.search(r" 2$", vm.run(apart), re.M) and len({line.split()[0] for line in vm.run(apart).splitlines()}) > 1, vm.run(apart)
        except Exception:
            picture(vm, "failed")
            print(vm.run(f"tail -n 40 /var/log/os/session.log /var/log/os/seat.log; {sway} -t get_tree | grep -E 'name|app_id' | head -20; dmesg | tail -20", check=False))
            raise
        vm.os("off")
        vm.ended()


SWAY = "XDG_RUNTIME_DIR=/run/user/1000 SWAYSOCK=/run/user/1000/sway.sock /usr/lib/os/programs/bin/swaymsg"
USB_ONLY = ["-machine", "i8042=off"]


def session(command):
    """A command of the owner's, in their session."""
    return owner(f"export PATH=/usr/bin:/usr/lib/os/programs/bin XDG_RUNTIME_DIR=/run/user/1000 SWAYSOCK=/run/user/1000/sway.sock; {command}")


def opens(vm, page):
    """The probe's page as a tab of Intentic Browser, the way another program of the owner's opens a link."""
    # What the session gives its programs, from the oldest of them that has the app's name.
    given = 'tr "\\\\0" "\\\\n" < /proc/$(pgrep -o -f "[i]ntentic-desktop")/environ | grep -E "^(DBUS_SESSION_BUS_ADDRESS|WAYLAND_DISPLAY|INTENTIC_KIOSK|XDG_[A-Z_]*)="'
    vm.run(session(f'export $({given}); intentic-desktop --browser "http://10.0.2.2:{page.port}/?who=owner"'), 60)


def hears(path, what):
    """Until the headphones play the page's tone, and nothing much else."""
    until = time.time() + 15
    while person.played(path)[0] < 0.003 or person.played(path)[1] < 0.8:
        assert time.time() < until, f"{what} is not in the headphones: loudness and share of the tone {person.played(path)}"
        time.sleep(1)


def windows(vm):
    """The windows on the screen: the sandbox each belongs to, or None, and where it is."""
    found, look = [], [json.loads(vm.run(f"{SWAY} -t get_tree -r"))]
    while look:
        node = look.pop()
        look += node["nodes"] + node["floating_nodes"]
        if node.get("pid"):
            found.append((node.get("sandbox_app_id"), node["app_id"], node["rect"]))
    return found


def test_plugged():
    """On the desktop `desktop` installed: a USB keyboard, mouse and headphones plugged into it, and Intentic Browser with them."""
    folder = work / "desktop"
    page, sounds = person.Page(), [folder / "first.wav", folder / "second.wav"]
    for sound in sounds:
        sound.unlink(missing_ok=True)
    recorded = [word for sound in sounds for word in person.headphones(sound.stem, inside(sound))]
    # The sound card of the main board is there too, so the headphones have to be chosen over it.
    board = ["-audiodev", "none,id=board", "-device", "ich9-intel-hda", "-device", "hda-micro,audiodev=board"]
    with VM(folder, [("main", folder / "disk.img", "nvme")], args=[*USB_ONLY, *recorded, *board]) as vm:
        vm.ready()
        vm.until("test -S /run/user/1000/sway.sock", 60)
        vm.until(f"{SWAY} -t get_tree | grep -q intentic", 90)
        plugged = lambda: vm.run(f"{SWAY} -t get_inputs -r | grep -c 'QEMU USB' || true")
        assert plugged() == "0"
        for turn, sound in enumerate(sounds):
            person.plug(vm, "usb-kbd", f"keyboard{turn}")
            person.plug(vm, "usb-mouse", f"mouse{turn}")
            person.plug(vm, "usb-audio", f"phones{turn}", audiodev=sound.stem)
            vm.until(f"{SWAY} -t get_inputs -r | grep -q 'QEMU USB Mouse'", 10)
            vm.until(session("wpctl inspect @DEFAULT_AUDIO_SINK@ | grep -q usb"), 10)
            if turn == 0:
                # `desktop` gave the owner a PIN, so the machine starts locked.
                if vm.run("pgrep -f '[s]waylock -f' || true"):
                    vm.type("4711\n")
                    vm.until("! pgrep -f '[s]waylock -f'", 20)
                vm.run(session("wpctl set-volume @DEFAULT_AUDIO_SINK@ 0.4"))
                opens(vm, page)
                page.wait("owner", "ready", timeout=60)
                time.sleep(2)
                [at] = [rect for box, app, rect in windows(vm) if app == "intentic-browser"]
                vm.run(f"{SWAY} seat - cursor set {at['x'] + at['width'] // 2} {at['y'] + at['height'] // 2}")
                person.move(vm, 30, 30)
                page.wait("owner", "move")
                person.click(vm)
                page.wait("owner", "tone", lambda state: state == "running")
                for button, said in (("wheel-down", "wheel"), ("right", "right")):
                    person.click(vm, button)
                    page.wait("owner", said)
            vm.type("ab"[turn])
            page.wait("owner", "key", lambda key: key == "ab"[turn])
            hears(sound, "the browser")
            volume = lambda: vm.run(session("wpctl get-volume @DEFAULT_AUDIO_SINK@"))
            before = volume()
            person.press(vm, "volumeup")
            assert volume() != before, before
            person.press(vm, "audiomute")
            assert "MUTED" in volume()
            person.press(vm, "audiomute")
            for thing in ("keyboard", "mouse", "phones"):
                person.unplug(vm, f"{thing}{turn}")
            vm.until(f"! {SWAY} -t get_inputs -r | grep -q 'QEMU USB'", 10)
        vm.os("off")
        vm.ended()


def test_windows():
    """A trusted sandbox on the desktop, after a restart: its browser is a window on the owner's screen, and is heard."""
    folder = work / "windows"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    disk, page, sound = blank(folder / "disk.img", 48), person.Page(), folder / "phones.wav"
    with VM(folder, [("~stick", images / "desktop" / "disk.img", "usb"), ("main", disk, "nvme")], memory=6144) as vm:
        vm.ready()
        vm.until("grep -q '\"online\":true' /run/os/network.json", 15)
        install(vm, "/dev/nvme0n1")
        vm.until("os services | grep -q '\"name\":\"engine\",\"state\":\"up\"' && ! test -e /run/os/installing", 200)
        vm.run(f"docker pull -q {SANDBOX}", 900)
        vm.run(owner("ic os trust box") + " 2>&1")
        vm.run(owner(f"{SANDBOX_SETUP} ic sandbox connect -y") + " 2>&1", 600, check=False)
        vm.until(HEALTHY, 240, 0.5)
        vm.os("off")
        vm.ended(60)
    args = [*USB_ONLY, *person.headphones("phones", inside(sound)), "-device", "usb-kbd,bus=xhci.0", "-device", "usb-mouse,bus=xhci.0", "-device", "usb-audio,bus=xhci.0,audiodev=phones"]
    with VM(folder, [("main", disk, "nvme")], memory=6144, args=args) as vm:
        vm.ready()
        vm.until("test -S /run/user/1000/sway.sock", 60)
        vm.until(HEALTHY, 240, 0.5)
        vm.until("docker exec intentic-sandbox-box sh -c 'test -S /run/intentic/screen/wayland-0 && test -p /run/intentic/screen/sound'", 30)
        # The sandbox's own sound server comes a moment after its first answer, and a program started before it is silent.
        vm.until("docker exec intentic-sandbox-box test -S /run/intentic/audio/pulse.sock", 30)
        vm.run(f"docker exec -d intentic-sandbox-box on-screen chromium 'http://10.0.2.2:{page.port}/?who=box'")
        page.wait("box", "ready", timeout=60)
        time.sleep(2)
        [at] = [rect for box, app, rect in windows(vm) if box == "box"]
        vm.run(f"{SWAY} seat - cursor set {at['x'] + at['width'] // 2} {at['y'] + at['height'] // 2}")
        person.move(vm, 30, 30)
        page.wait("box", "move")
        person.click(vm)
        page.wait("box", "tone", lambda state: state == "running")
        vm.type("z")
        page.wait("box", "key", lambda key: key == "z")
        hears(sound, "the sandbox's browser")
        picture(vm, "windows")
        vm.os("off")
        vm.ended(60)


def cryptsetup(disk, words, *command):
    """Another Linux's own tool, on the data partition of a disk of ours."""
    part = disk.with_suffix(".data")
    # The header and the keys; the data behind them is not looked at.
    with open(disk, "rb") as f, open(part, "wb") as t:
        f.seek(1024)
        table = f.read(128 * 128)
        entry = next(table[i : i + 128] for i in range(0, len(table), 128) if table[i + 56 : i + 128].decode("utf-16").strip("\0") == "intentic-data")
        first = int.from_bytes(entry[32:40], "little")
        f.seek(first * 512)
        t.write(f.read(16 << 20))
        t.truncate(64 << 20)
    r = subprocess.run([*WRAP, CRYPTSETUP, *command, inside(part)], input=words, capture_output=True, text=True)
    part.unlink()
    return r


def test_keys():
    """The disk opens for this machine and for the paper key, and for nothing else."""
    folder = work / "stick"
    recovery = (folder / "recovery").read_text()
    dump = cryptsetup(folder / "disk.img", "", "luksDump")
    assert dump.returncode == 0 and "argon2id" not in dump.stdout and "intentic-tpm2" in dump.stdout, dump
    for words, opens in ((recovery, True), (recovery[:-1] + ("c" if recovery[-1] != "c" else "b"), False)):
        r = cryptsetup(folder / "disk.img", words, "open", "--test-passphrase", "--key-file", "-")
        assert (r.returncode == 0) == opens, r
    # A thief starts the real system from a stick, owns it there, and asks the chip for the disk inside.
    thief = work / "thief"
    shutil.rmtree(thief, ignore_errors=True)
    thief.mkdir()
    shutil.copytree(folder / "chip", thief / "chip", ignore=shutil.ignore_patterns("sock", ".lock"))
    with VM(thief, [("~stick", images / "one" / "disk.img", "usb"), ("~main", folder / "disk.img", "nvme")]) as vm:
        vm.ready()
        vm.until("test -e /run/os/data")
        assert "0000000000000000" not in vm.run("cat /sys/class/tpm/tpm0/pcr-sha256/11")
        assert vm.run("dd if=/dev/nvme0n1p4 bs=4096 count=1 2> /dev/null | head -c 4") == "LUKS"
        assert "Refused" in vm.run("echo x | os unlock", check=False)
    # The same disk with another machine's chip asks for the key, takes no wrong one, and learns the new chip.
    other = work / "other"
    shutil.rmtree(other, ignore_errors=True)
    other.mkdir()
    shutil.copy(folder / "vars.fd", other / "vars.fd")
    subprocess.run(["cp", "--sparse=always", folder / "disk.img", other / "disk.img"], check=True)
    with VM(other, [("main", other / "disk.img", "nvme")]) as vm:
        vm.ready()
        vm.until("test -e /run/os/locked", 20)
        s = status(vm)
        assert s["locked"] and not vm.run("ls /var/lib 2> /dev/null || true"), s
        assert "Refused" in vm.run("echo cccccccc | os unlock", check=False)
        assert vm.run(f"echo {recovery} | os unlock") == '"Done"'
        vm.until("dmesg | grep -q 'the chip opens the disk again'", 20)
        assert vm.run("cat /var/home/intentic/note") == "kept"
        vm.os("restart")
        vm.restarted()
        vm.until("test -d /var/lib/os", 20)
        assert not vm.run("ls /run/os/locked 2> /dev/null || true")
        vm.os("off")
        vm.ended()
    (other / "disk.img").unlink()


def test_open():
    """A machine without a chip keeps its data in the open, and says so."""
    folder = work / "open"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    disk = blank(folder / "disk.img", 24)
    with VM(folder, [("~stick", images / "one" / "disk.img", "usb"), ("main", disk, "nvme")], chip=False) as vm:
        vm.ready()
        assert install(vm, "/dev/nvme0n1") == ""
        vm.until("test -d /var/lib/os && ! test -e /run/os/installing", 60)
        assert status(vm)["guard"] == "nothing" and "Refused" in vm.os("recovery-key", check=False)
        vm.os("off")
        vm.ended()
    with VM(folder, [("main", disk, "nvme")], chip=False) as vm:
        note("disk to a shell, no chip", started(vm))
        note("data there, no chip, on the machine's clock", data_ms(vm))
        vm.os("off")
        vm.ended()
    disk.unlink()


def test_passphrase():
    """With a passphrase the machine asks at every start, chip or not."""
    folder = work / "passphrase"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    disk = blank(folder / "disk.img", 24)
    with VM(folder, [("~stick", images / "one" / "disk.img", "usb"), ("main", disk, "nvme")]) as vm:
        vm.ready()
        began = time.time()
        recovery = install(vm, "/dev/nvme0n1", "correct horse battery")
        note("install with a passphrase", time.time() - began)
        assert len(recovery) == 71
        vm.until("test -d /var/lib/os && ! test -e /run/os/installing", 60)
        vm.os("off")
        vm.ended()
    r = cryptsetup(disk, "correct horse battery", "open", "--test-passphrase", "--key-file", "-")
    assert r.returncode == 0, r
    with VM(folder, [("main", disk, "nvme")]) as vm:
        vm.ready()
        vm.until("test -e /run/os/locked", 20)
        assert "Refused" in vm.run("echo wrong | os unlock", check=False)
        began = time.time()
        assert vm.run("echo 'correct horse battery' | os unlock") == '"Done"'
        note("a passphrase tried", time.time() - began)
        vm.until("test -d /var/lib/os")
        assert status(vm)["guard"] == "passphrase"
        # Typed at the keyboard, as most people will.
        vm.os("restart")
        vm.restarted()
        vm.until("test -e /run/os/locked", 20)
        vm.type("correct horse battery\n")
        vm.until("test -d /var/lib/os", 20)
        vm.os("off")
        vm.ended()
    disk.unlink()


def data_ms(vm):
    return int(re.search(r"data after (\d+) ms", say(vm))[1]) / 1000


def started(vm, *timeout):
    """Ready, with the data there."""
    took = vm.ready(*timeout)
    vm.until("test -d /var/lib/os", 20)
    return took


def test_disk():
    """The installed disk starts by itself, with what was kept on it."""
    folder = work / "stick"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        note("disk to a shell", started(vm))
        note("data there, on the machine's clock", data_ms(vm))
        assert vm.run("cat /var/home/intentic/note") == "kept"
        s = vm.os("status")["Status"]
        assert s["installed"] and [x["running"] for x in s["slots"]] == [True, False] and s["slots"][0]["next"], s
        vm.until("os services | grep -q '\"name\":\"engine\",\"state\":\"up\"'", 40)
        note("engine up, on the machine's clock", up_ms(vm, "engine") / 1000)
        container(vm)
        print(say(vm))
        vm.os("restart")
        note("restart to a shell, from the firmware", vm.restarted())
        vm.os("off")
        vm.ended()


@functools.cache
def served():
    """The images over HTTP, at the address a machine reaches its host by, which the images also name for updates."""
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 18780), functools.partial(Files, directory=str(images)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return "http://10.0.2.2:18780"


class Files(http.server.SimpleHTTPRequestHandler):
    """Files, parts of files, and how many bytes went out. The feed is at the root and the images beside it."""

    protocol_version = "HTTP/1.1"
    sent = 0

    def log_message(self, *_):
        pass

    def translate_path(self, path):
        feed = pathlib.Path(self.directory) / "feed" / path.lstrip("/")
        return str(feed) if feed.exists() else super().translate_path(path)

    def do_GET(self):
        path = pathlib.Path(self.translate_path(self.path))
        if not path.is_file():
            return self.send_error(404)
        size = path.stat().st_size
        start, end = 0, size
        wanted = self.headers.get("Range")
        if wanted:
            a, b = wanted.removeprefix("bytes=").split("-")
            start, end = int(a), min(int(b) + 1, size) if b else size
        self.send_response(206 if wanted else 200)
        if wanted:
            self.send_header("Content-Range", f"bytes {start}-{end - 1}/{size}")
        self.send_header("Content-Length", str(end - start))
        self.end_headers()
        with open(path, "rb") as f:
            f.seek(start)
            left = end - start
            while left:
                part = f.read(min(left, 1 << 20))
                self.wfile.write(part)
                left -= len(part)
        Files.sent += end - start


def fetch(vm, name):
    vm.until("grep -q '\"online\":true' /run/os/network.json", 15)
    vm.run(f"rm -rf /var/tmp/r; mkdir -p /var/tmp/r; cd /var/tmp/r; for f in release.json release.sig release.slh.sig root.img kernel.efi; do wget -q {served()}/{name}/$f; done", 120)


def version(vm):
    return vm.os("status")["Status"]["release"]["version"]


def test_update():
    """A signed newer release takes over at the next start and stays. Anything else is refused."""
    folder = work / "stick"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        started(vm)
        old = version(vm)
        fetch(vm, "two")
        for what, break_it in {
            "a changed note": "sed -i 's/server/desktop/' release.json",
            "a changed kernel": "echo x >> kernel.efi",
            "a changed system": "printf x | dd of=root.img bs=1 seek=5000000 conv=notrunc",
            "no signature": "rm release.sig",
            "one signature": "rm release.slh.sig",
            "a changed Ed25519 half": "printf xx | dd of=release.slh.sig bs=1 seek=9 conv=notrunc",
            "a changed SLH-DSA half": "printf xx | dd of=release.slh.sig bs=1 seek=20000 conv=notrunc",
        }.items():
            vm.run(f"rm -rf /var/tmp/b; cp -r /var/tmp/r /var/tmp/b; cd /var/tmp/b; {break_it}", 60)
            said = vm.os("stage", "/var/tmp/b", timeout=60, check=False)
            assert "Refused" in said, (what, said)
            print(f"    {what}: {said['Refused']['why']}")
        began = time.time()
        said = vm.os("stage", "/var/tmp/r", timeout=60, check=False)
        assert said == "Done", said
        note("an update put in place", time.time() - began)
        vm.os("restart")
        note("restart into the update", vm.restarted())
        assert version(vm) != old
        vm.until("dmesg | grep -q 'the new system stays'", 90)
        vm.os("restart")
        vm.restarted()
        assert version(vm) != old, "the new system did not stay"
        said = vm.os("back")
        assert said == "Done", said
        vm.os("restart")
        vm.restarted()
        assert version(vm) == old
        said = vm.os("back")
        vm.os("restart")
        vm.restarted()
        assert version(vm) != old
        vm.os("off")
        vm.ended()


OURS = "cd /sys/firmware/efi/efivars; for f in Boot0*; do tr -d '\\0' < $f | grep -qi 'EFI.intentic' && echo $f; done; true"


def capitals(vm):
    """What the firmware of some PCs does to every entry at a start: the file's name is in capitals from then on."""
    for entry in vm.run(OURS).split():
        # The name comes last: four bytes, 20 letters of two bytes each, and four more that end the entry.
        vm.run(f"cd /sys/firmware/efi/efivars; n=$(($(wc -c < {entry}) - 48)); cat {entry} > /tmp/e; (head -c $n /tmp/e; tail -c +$((n + 1)) /tmp/e | tr a-z A-Z) > /tmp/E; "
               f"chattr -i {entry}; dd if=/tmp/E of={entry} bs=4096; tr -d '\\0' < {entry} | grep -q 'INTENTIC.[AB].EFI'")


def failing(name, patience):
    folder = work / "stick"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        started(vm)
        good = version(vm)
        fetch(vm, name)
        capitals(vm)
        said = vm.os("stage", "/var/tmp/r", timeout=60, check=False)
        assert said == "Done", said
        assert len(vm.run(OURS).split()) == 2, vm.run(OURS)
        began = time.time()
        vm.os("restart")
        if name == "bad":
            vm.restarted()
            assert version(vm) != good
        else:
            time.sleep(1)
        vm.mark = len(vm.harness.data)
        started(vm, patience)
        note(f"back from {name}", time.time() - began)
        assert version(vm) == good, version(vm)
        assert vm.os("status")["Status"]["failed"]
        vm.os("off")
        vm.ended()


def owner(command):
    """A command as the owner, the way the agent on the machine runs it."""
    return f"HOME=/var/home/intentic su -s /bin/sh intentic -c '{command}'"


def test_fetched():
    """The owner's tool finds a release on the channel, downloads only what changed, and the machine starts it."""
    folder = work / "stick"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        started(vm)
        served()
        if version(vm) != "2026.12.1.0":
            assert vm.os("back") == "Done"
            vm.os("restart")
            vm.restarted()
        vm.until("grep -q '\"online\":true' /run/os/network.json", 15)
        assert vm.os("status")["Status"]["release"]["version"] == "2026.12.1.0"
        s = json.loads(vm.run(owner("ic os status --json 2> /dev/null")))
        assert s["booted"]["version"] == "2026.12.1.0" and s["staged"] is None and not s["rebootRequired"], s
        s = json.loads(vm.run(owner("ic os update --check --json 2> /dev/null")))
        assert s["available"] and s["version"] == "2026.12.2.0", s
        Files.sent = 0
        began = time.time()
        print("    " + vm.run(owner("ic os update"), 120).replace("\n", "\n    "))
        note("an update fetched and put in place", time.time() - began)
        note("downloaded", f"{Files.sent / 1e6:.1f} MB")
        s = json.loads(vm.run(owner("ic os status --json 2> /dev/null")))
        assert s["staged"]["version"] == "2026.12.2.0" and s["rebootRequired"], s
        vm.run(owner("ic os reboot") + " || true", check=False)
        vm.restarted()
        assert version(vm) == "2026.12.2.0"
        vm.until("dmesg | grep -q 'the new system stays'", 90)
        s = json.loads(vm.run(owner("ic os status --json 2> /dev/null")))
        assert s["health"]["verdict"] == "green" and s["rollback"]["version"] == "2026.12.1.0", s
        vm.run(owner("ic os rollback"))
        assert json.loads(vm.run(owner("ic os status --json 2> /dev/null")))["rollbackQueued"]
        vm.os("off")
        vm.ended()


def test_early():
    """A new system that is restarted before it proved itself is not kept."""
    folder = work / "stick"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        started(vm)
        good = version(vm)
        fetch(vm, "bad")
        assert vm.os("stage", "/var/tmp/r", timeout=60, check=False) == "Done"
        vm.os("restart")
        vm.restarted()
        assert version(vm) != good
        vm.os("restart")
        vm.restarted()
        assert version(vm) == good
        vm.os("off")
        vm.ended()


def test_bad():
    """A new system whose engine does not start is left again without anybody there."""
    failing("bad", 200)


def test_dead():
    """So is one that does not start at all."""
    failing("dead", 120)


tests = {k[5:]: v for k, v in list(globals().items()) if k.startswith("test_")}
failed = []
for name in sys.argv[3:] or tests:
    print(name, "-", tests[name].__doc__.strip(), flush=True)
    try:
        tests[name]()
        print("  ok", flush=True)
    except Exception as e:
        failed.append(name)
        print(f"  FAILED {type(e).__name__}: {e}", flush=True)
(work / "numbers.json").write_text(json.dumps(numbers, indent=2))
sys.exit(f"failed: {', '.join(failed)}" if failed else 0)
