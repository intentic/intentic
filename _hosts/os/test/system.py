#!/usr/bin/env python3
"""The whole system, end to end, in virtual machines: system.py <work folder> <images> [test ...]

<images> holds folders assemble.sh made with OS_HARNESS=1: `one`, and for the update tests `two` (newer), `bad` (newer
still, its engine cannot start) and `dead` (newer still, its kernel looks for a root nobody has). Each needs its two
signatures except `one`. See make-images.sh.
"""
import base64, concurrent.futures, functools, gzip, http.server, json, os, pathlib, re, shlex, shutil, socket, struct, subprocess, sys, threading, time, traceback, urllib.parse, urllib.request

sys.path.insert(0, str(pathlib.Path(__file__).parent))
import older_card, person, printers
from door import CODE, KEY, ORGANISATION_KEY, Door
from vm import ARCH, ARM, VM, WRAP, blank, copied, inside

CRYPTSETUP = os.environ.get("CRYPTSETUP", "cryptsetup")

work, images = pathlib.Path(sys.argv[1]).resolve(), pathlib.Path(sys.argv[2]).resolve()
work.mkdir(parents=True, exist_ok=True)
numbers = {}
for tool, given in ("wpa_cli", "WPA_CLI"), ("router", "STUCK_ROUTER"), ("pad", "TEST_PAD"), ("card", "TEST_CARD"), ("call", "TEST_CALL"), ("displaylink.deb", "TEST_DOCK"):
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


def was_closed(vm):
    """The last stop let the disk go, whatever ran then. On a real PC none did until 2027-01-01, and nothing here had looked."""
    assert "ecovery" not in vm.run("dmesg | grep -E 'XFS.*(ecovery|unclean)' || true"), "the disk was not closed"


def shares(vm):
    """The disk's time goes by weight and its queue is short. The kernel takes its brake on writes away as it begins to share.
    A stick is not among them, which it would hold back to next to nothing."""
    vm.until("test \"$(grep enable=1 /sys/fs/cgroup/io.cost.qos | cut -d' ' -f1)\" = \"$(cat /sys/block/nvme0n1/dev)\"", 10)
    vm.until("test \"$(cd /sys/block/nvme0n1/queue; echo $(cat wbt_lat_usec max_sectors_kb))\" = '2000 128'", 2)


def test_stick():
    """Starts from the stick, gets an address and the time, and installs without a restart."""
    folder = work / "stick"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    disk = blank(folder / "disk.img", 24)
    with VM(folder, [("~stick", images / "one" / "disk.img", "usb"), ("main", disk, "nvme")]) as vm:
        note("stick to a shell", vm.ready())
        assert status(vm)["installed"] is False
        assert status(vm)["release"]["arch"] == ARCH
        if ARM:
            assert vm.run("uname -m") == "aarch64"
            vm.run("test -d /sys/firmware/efi && test -f /sys/firmware/acpi/tables/TPM2 && ! test -d /usr/lib/os/nvidia-580")
        assert "verity" in vm.run("cat /proc/mounts /sys/block/dm-0/dm/uuid /sys/block/dm-0/dm/name; ls /sys/block/dm-0/slaves; dmesg | grep -i verity || true")
        vm.until("grep -q '\"online\":true' /run/os/network.json", 15)
        note("address", say(vm, ".* is [0-9.]+/"))
        refused = vm.os("install", "/dev/sda", "--erase", check=False)
        assert "Refused" in refused, refused
        began = time.time()
        (folder / "recovery").write_text(install(vm, "/dev/nvme0n1"))
        vm.until("test -d /var/lib/os")
        note("install to a usable machine", time.time() - began)
        shares(vm)
        vm.until("os services | grep -q '\"name\":\"engine\",\"state\":\"up\"'", 40)
        note("install to a running engine", time.time() - began)
        vm.until("! test -e /run/os/installing", 60)
        note("install to a stick that can come out", time.time() - began)
        assert not vm.run("cat /run/os/install-failed 2> /dev/null || true"), say(vm)
        # Not even root writes past the file system to a disk that is mounted, which is how a program would damage it or change
        # what the kernel reads of it. The disks are opened to append, and nothing is written.
        vm.run("mkdir /run/a-boot; mount -t vfat -o ro /dev/sda1 /run/a-boot")
        for at in ("/data", "/run/a-boot"):
            device = vm.run(f"awk '$2 == \"{at}\" {{ print $1 }}' /proc/mounts")
            said = vm.run(f": >> {device}", check=False)
            assert "Resource busy" in said, f"{device} can be written to under {at}: {said}"
        vm.run("umount /run/a-boot; rmdir /run/a-boot; : >> /dev/sda1")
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


def test_closed():
    """The owner's programs use containers as anywhere, and none of them becomes root by one: the engine's door says no, and so does the kernel."""
    folder = work / "stick"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        started(vm)
        vm.until("test -S /run/docker.sock && docker ps", 60)
        docker = lambda words, check=True: vm.run(owner(f"docker {words}") + " 2>&1", 90, check=check)
        box = "/bin/busybox"
        vm.run(owner("mkdir -p ~/shared; echo mine > ~/shared/note; ln -sfn / ~/out; ln -sfn /etc ~/shared/etc"))
        # What an earlier run of this left.
        docker("rm -f busy other", check=False)
        docker("network rm mesh", check=False)
        assert docker(f"run --rm -v /var/home/intentic/shared:/s tiny {box} cat /s/note") == "mine"
        docker(f'run -d --name busy --restart unless-stopped -p 127.0.0.1:8123:80 -v kept:/kept tiny {box} sh -c "while :; do echo tick; {box} sleep 1; done"')
        assert docker(f"exec busy {box} echo inside") == "inside"
        assert vm.run(owner(f"echo typed | docker exec -i busy {box} cat")) == "typed"
        assert vm.run(owner("timeout 20 docker logs -f busy | head -n 3")).split() == ["tick"] * 3
        docker("cp /var/home/intentic/shared/note busy:/note")
        assert docker(f"exec busy {box} cat /note") == "mine"
        assert "start" in docker("events --since 5m --until 0s --filter container=busy")
        docker("stop -t 1 busy")
        docker("start busy")
        docker("rename busy other")
        vm.run(owner('printf "FROM tiny\\nCOPY note /note\\n" > ~/shared/Dockerfile; cd ~/shared; docker build -q -t made . 2>&1'), 90)
        assert docker(f"run --rm made {box} cat /note") == "mine"
        docker("network create mesh")
        docker("network connect mesh other")
        docker("rm -f other")
        docker("network rm mesh")

        ends = f"tiny {box} true"
        for asked in (
            f"run --rm --privileged {ends}", f"run --rm -v /:/h {ends}", f"run --rm -v /var/lib/os:/h {ends}", f"run --rm -v /run:/h {ends}", f"run --rm -v /run/docker.sock:/d {ends}",
            f"run --rm --mount type=bind,source=/etc,target=/h {ends}", f"run --rm -v /var/home/intentic/../../..:/h {ends}", f"run --rm --pid host {ends}", f"run --rm --ipc host {ends}",
            f"run --rm --cgroupns host --cap-add SYS_ADMIN {ends}", f"run --rm --device /dev/nvme0n1 {ends}", f"run --rm --cap-add SYS_MODULE {ends}", f"run --rm --cap-add ALL {ends}",
            f"run --rm --cap-add SYS_ADMIN --security-opt seccomp=unconfined {ends}", f"run --rm --security-opt systempaths=unconfined {ends}", "volume create --opt type=none --opt o=bind --opt device=/ all",
            "swarm init",
        ):
            said = docker(asked, check=False)
            assert "does not let a program" in said or "this PC" in said, f"{asked}: {said}"
        # A folder of the owner's that is a way out of it is no folder to the engine, wherever in the address the link is.
        for way in ("out", "out/etc", "shared/etc"):
            said = docker(f'run --rm -v /var/home/intentic/{way}:/h tiny {box} sh -c "{box} ls /h | {box} grep -c passwd"', check=False)
            assert "1" not in said.splitlines() and "rror" in said, f"{way}: {said}"
        assert "denied" in vm.run(owner("docker -H unix:///run/os/engine/docker.sock ps") + " 2>&1", check=False)

        # As a program asks that is not Docker's own. The engine reads a name in any capitals, and what a form holds for part of the address.
        def asks(host, kind="application/json"):
            body = json.dumps({"Image": "tiny", "Cmd": [box, "true"], "HostConfig": host})
            vm.run(f"cat > /var/home/intentic/shared/body << 'END'\n{body}\nEND\n")
            return vm.run(owner(f'curl -sS -m 30 --unix-socket /run/docker.sock -H "Content-Type: {kind}" --data-binary @/var/home/intentic/shared/body http://a/v1.51/containers/create'))
        assert "Id" in asks({"AutoRemove": True})
        for host in ({"maskedpaths": [], "readonlypaths": []}, {"READONLYPATHS": []}, {"NetworkMode": "container:busy", "CapAdd": ["SYS_ADMIN"]}):
            said = asks(host)
            assert "does not let a program" in said, f"{host}: {said}"
        said = asks({}, "application/x-www-form-urlencoded")
        assert "could not be read for certain" in said, said
        # A container's root has root's number. One with the door in it is asked like any program.
        inside = f"docker run --rm -v /run/docker.sock:/door -v /usr/bin/docker:/docker:ro tiny /docker -H unix:///door"
        assert "tiny" in vm.run(f"{inside} images 2>&1")
        said = vm.run(f"{inside} run --rm --privileged {ends} 2>&1", check=False)
        assert "does not let a program" in said, said
        # A build's step has no right that the engine's own list does not give everybody.
        vm.run("printf 'FROM tiny\nRUN --security=insecure [\"/bin/busybox\", \"true\"]\n' > /var/home/intentic/shared/Insecure")
        said = vm.run(owner("cd ~/shared; docker build --allow security.insecure -f Insecure . 2>&1"), 90, check=False)
        assert "insecure" in said and "not allowed" in said, said

        # Nor is one among the machine's own programs, whichever group it asks for: the browser goes by who is in the session's.
        vm.run("printf 'FROM tiny\nRUN [\"/bin/busybox\", \"true\"]\n' > /var/home/intentic/shared/Plain")
        assert "elsewhere" in vm.run(owner("cd ~/shared; docker build --no-cache -q --cgroup-parent /elsewhere -f Plain . > /dev/null 2>&1 && echo elsewhere"), 90)
        said = vm.run(owner("cd ~/shared; docker build --no-cache --cgroup-parent /os/session -f Plain . 2>&1"), 90, check=False)
        assert "runc run failed" in said and "/sys/fs/cgroup/os/session" in said and not vm.run("find /sys/fs/cgroup/os -name '*buildkit*'"), said

        # With every right there is, no disk of this PC is opened in the group that containers are in, nor its keyboard before the first of them starts.
        disk = vm.run("cat /sys/class/block/nvme0n1/dev").replace(":", " ")
        # In one stream, or the engine hands on what was said and what came of it in any order.
        reads = f"exec 2>&1; {box} mknod /disk b {disk}; {box} head -c 512 /disk | {box} wc -c"
        said = vm.run(f"docker run --rm --privileged tiny {box} sh -c '{reads}' 2>&1", check=False)
        # Docker brings what a container says and what it complains of by two ways, so either may come first.
        assert "not permitted" in said and "0" in said.splitlines(), said
        keys = vm.run("cat /sys/class/input/event0/dev").replace(":", " ")
        opens = f"tiny {box} sh -c '{box} mknod /keys c {keys}; {box} head -c 0 /keys && echo opened' 2>&1"
        assert "opened" in vm.run(f"docker run --rm --cgroup-parent /unguarded --device-cgroup-rule 'c 13:* rw' {opens}"), "the keyboard cannot be opened at all, so this shows nothing"
        assert "not permitted" in vm.run(f"docker run --rm --device-cgroup-rule 'c 13:* rw' {opens}", check=False)
        vm.run(f"docker run -d --name early --restart always --device-cgroup-rule 'c 13:* rw' tiny {box} sh -c '{box} rm -f /keys; {box} mknod /keys c {keys}; while :; do {box} head -c 0 /keys 2> /dev/null && echo opened; {box} sleep 0.01; done'")
        worked(vm)
        vm.os("restart")
        vm.restarted()
        vm.until("docker inspect -f '{{.State.Running}}' early | grep true && grep -q '\"guarded\":true' /run/intentic-os/input-guard.json", 60)
        time.sleep(1)
        assert "opened" not in vm.run("docker logs early 2>&1"), "a container opened the keyboard as the PC started"
        assert "keyboard" not in say(vm), say(vm)
        vm.run("docker rm -f early")

        # With the right to mount, as every sandbox has it, the kernel's own files are still the machine's.
        before = vm.run("cat /proc/sys/kernel/core_pattern /proc/sys/kernel/modprobe")
        tries = f"""
{box} mkdir -p /p /m
{box} mount -t tmpfs none /m && echo mounts
{box} mount -t proc proc /p && {box} mount -o remount,rw /p; {box} mount -o remount,rw /proc/sys
for at in /p /proc; do for file in kernel/core_pattern kernel/modprobe vm/overcommit_memory; do echo "|/x" > $at/sys/$file && echo wrote $file; done; done
{box} mount -t binfmt_misc none /m && echo binfmt
{box} mount -t cgroup -o rdma none /m && echo release
{box} mount -t debugfs none /m && {box} ls /m/tracing && echo traces
echo tried"""
        vm.run(f"cat > /var/home/intentic/shared/tries << 'END'\n{tries}\nEND\n")
        said = docker(f"run --rm --cap-add SYS_ADMIN -v /var/home/intentic/shared:/s tiny {box} sh /s/tries").splitlines()
        assert "mounts" in said and "tried" in said, said
        assert not [line for line in said if line.startswith("wrote") or line in ("binfmt", "release", "traces")], said
        assert vm.run("cat /proc/sys/kernel/core_pattern /proc/sys/kernel/modprobe") == before
        # Where the guard does not reach, the same container has the machine: so it is the guard that said no.
        said = vm.run(f"docker run --rm --cap-add SYS_ADMIN --cgroup-parent /unguarded -v /var/home/intentic/shared:/s tiny {box} sh /s/tries 2>&1", check=False)
        assert "wrote kernel/core_pattern" in said, said
        note("without the guard a container that may mount", ", ".join(sorted({line for line in said.splitlines() if line.startswith("wrote")})))
        off(vm)


class Visitor:
    """Another computer, which signs in to the machine with keys of its own, by OpenSSH's client."""

    def __init__(self, folder, port):
        self.folder, self.port = folder, port
        self.known = folder / "known"

    def key(self, name):
        """The public half of a key, made when it is first asked for, and its fingerprint."""
        file = self.folder / f"key-{name}"
        if not file.exists():
            subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", name, "-f", str(file)], check=True)
        return (self.folder / f"key-{name}.pub").read_text().strip(), subprocess.run(["ssh-keygen", "-lf", str(file)], check=True, capture_output=True, text=True).stdout.split()[1]

    def line(self, *options, key="mine", program="ssh", port=None):
        # The machine's own key is taken down at the first visit, and has to be the same at each after that.
        return [program, "-F", "none", "-i", str(self.folder / f"key-{key}"), "-o", "IdentitiesOnly=yes", "-o", "IdentityAgent=none", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-o", f"UserKnownHostsFile={self.known}",
                "-o", "StrictHostKeyChecking=accept-new", "-o", "HostKeyAlias=the-pc", "-P" if program == "scp" else "-p", str(port or self.port), *options]

    def run(self, command, *options, key="mine", user="intentic", port=None):
        """How it ended, and all that was said."""
        self.key(key)
        done = subprocess.run([*self.line(*options, key=key, port=port), f"{user}@127.0.0.1", command], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=60)
        return done.returncode, re.sub("Warning: Permanently added .*\n", "", done.stdout).strip()

    def stays(self, command, port=None):
        """Signs in and stays, once the command said something."""
        there = subprocess.Popen([*self.line(port=port), "intentic@127.0.0.1", command], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        said = there.stdout.readline()
        assert said.strip() == "here", said + there.stdout.read()
        return there

    def answered(self, port=None, patience=3):
        """Whether anything says SSH there."""
        with socket.create_connection(("127.0.0.1", port or self.port), 5) as at:
            at.settimeout(patience)
            try:
                return at.recv(64).startswith(b"SSH-2.0")
            except OSError:
                return False

    def until(self, command, patience, port=None):
        """What a command says, once it can be signed in."""
        until = time.time() + patience
        while True:
            code, said = self.run(command, port=port)
            if code != 255:
                assert code == 0, said
                return said
            if time.time() > until:
                raise TimeoutError(said)
            time.sleep(1)


def at_the_pc(command, group="session/app"):
    """As a program of the session's that the owner started at the screen, or as one of another group."""
    at = f"/sys/fs/cgroup/os/{group}"
    return f"mkdir -p {at}; sh -c 'echo $$ > {at}/cgroup.procs; exec su -s /bin/sh intentic' << 'END'\n{command}\nEND\n"


def ssh_at_the_pc(vm, words, answers=None, shown=()):
    """`ic os ssh` in the session. With `answers`, the system's own screen asks first, shows each of `shown`, and is given that."""
    # Where the command sits in a file, so that its key needs no care on the way.
    asked = at_the_pc(f"ic os ssh {words} --json")
    if answers is None:
        return json.loads(vm.run(asked, 30).splitlines()[-1])
    vm.run("rm -f /run/said")
    vm.run(f"cat > /run/ask << 'ASK'\n{asked}ASK\n")
    vm.run("(sh /run/ask > /run/said.new 2>&1; mv /run/said.new /run/said) > /dev/null 2>&1 &")
    vm.until("test -e /dev/vcsa2", 10)
    reads(vm, "SSH", *shown, timeout=15, terminal=2)
    picture(vm, "ssh-asks")
    vm.type(f"{answers}\n")
    vm.until("test -e /run/said", 20)
    return json.loads(vm.run("cat /run/said").splitlines()[-1])


def no_ssh(vm, there, *ports):
    """Nothing of it runs, and nothing answers."""
    assert not vm.run("netstat -ltn | grep ':22 ' || true") and not vm.run("pgrep -l sshd || true"), vm.run("netstat -ltnp; ps")
    assert "dport" not in vm.run("nft list chain inet os ssh"), vm.run("nft list chain inet os ssh")
    assert next(s["state"] for s in vm.os("services")["Services"]["services"] if s["name"] == "ssh") == "waiting", vm.run("os services")
    for port in ports or (None,):
        assert not there.answered(port, 1)


def test_ssh():
    """SSH is off and its port shut, until somebody at the PC says yes on the system's own screen, which no agent can. Then a
    key signs in as the owner and as nobody more, and what is taken back at the PC ends at once."""
    folder = work / "stick"
    for old in [*folder.glob("key-*"), folder / "known"]:
        old.unlink(missing_ok=True)
    # The second network is nobody's home: its addresses belong to the whole world. The third is for whoever only looks whether the
    # port is open: QEMU goes on asking a port that does not answer, and once it does, each of these is somebody who did not sign
    # in, whose address is then not heard for a while. 2222 is where something else listens.
    near, far, looks, other = 18722, 18723, 18725, 18724
    more = [word for n, (net, port) in enumerate((("203.0.113.0/24", far), ("10.0.3.0/24", looks)), 1)
            for word in ("-netdev", f"user,id=net{n},net={net},hostfwd=tcp:127.0.0.1:{port}-:22", "-device", f"virtio-net-pci,netdev=net{n},romfile=")]
    there = Visitor(folder, near)
    (mine, fingerprint), (wrong, _) = there.key("mine"), there.key("wrong")
    with VM(folder, [("main", folder / "disk.img", "nvme")], forward=f"hostfwd=tcp:127.0.0.1:{near}-:22,hostfwd=tcp:127.0.0.1:{other}-:2222", args=more) as vm:
        started(vm)
        vm.until("grep -q '\"online\":true' /run/os/network.json && ip -4 addr | grep -q 203.0.113 && ip -4 addr | grep -q 10.0.3.15", 20)
        worked(vm)
        no_ssh(vm, there, looks, far)
        assert not vm.run("ls -d /var/lib/os/ssh 2> /dev/null || true"), "an earlier run left its choices: run `stick` again"

        # An agent: as it is marked, without the mark, by another program than `ic`, and as whoever is at the screen would.
        on = f'ic os ssh on --key "{mine}"'
        said = vm.run(owner(f"INTENTIC_AGENT_COMMAND=1 {on}") + " 2>&1", check=False)
        assert "Only the owner can" in said, said
        vm.run("cp /usr/bin/ic /var/tmp/ic; chmod 755 /var/tmp/ic")
        for asked, group in (on, "programs/agent"), ("ic os ssh off", "programs/agent"), ("ic os ssh from anywhere", "programs/agent"), (f"/var/tmp/{on}", "session/app"):
            said = json.loads(vm.run(at_the_pc(f"{asked} --json", group)).splitlines()[-1])
            assert said["refused"] == "elsewhere" and not said["on"] and not said["keys"], said
        # Nor does its program go over to where the screen's are.
        said = vm.run(at_the_pc("sh -c 'echo $$ > /sys/fs/cgroup/os/session/app/cgroup.procs' 2>&1; cat /proc/self/cgroup", "programs/agent"), check=False)
        assert "denied" in said and "/os/programs/agent" in said, said
        no_ssh(vm, there, looks, far)

        # At the PC, whoever does not mean it types something else, or nothing of a key at all.
        assert ssh_at_the_pc(vm, "on")["refused"] == "none"
        assert ssh_at_the_pc(vm, 'on --key "ssh-ed25519 AAAA me"')["refused"] == "key"
        said = ssh_at_the_pc(vm, f'on --key "{mine}"', "yes", (fingerprint, "mine"))
        assert said["refused"] == "unanswered" and not said["on"] and not said["keys"], said
        no_ssh(vm, there, looks, far)
        began = time.time()
        said = ssh_at_the_pc(vm, f'on --key "{mine}"', "ssh", (fingerprint, "mine"))
        assert said["on"] and said["listening"] and said["home"] and not said["refused"], said
        note("SSH turned on and answering", time.time() - began)

        # In, as the owner, and the machine is the one it says.
        began = time.time()
        code, said_id = there.run("id")
        assert code == 0 and said_id == vm.run(owner("id")), said_id
        note("signed in and out", time.time() - began)
        assert said["fingerprint"] in subprocess.run(["ssh-keygen", "-lf", str(there.known)], capture_output=True, text=True).stdout
        code, tty = there.run("tty; stty size; echo $TERM", "-tt")
        assert code == 0 and "/dev/pts/" in tty, tty
        (folder / "sent").write_text("sent over")
        for way in ((str(folder / "sent"), "intentic@127.0.0.1:sent"), ("intentic@127.0.0.1:sent", str(folder / "back"))):
            subprocess.run([*there.line(program="scp"), *way], check=True, timeout=60)
        assert (folder / "back").read_text() == "sent over" and vm.run("cat /var/home/intentic/sent") == "sent over"

        # Anybody else is not, and a password is not even asked for.
        denied = "Permission denied (publickey)."
        code, said = there.run("id", key="wrong")
        assert code == 255 and denied in said, said
        code, said = there.run("id", "-o", "PubkeyAuthentication=no", "-o", "PreferredAuthentications=password,keyboard-interactive")
        assert code == 255 and denied in said, said
        assert there.run("true")[0] == 0
        code, said = there.run("id", user="root")
        assert code == 255 and denied in said, said
        # What an agent can write in the owner's home lets nobody in.
        vm.run(owner(f"mkdir -p -m 700 ~/.ssh; echo {wrong} > ~/.ssh/authorized_keys; chmod 600 ~/.ssh/authorized_keys"))
        code, said = there.run("id", key="wrong")
        assert code == 255 and denied in said, said
        log = vm.run(owner("ic os ssh log"))
        assert re.search(rf"10\.0\.2\.2 \w+ signed in: mine {re.escape(fingerprint)}", log) and "did not sign in" in log, log
        assert there.run("true")[0] == 0

        # What the system keeps to itself is not there, and what makes more of somebody does not work.
        for asked, answer in {
            "ls -A /var/lib/os": r"(localtime\ntimezone)?",
            "ls -A /data": "",
            "cat /run/os/ssh/host": ".*denied",
            "cat /var/lib/os/recovery-key": ".*No such file",
            "head -c 1 /dev/nvme0n1": ".*(denied|not permitted)",
            "head -c 1 /dev/input/event0": ".*(denied|not permitted)",
            "echo x > /proc/sys/kernel/core_pattern": ".*denied",
            "echo x > /run/os/x": ".*denied",
            "echo $$ > /sys/fs/cgroup/os/session/app/cgroup.procs": ".*denied",
            "mount -t tmpfs none /tmp": ".*(denied|not permitted|root)",
            "su root -c id": ".*(suid|denied|root)",
            "grep -E 'CapEff|CapBnd|NoNewPrivs' /proc/self/status": r"CapEff:\s0+\nCapBnd:\s0+400e9\nNoNewPrivs:\s1",
            "docker -H unix:///run/os/engine/docker.sock ps": ".*denied",
            "docker run --rm --privileged tiny /bin/busybox true": ".*does not let a program",
            "docker run --rm tiny /bin/busybox echo from inside": "from inside",
            "echo [$SSH_AUTH_SOCK$DISPLAY]": r"\[\]",
        }.items():
            code, said = there.run(asked)
            assert re.fullmatch(answer, said, re.S) or answer.startswith(".*") and re.match(answer, said, re.S), f"{asked}: {said}"
        # Nor does it change who may sign in.
        for asked in ("off", f'add --key "{wrong}"', "from anywhere", "end all"):
            code, said = there.run(f"ic os ssh {asked} --json")
            said = json.loads(said.splitlines()[-1])
            assert said["refused"] == "elsewhere" and said["on"] and len(said["keys"]) == 1, said
        # Nothing of the PC's network is reached through it.
        code, said = there.run("", "-W", "127.0.0.1:22")
        assert "prohibited" in said or "open failed" in said, said
        code, said = there.run("true", "-o", "ExitOnForwardFailure=yes", "-R", "2000:127.0.0.1:22")
        assert code == 255 and "forwarding failed" in said, said

        # Only what the base itself listens with is let through the firewall, whatever port it is on.
        rule = re.search(r"(iifname.*) accept", vm.run("nft list chain inet os ssh"))[1].replace("dport 22 ", "dport 2222 ")
        vm.run(f"cat > /run/rule << 'END'\nadd rule inet os ssh {rule} accept\nEND\nnft -f /run/rule")
        for group, reached in ("os/ssh/door", True), ("os/programs/agent", False):
            vm.run(f"(sh -c 'echo $$ > /sys/fs/cgroup/{group}/cgroup.procs; echo SSH-2.0-other | exec nc -l -p 2222' > /dev/null 2>&1 &)")
            vm.until("netstat -ltn | grep -q ':2222 '", 5)
            assert there.answered(other, 2) == reached, group
            vm.run("pkill -f '[n]c -l -p 2222'", check=False)
            vm.until("! netstat -ltn | grep -q ':2222 '", 5)
        # No container gets there, by whichever address of the PC's.
        vm.until("docker ps", 30)
        for address in "172.17.0.1", "10.0.2.15":
            said = vm.run(f"docker run --rm tiny /bin/busybox timeout 3 /bin/busybox nc -w 2 {address} 22 < /dev/null 2>&1", check=False)
            assert "SSH" not in said, f"{address}: {said}"

        # Who keeps failing is not heard for a while, with the right key neither.
        for _ in range(3):
            assert there.run("id", key="wrong")[0] == 255
        vm.until("tail -n 1 /var/log/os/ssh.log | grep -q 'is not heard for 5 s'", 3)
        assert not there.answered(), "three failures, and it is still heard"
        began = time.time()
        there.until("true", 20)
        note("heard again", time.time() - began)

        # Somewhere that is not home, it answers only once that is said as well.
        assert there.answered(near) and not there.answered(far)
        said = ssh_at_the_pc(vm, "from anywhere", "ssh", (fingerprint,))
        assert not said["home"], said
        there.until("true", 30, port=far)
        away, home = there.stays("echo here; sleep 611", port=far), there.stays("sleep 612 & echo here; wait")
        said = ssh_at_the_pc(vm, "status")
        assert sorted(s["address"] for s in said["sessions"]) == ["10.0.2.2", "203.0.113.2"] and {s["name"] for s in said["sessions"]} == {"mine"}, said
        assert ssh_at_the_pc(vm, "from home")["home"]
        away.wait(5)
        vm.until("! pgrep -f '[s]leep 611'", 5)
        assert home.poll() is None and not there.answered(far)

        # Signed out at the PC, with all they started. Another stays.
        two = there.stays("echo here; sleep 613")
        one, = [s["id"] for s in said["sessions"] if s["address"] == "10.0.2.2"]
        said = ssh_at_the_pc(vm, f"end {one}")
        assert len(said["sessions"]) == 1, said
        home.wait(5)
        assert two.poll() is None and not vm.run("pgrep -f '[s]leep 612' || true")
        # Off is off at once, for whoever is in as well.
        began = time.time()
        said = ssh_at_the_pc(vm, "off")
        assert not said["on"] and not said["sessions"] and len(said["keys"]) == 1, said
        two.wait(5)
        note("SSH turned off with somebody signed in", time.time() - began)
        no_ssh(vm, there, looks, far)
        assert not vm.run("pgrep -f '[s]leep 61' || true") and not vm.run("find /sys/fs/cgroup/os/ssh -name cgroup.procs -exec cat {} +")
        # It asks again, the key is there already, and without a key there is nobody to be on for.
        assert ssh_at_the_pc(vm, "on", "ssh", (fingerprint,))["listening"] and there.run("true")[0] == 0
        last = there.stays("echo here; sleep 614")
        said = ssh_at_the_pc(vm, f"remove {fingerprint}")
        assert not said["on"] and not said["keys"], said
        last.wait(5)
        no_ssh(vm, there, looks, far)
        off(vm)


def test_ssh_screen():
    """On the desktop `desktop` installed: the question takes the place of whatever is on the screen, in the PC's language, and the
    desktop is back after it."""
    folder = work / "desktop"
    for old in [*folder.glob("key-*"), folder / "known"]:
        old.unlink(missing_ok=True)
    there = Visitor(folder, 18722)
    mine, fingerprint = there.key("mine")
    with VM(folder, [("main", folder / "disk.img", "nvme")], forward="hostfwd=tcp:127.0.0.1:18722-:22") as vm:
        vm.ready()
        vm.until("test -S /run/user/1000/sway.sock", 60)
        drawn(vm)
        vm.run(owner("ic os language set de"))
        asks = "/var/tmp/ask"
        # Started as a terminal on the screen is: by the session itself.
        vm.run(f"cat > {asks} << 'END'\n#!/bin/sh\nic os ssh on --key \"{mine}\" --json > {asks}.new 2> /dev/null; mv {asks}.new {asks}.said\nEND\nchmod 755 {asks}; rm -f {asks}.said; chmod 1777 /var/tmp")
        try:
            for answer, on in ("nein", False), ("ssh", True):
                vm.run(f"{SWAY} exec {asks}")
                vm.until("test -e /dev/vcsa2", 10)
                reads(vm, "aus dem eigenen Netz dieses PCs", fingerprint, "SSH", timeout=15, terminal=2)
                picture(vm, "ssh-asks")
                # What the screen shows is nobody's to read meanwhile, and what is typed goes nowhere else.
                assert "denied" in vm.run(owner("cat /dev/vcs2") + " 2>&1", check=False)
                vm.type(f"{answer}\n")
                vm.until(f"test -e {asks}.said", 20)
                said = json.loads(vm.run(f"cat {asks}.said; rm {asks}.said"))
                assert said["on"] == on and said["refused"] == ("" if on else "unanswered"), said
                drawn(vm)
            there.until("true", 20)
            # Whoever signs in may start a program on the screen, as any program of the owner's may. That one is asked too, where
            # only the keyboard of this PC answers.
            there.run(f"{SWAY} exec 'ic os ssh from anywhere'")
            vm.until("test -e /dev/vcsa2", 10)
            reads(vm, "erreichbar ist", timeout=15, terminal=2)
            vm.type("\n")
            drawn(vm)
            assert json.loads(there.run("ic os ssh status --json")[1])["home"]
        except Exception:
            picture(vm, "failed")
            print(vm.run("tail -n 30 /var/log/os/session.log /var/log/os/ssh.log; dmesg | grep ssh: | tail -20", check=False))
            raise
        vm.run(f"{SWAY} exec 'ic os ssh remove {fingerprint}'")
        vm.until("! pgrep sshd && test -z \"$(nft list chain inet os ssh | grep dport)\"", 10)
        vm.run(owner("ic os language set en") + f"; rm {asks}")
        off(vm)


def test_ssh_stick():
    """A PC without a screen: the stick's file has a key, and the PC answers to it once it is installed, also with the stick left in.
    Its own key and the choices are there after an update and after going back, and gone after an install that says nothing of them."""
    folder = work / "ssh"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    there = Visitor(folder, 18722)
    mine, fingerprint = there.key("mine")
    choices = folder / "intentic-install.json"
    choices.write_text(json.dumps({"unattended": True, "sshKey": mine}))
    stick = stick_with(folder, choices)
    main, door = ("main", blank(folder / "disk.img", 24), "nvme"), "hostfwd=tcp:127.0.0.1:18722-:22"
    with VM(folder, [("~stick", stick, "usb"), main], forward=door) as vm:
        vm.ready()
        assert not there.answered()
        began = time.time()
        assert there.until("id -un", 180) == "intentic"
        note("a stick with a key to signed in", time.time() - began)
        vm.until("! test -e /run/os/installing", 90)
        assert not vm.run("cat /run/os/install-failed 2> /dev/null || true"), say(vm)
        said = json.loads(there.run("ic os ssh status --json")[1])
        assert said["home"] and [k["fingerprint"] for k in said["keys"]] == [fingerprint], said
        assert said["fingerprint"] in subprocess.run(["ssh-keygen", "-lf", str(there.known)], capture_output=True, text=True).stdout
        vm.os("off")
        vm.ended()
    # The stick was left in, and the firmware starts it first at every start. It leaves the PC to what it installed.
    with VM(folder, [("~stick", stick, "usb"), main], forward=door) as vm:
        vm.ready()
        reads(vm, "The PC starts it in 15 seconds.")
        began = time.time()
        vm.restarted(90)
        started(vm)
        assert there.until("id -un", 30) == "intentic"
        note("a stick left in, from its warning to signed in", time.time() - began)
        # Once more, since a PC is started more than once.
        vm.os("restart")
        vm.restarted()
        reads(vm, "The PC starts it in 15 seconds.")
        vm.restarted(90)
        assert there.until("id -un", 30) == "intentic"
        vm.os("off")
        vm.ended()
    # Whoever is there after all, to repair it or to start over, has the installer.
    with VM(folder, [("~stick", stick, "usb"), main]) as vm:
        vm.ready()
        reads(vm, "The PC starts it in 15 seconds.")
        vm.type("\n")
        english(vm)
        reads(vm, "Intentic OS and what you keep on it")
        assert "will be erased" not in screen(vm), screen(vm)
        vm.os("off")
        vm.ended()
    with VM(folder, [main], forward=door) as vm:
        started(vm)
        began = time.time()
        there.until("true", 30)
        note("a start to signed in", time.time() - began)
        old = version(vm)
        fetch(vm, "two")
        assert vm.os("stage", "/var/tmp/r", timeout=60, check=False) == "Done"
        for back in (False, True):
            if back:
                vm.until("dmesg | grep -q 'the new system stays'", 90)
                assert vm.os("back") == "Done"
            vm.os("restart")
            vm.restarted()
            # The client takes no other machine for this one.
            assert there.until("id -un", 30) == "intentic" and (version(vm) == old) == back
        off(vm)
    with VM(folder, [("~stick", images / "one" / "disk.img", "usb"), main], forward=door) as vm:
        vm.ready()
        install(vm, "/dev/nvme0n1")
        vm.until("test -d /var/lib/os", 60)
        vm.until("! test -e /run/os/installing", 90)
        assert not vm.run("ls -d /var/lib/os/ssh 2> /dev/null || true")
        no_ssh(vm, there)
        vm.os("off")
        vm.ended()
    stick.unlink()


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
        off(vm)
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
        runtimes = [("microvm", "kata"), ("trusted", "runc")]
        if ARM and vm.run("test -c /dev/kvm && echo yes || true") != "yes":
            print("    No nested KVM. Starting the trusted sandbox alone.", flush=True)
            runtimes = [("trusted", "runc")]
        for kind, runtime in runtimes:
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
        vm.os("off")
        vm.ended(60)
    # Without the stick: the chip gives a system that was started from one no key to the disk.
    with VM(folder, [("main", disk, "nvme")], memory=5120) as vm:
        note("the next start, to a shell", vm.ready())
        vm.until("test -d /var/lib/os", 20)
        vm.until(HEALTHY, 240, 0.2)
        note("sandbox healthy, on the machine's clock", float(vm.run("cut -d' ' -f1 /proc/uptime")))
        assert vm.run("docker exec intentic-sandbox-box cat /work/note") == "kept"
        was_closed(vm)
        print(say(vm))
        vm.os("off")
        vm.ended(60)


class Room:
    """Bluetooth devices near the machine (bluetooth.py), on emulated controllers, the machine's own among them. They run
    beside the system, from a disk of their own, and their keys are kept on the machine's."""

    def __init__(self, vm):
        self.vm = vm
        vm.run("mkdir -p /tmp/away /var/lib/room; n=$(grep -l room /sys/class/nvme/*/serial | cut -d/ -f5); mount -t erofs -o ro /dev/${n}n1 /tmp/away; "
               "for d in dev proc sys; do mount --bind /$d /tmp/away/$d; done; mount --bind /var/lib/room /tmp/away/room; rm -f /var/lib/room/bt-server-* /var/lib/room/code")
        code = (pathlib.Path(__file__).parent / "bluetooth.py").read_bytes()
        vm.run(f"echo {base64.b64encode(code).decode()} | base64 -d > /var/lib/room/bluetooth.py; modprobe -q -- hci_vhci")
        vm.run("(chroot /tmp/away /bin/btvirt -l1 -s/room > /var/lib/room/air 2>&1 &)")
        vm.until("test -S /var/lib/room/bt-server-bredrle && test -e /sys/class/bluetooth/hci0", 10)

    def bring(self, who):
        self.vm.run(f"(chroot /tmp/away /bin/python3 -u /room/bluetooth.py {who} /room > /var/lib/room/{who} 2>&1 &)")
        return self.says(who, "here")

    def says(self, who, what, timeout=60):
        """What the device said of this last."""
        try:
            self.vm.until(f"grep -q '\"what\": \"{what}\"' /var/lib/room/{who}", timeout, 0.1)
        except RuntimeError as e:
            raise TimeoutError(f"the {who} never said {what!r}: " + self.vm.run(f"tail -c 3000 /var/lib/room/{who}")) from e
        return json.loads(self.vm.run(f"grep '\"what\": \"{what}\"' /var/lib/room/{who} | tail -1"))


def test_bluetooth():
    """Nothing of Bluetooth runs without an adapter; with one, devices are found while someone looks, pair, and come back."""
    folder = work / "desktop"
    disks = [("main", folder / "disk.img", "nvme"), ("~room", pathlib.Path(os.environ["ROOM"]), "nvme")]
    running = "ps -o user,args | grep -v grep | grep -E 'dbus-daemon --config-file=/usr/lib/os/bluetooth|bluetoothd' || true"
    programs = "/usr/lib/os/programs/bin/"

    def ic(vm, words, timeout=60):
        return json.loads(vm.run(session(f"ic os bluetooth {words} --json 2> /dev/null"), timeout).split("\n")[-1])

    with VM(folder, disks) as vm:
        started(vm)
        vm.until("test -S /run/user/1000/pipewire-0", 60)
        assert ic(vm, "status") == {"adapter": False, "enabled": False, "devices": []}, ic(vm, "status")
        assert not vm.run(running)
        room = Room(vm)
        began = time.time()
        vm.until(session("ic os bluetooth status --json | grep -q enabled.:true"), 20, 0.1)
        note("bluetooth, an adapter to ready", time.time() - began)
        print("    " + vm.run(running).replace("\n", "\n    "))
        assert re.search(r"^messageb", vm.run(running), re.M) and re.search(r"^bluetoot", vm.run(running), re.M), vm.run(running)
        # Nobody sees the machine, and it does not look.
        adapter = f"DBUS_SYSTEM_BUS_ADDRESS=unix:path=/run/dbus/system_bus_socket {programs}dbus-send --system --print-reply --dest=org.bluez /org/bluez/hci0 org.freedesktop.DBus.Properties.GetAll string:org.bluez.Adapter1"
        for what in ("Discoverable", "Pairable", "Discovering"):
            assert re.search(rf'"{what}"\s+variant\s+boolean false', vm.run(owner(adapter))), vm.run(owner(adapter))
        room.bring("headphones")
        room.bring("keyboard")
        began = time.time()
        near = {d["name"]: d for d in ic(vm, "scan")["devices"]}
        note("bluetooth, looking around", time.time() - began)
        assert near["Room Headphones"]["kind"] == "headphones" and near["Room Keyboard"]["kind"] == "keyboard", near
        assert re.search(r'"Discovering"\s+variant\s+boolean false', vm.run(owner(adapter)))

        # The keyboard wants the code typed on it.
        address = near["Room Keyboard"]["address"]
        vm.run(session(f"(ic os bluetooth pair {address} --json > /tmp/pairing 2> /tmp/pairing-said &)"))
        vm.until("grep -q ask /tmp/pairing", 30, 0.1)
        asked = json.loads(vm.run("head -1 /tmp/pairing"))
        assert asked["ask"] == "type" and re.fullmatch("[0-9]{6}", asked["code"]), asked
        began = time.time()
        vm.run(f"echo {asked['code']} > /var/lib/room/code")
        vm.until("grep -q '\"device\"' /tmp/pairing", 30, 0.1)
        note("bluetooth, a code typed to a keyboard", time.time() - began)
        k = json.loads(vm.run("tail -1 /tmp/pairing"))["device"]
        assert k["paired"] and k["connected"], (k, vm.run("cat /tmp/pairing-said"))
        types(vm)
        vm.until(session("ic os bluetooth status --json | grep -q battery.:73"), 20, 0.2)

        # The headphones ask nothing, and are where sound goes from then on.
        address = near["Room Headphones"]["address"]
        h = ic(vm, f"pair {address}")["device"]
        assert h["paired"] and h["connected"], h
        vm.until(session("ic os sound outputs --json | grep -q Room.Headphones"), 30, 0.2)
        plays(vm, room)

        # A stranger calls while nobody is pairing.
        room.bring("stranger")
        print("    a stranger:", room.says("stranger", "refused")["why"])
        assert not [d for d in ic(vm, "status")["devices"] if d["name"] == "Stranger"]
        # Off is off: the radio's program is gone too.
        vm.run(session("ic os bluetooth off"))
        vm.until(f"! ({running}) | grep -q bluetoothd", 10)
        assert ic(vm, "status")["enabled"] is False
        vm.run(session("ic os bluetooth on"))
        vm.until("grep -c '\"encrypted\", \"on\": true' /var/lib/room/keyboard | grep -qv '^1$'", 30, 0.2)
        vm.os("off")
        vm.ended()
    # The next day.
    with VM(folder, disks) as vm:
        started(vm)
        room = Room(vm)
        room.bring("headphones")
        room.bring("keyboard")
        vm.until("test -S /run/user/1000/sway.sock", 60)
        began = time.time()
        room.says("keyboard", "encrypted", 60)
        types(vm)
        note("bluetooth, a keyboard back after a restart", time.time() - began)
        # Headphones that are turned on call the machine, and one can be let go of and called from here.
        vm.until(session("ic os sound outputs --json | grep -q Room.Headphones"), 30, 0.2)
        plays(vm, room)
        [address] = [d["address"] for d in ic(vm, "status")["devices"] if d["kind"] == "headphones"]
        vm.run(session(f"ic os bluetooth disconnect {address}"))
        vm.until(session("ic os sound outputs --json | grep -vq Room.Headphones"), 10, 0.2)
        vm.run(session(f"ic os bluetooth connect {address}"))
        vm.until(session("ic os sound outputs --json | grep -q Room.Headphones"), 10, 0.2)
        for d in ic(vm, "status")["devices"]:
            vm.run(session(f"ic os bluetooth forget {d['address']}"))
        assert ic(vm, "status")["devices"] == [] and "Room" not in vm.run("ls -R /var/lib/bluetooth; cat /var/lib/bluetooth/*/*/info 2> /dev/null || true")
        vm.os("off")
        vm.ended()


def a_page(pages=1):
    """A PDF of A4 with a word and two boxes on each page."""
    parts = [b"<</Type/Catalog/Pages 2 0 R>>", b"<</Type/Pages/Kids[%s]/Count %d>>" % (b" ".join(b"%d 0 R" % (4 + 2 * i) for i in range(pages)), pages), b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"]
    for i in range(pages):
        drawn = b"BT /F1 36 Tf 80 700 Td (Page %d) Tj ET 1 0 0 rg 80 500 200 100 re f 0 0 1 rg 300 500 200 100 re f" % (i + 1)
        parts += [b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents %d 0 R/Resources<</Font<</F1 3 0 R>>>>>>" % (5 + 2 * i), b"<</Length %d>>\nstream\n%s\nendstream" % (len(drawn), drawn)]
    out, at = b"%PDF-1.4\n", []
    for i, part in enumerate(parts, 1):
        at.append(len(out))
        out += b"%d 0 obj\n%s\nendobj\n" % (i, part)
    lines = b"".join(b"%010d 00000 n \n" % each for each in at)
    return out + b"xref\n0 %d\n0000000000 65535 f \n%strailer\n<</Size %d/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF\n" % (len(at) + 1, lines, len(at) + 1, len(out))


class Hall:
    """A network beside the machine's, for what stands on it (printers.py, office.py and CUPS' emulated printer). Like the
    Bluetooth room's, its programs run beside the system from a disk of their own."""
    there = "10.77.0.2"

    def __init__(self, vm):
        self.vm = vm
        vm.run("rm -rf /var/lib/room/paper*; mkdir -p /tmp/away /var/lib/room/paper; n=$(grep -l room /sys/class/nvme/*/serial | cut -d/ -f5); mount -t erofs -o ro /dev/${n}n1 /tmp/away; "
               "for d in dev proc sys; do mount --bind /$d /tmp/away/$d; done; mount --bind /var/lib/room /tmp/away/room; mount -t tmpfs none /tmp/away/tmp")
        for name in "printers.py", "office.py":
            puts(vm, f"/var/lib/room/{name}", (pathlib.Path(__file__).parent / name).read_bytes())
        vm.run("unshare -n sleep 900 & echo $! > /tmp/apart; sleep 0.3; ip link add cable0 type veth; ip link set veth0 netns $(cat /tmp/apart); "
               f"ip addr add 10.77.0.1/24 dev cable0; ip link set cable0 up; nsenter -t $(cat /tmp/apart) -n sh -c 'ip link set lo up; ip addr add {self.there}/24 dev veth0; ip link set veth0 up'")

    def runs(self, log, command):
        self.vm.run(f"(nsenter -t $(cat /tmp/apart) -n chroot /tmp/away {command} > /var/lib/room/{log}.log 2>&1 &)")

    def prints(self, port, maker, model, into="paper"):
        self.vm.run(f"mkdir -p /var/lib/room/{into}")
        self.runs(f"printer-{port}", f'/bin/ippeveprinter -n {self.there} -p {port} -d /room/{into} -k -f image/pwg-raster,image/jpeg -M {maker} -m "{model}" -s 60,60 tester')

    def office(self, port, ways, knows=""):
        """A scanner, or a printer's door, as office.py has them."""
        if knows:
            self.knows(port, knows)
            ways += f" --who /room/who-{port}"
        self.runs(f"office-{port}", f"/bin/python3 -u /room/office.py {self.there} {port} {ways}")
        self.vm.until(f"grep -q here /var/lib/room/office-{port}.log", 20)

    def says(self, name, service, port, *words):
        """Answers for it who asks everybody on the network."""
        self.runs(f"says-{port}", f'/bin/python3 -u /room/printers.py {self.there} "{name}" {service} {port} {" ".join(shlex.quote(each) for each in words)}')
        self.vm.until(f"grep -q here /var/lib/room/says-{port}.log", 20)

    def knows(self, port, who):
        puts(self.vm, f"/var/lib/room/who-{port}", who.encode())

    def told(self, port, what):
        self.vm.run(f"curl -fsS 'http://{self.there}:{port}/office?{what}'")

    def heard(self, port):
        """Each request the office had: what was asked, how it was answered, and for whom."""
        return [tuple(line.split()) for line in self.vm.run(f"cat /var/lib/room/office-{port}.log").split("\n") if line.count(" ") == 3]


def puts(vm, path, what, whose=""):
    vm.run(f"echo {base64.b64encode(what).decode()} | base64 -d > {path}" + (f"; chown {whose}: {path}" if whose else ""))


PRINTING = "ps -o user,args | grep -v grep | grep -E 'cupsd|ipp-usb|/filter/|/backend/' || true"


def ic(vm, words, timeout=60, family="printers"):
    return json.loads(vm.run(session(f"ic os {family} {words} --json 2> /tmp/said"), timeout).split("\n")[-1])


def one(vm, name):
    return next((p for p in ic(vm, "status")["printers"] if p["name"] == name), None)


def becomes(vm, name, right, patience=30):
    """The printer of that name, as soon as it is as it should be."""
    until = time.time() + patience
    while not (p := one(vm, name)) or not right(p):
        if time.time() > until:
            raise TimeoutError(f"{name}: {p}; {vm.run('tail -c 2000 /tmp/said; ' + PRINTING + '; dmesg | tail -5')}")
        time.sleep(0.3)
    return p


def ended(p):
    return not p["jobs"]


def without_printers(vm):
    """Those of an earlier run on the same disk."""
    for p in ic(vm, "status")["printers"]:
        vm.run(session(f"ic os printers remove {p['id']}"))
    assert ic(vm, "status") == {"printers": []}, ic(vm, "status")


def test_printers():
    """Nothing of printing runs until somebody prints. An old printer on a cable, a new one on a cable and one on the network
    are found, get their pages, and keep them waiting while they are off or out of paper."""
    folder, at = work / "desktop", "/var/home/intentic"
    disks = [("main", folder / "disk.img", "nvme"), ("~room", pathlib.Path(os.environ["ROOM"]), "nvme")]
    cables = [word for i in range(2) for word in ("-chardev", f"socket,id=cable{i},path={inside(folder)}/cable{i},server=on,wait=off", "-device", f"usb-redir,chardev=cable{i}")]
    running = PRINTING
    paper = folder / "paper"
    shutil.rmtree(paper, ignore_errors=True)
    paper.mkdir()

    def laser():
        return printers.Cable(folder / "cable0", "Brother", "HL-2030 series", "K7J123456", "PJL,HBP", (0x04F9, 0x0027))

    with VM(folder, disks, args=cables) as vm:
        started(vm)
        vm.until("test -S /run/user/1000/pipewire-0", 60)
        for name, what in ("page.pdf", a_page()), ("three.pdf", a_page(3)), ("broken.pdf", b"%PDF-1.4\nnothing"), ("note.txt", b"....................\n" * 40):
            puts(vm, f"{at}/{name}", what, "intentic")
        without_printers(vm)
        vm.until(f"! ({running}) | grep -q cupsd", 100, 0.5)
        assert not vm.run(running)
        # Nobody but the owner and the system asks CUPS anything.
        assert vm.run("stat -c '%a %U %G' /run/os/printing/cups.sock") == "660 root intentic", vm.run("stat -c '%a %U %G' /run/os/printing/cups.sock")

        # An old one on a cable is added by itself, with its driver.
        began, old = time.time(), laser()
        hl = becomes(vm, "Brother HL-2030", lambda p: True)
        note("printers, an old one plugged in to ready", time.time() - began)
        assert hl["connection"] == "usb" and hl["state"] == "ready" and hl["preferred"] and not hl["color"] and hl["papers"], hl
        began = time.time()
        assert ic(vm, f"print {at}/page.pdf")["printer"] == hl["id"]
        said = vm.run(running)
        becomes(vm, "Brother HL-2030", ended)
        note("printers, a page to an old one on a cable", time.time() - began)
        assert "cupsd" in said and not re.search("^root", said, re.M), said
        assert b"@PJL ENTER" in old.got and len(old.got) > 2000, old.got[:600]
        # Away, it keeps its page, and gets it when it is back.
        old.unplug()
        becomes(vm, "Brother HL-2030", lambda p: p["state"] == "away")
        ic(vm, f"print {at}/page.pdf")
        assert len(one(vm, "Brother HL-2030")["jobs"]) == 1
        time.sleep(3)
        began, old = time.time(), laser()
        becomes(vm, "Brother HL-2030", ended, 60)
        note("printers, a page that waited for its printer", time.time() - began)
        assert b"@PJL ENTER" in old.got, old.got[:600]

        # A new one says itself what it can do, over its cable too.
        behind = subprocess.Popen([*WRAP, os.environ["TEST_PRINTER"], "-n", "localhost", "-p", "18631", "-d", inside(paper), "-k", "-f", "image/pwg-raster,image/jpeg", "-M", "HP", "-m", "OfficeJet Pro 9010 series", "-2", "-s", "60,60", "tester"], stdout=open(folder / "printer.log", "wb"), stderr=subprocess.STDOUT)
        try:
            began = time.time()
            new = printers.Cable(folder / "cable1", "HP", "OfficeJet Pro 9010 series", "TH0123", "PCL,PJL", (0x03F0, 0x6E12), behind=18631)
            pro = becomes(vm, "HP OfficeJet Pro 9010", lambda p: p["state"] == "ready", 60)
            note("printers, a new one plugged in to ready", time.time() - began)
            assert pro["connection"] == "usb" and pro["color"] and pro["twoSided"] and pro["supplies"] and not pro["preferred"], pro
            began = time.time()
            ic(vm, f"print {at}/three.pdf --printer {pro['id']} --pages 2-3 --sides long --paper iso_a4_210x297mm")
            becomes(vm, "HP OfficeJet Pro 9010", ended, 60)
            note("printers, two pages to a new one on a cable", time.time() - began)
            [raster] = paper.glob("*.pwg")
            assert raster.read_bytes()[:4] == b"RaS2" and [p[:2] for p in pages_of(raster.read_bytes())] == [(4961, 7016)] * 2, (raster, pages_of(raster.read_bytes()))
            new.unplug()
            becomes(vm, "HP OfficeJet Pro 9010", lambda p: p["state"] == "away")
            vm.until("! pgrep -x ipp-usb", 20)
            vm.run(session(f"ic os printers remove {pro['id']}"))
        finally:
            behind.kill()
        vm.run(session(f"ic os printers prefer {hl['id']}"))

        # One on the network, which answers a question that was asked of everybody.
        beside, there = Hall(vm), Hall.there
        beside.prints(8631, "Canon", "TS5300")
        beside.says("Canon in the hall", "_ipp", 8631, "rp=ipp/print", "ty=Canon TS5300", "pdl=image/pwg-raster,image/jpeg", "URF=W8")
        began = time.time()
        near = ic(vm, "look --seconds 5")["printers"]
        [hall] = [p for p in near if p["name"] == "Canon TS5300"]
        assert hall["connection"] == "network" and hall["works"] == "itself" and not hall["added"] and there in hall["address"], near
        began = time.time()
        assert [p for p in ic(vm, f"add {hall['address']}")["printers"] if p["name"] == "Canon TS5300"]
        note("printers, adding one on the network", time.time() - began)
        [hall] = [p for p in ic(vm, "status")["printers"] if p["name"] == "Canon TS5300"]
        for each in "page.pdf", "note.txt":
            began = time.time()
            ic(vm, f"print {at}/{each} --printer {hall['id']}")
            becomes(vm, "Canon TS5300", ended, 60)
            note(f"printers, {each} over the network", time.time() - began)
        # Both have their letters: the word is above the boxes, and full stops are not the frames of letters no font has.
        [page, stops] = [pages_of(gzip.decompress(base64.b64decode(vm.run(f"gzip -c /var/lib/room/paper/*{each}.pwg | base64 -w0"))))[0] for each in ("page_pdf", "note_txt")]
        assert page[2] < 20 and 0 < stops[3] < 10, (page, stops)
        # Out of paper: it says so, and goes on when there is some.
        tray = lambda sheets: vm.run(f"curl -fsS -o /dev/null 'http://{there}:8631/media?level0={sheets}&level1={sheets}&level2={sheets}&size1=iso_a4_210x297mm&size2=iso_a4_210x297mm'")
        tray(0)
        ic(vm, f"print {at}/page.pdf --printer {hall['id']} --title Lease")
        p = becomes(vm, "Canon TS5300", lambda p: p["state"] == "stopped" and "no-paper" in p["problems"])
        assert [j["name"] for j in p["jobs"]] == ["Lease"], p
        tray(200)
        becomes(vm, "Canon TS5300", ended, 60)
        # A page nobody wants any more, and one that is none.
        tray(0)
        job = ic(vm, f"print {at}/page.pdf --printer {hall['id']}")["job"]
        vm.run(session(f"ic os printers cancel {job}"))
        becomes(vm, "Canon TS5300", ended)
        tray(200)
        broken = ic(vm, f"print {at}/broken.pdf --printer {hall['id']}")["job"]
        becomes(vm, "Canon TS5300", lambda p: [j["failed"] for j in p["jobs"]] == ["other"], 60)
        vm.run(session(f"ic os printers cancel {broken}"))
        becomes(vm, "Canon TS5300", ended)
        # That one's file has the four letters every raster begins with, and no page.
        assert int(vm.run("find /var/lib/room/paper -type f -size +1k | wc -l")) == 3, vm.run("ls -l /var/lib/room/paper; cat /var/lib/room/printer-8631.log | tail -20")

        # With nothing to print, nothing runs.
        began = time.time()
        vm.until(f"! ({running}) | grep -q cupsd", 100, 0.5)
        note("printers, nothing left running after", time.time() - began)
        assert not vm.run(f"ls -A /var/lib/os/printing/cups/ | grep -E '^[cd][0-9]' || true"), vm.run("ls -lA /var/lib/os/printing/cups")
        ic(vm, f"print {at}/page.pdf --printer {hall['id']}")
        becomes(vm, "Canon TS5300", ended, 60)
        old.unplug()
        ic(vm, f"print {at}/page.pdf")
        vm.os("off")
        vm.ended()
    # The next day. What still waited is printed without anybody asking.
    with VM(folder, disks, args=cables) as vm:
        began = started(vm) and time.time()
        old, until = laser(), time.time() + 90
        while b"@PJL ENTER" not in old.got:
            assert time.time() < until, vm.run(running)
            time.sleep(0.2)
        note("printers, a page from the day before", time.time() - began)
        vm.until("test -S /run/user/1000/sway.sock", 60)
        becomes(vm, "Brother HL-2030", ended, 60)
        old.unplug()
        becomes(vm, "Brother HL-2030", lambda p: p["state"] == "away")
        without_printers(vm)
        vm.os("off")
        vm.ended()


def test_sign_in():
    """A printer that prints for whom it knows asks who it is, is told once, and keeps what is sent when it changes its mind
    until it is told again. The password goes past nobody, and is gone with the printer."""
    folder, at = work / "desktop", "/var/home/intentic"
    disks = [("main", folder / "disk.img", "nvme"), ("~room", pathlib.Path(os.environ["ROOM"]), "nvme")]

    def tries(vm, words, password=""):
        """What ic ends with, and what it says."""
        said = vm.run(session(f"ic os printers {words} --json {f'< {at}/{password}' if password else '< /dev/null'} 2> /tmp/said; echo $?"), 60).split("\n")
        return int(said[-1]), json.loads(said[-2]) if len(said) > 1 else None

    def holds(vm):
        """The files with one of the passwords in them, but those it was typed in."""
        found = vm.run("find /var/lib/os /var/cache /run/os /var/log /etc " + at + " -xdev -path /var/lib/os/browser -prune -o -type f -size -2000k -print0 | xargs -0 grep -lE 'vaultwort7|hazelpin9' 2> /dev/null || true", 120)
        return sorted(f for f in found.split("\n") if f and f not in (f"{at}/right", f"{at}/wrong"))

    with VM(folder, disks) as vm:
        started(vm)
        vm.until("test -S /run/user/1000/pipewire-0", 60)
        without_printers(vm)
        for name, what in ("page.pdf", a_page()), ("right", b"vaultwort7\n"), ("wrong", b"hazelpin9\n"):
            puts(vm, f"{at}/{name}", what, "intentic")
        hall = Hall(vm)
        # One lets anybody ask what it can do and only whom it knows print; the other tells a stranger nothing at all.
        hall.prints(8632, "Ricoh", "IM C3000", "paper-ricoh")
        hall.office(8701, "--behind 8632 --pages", "ann:vaultwort7")
        hall.says("Ricoh upstairs", "_ipp", 8701, "rp=ipp/print", "ty=Ricoh IM C3000", "air=username,password", "pdl=image/pwg-raster,image/jpeg", "URF=W8")
        hall.prints(8633, "Xerox", "C7000", "paper-xerox")
        hall.office(8702, "--behind 8633 --way sha-256 --tls", "ann:vaultwort7")
        hall.says("Xerox downstairs", "_ipps", 8702, "rp=ipp/print", "ty=Xerox C7000", "air=username,password", "pdl=image/pwg-raster,image/jpeg", "URF=W8")
        # Nobody sees a password go by among the programs that run.
        vm.run("rm -f /tmp/seen; touch /tmp/watching /tmp/seen; (while test -e /tmp/watching; do cat /proc/[0-9]*/cmdline 2> /dev/null | tr '\\0' ' ' | grep -oaE 'vaultwor[t]7|hazelpi[n]9' >> /tmp/seen; sleep 0.05; done > /dev/null 2>&1 &)")
        near = {p["name"]: p for p in ic(vm, "look --seconds 5")["printers"]}
        for name, port, scheme in ("Ricoh IM C3000", 8701, "ipp"), ("Xerox C7000", 8702, "ipps"):
            found = near[name]
            assert found["signIn"] and found["works"] == "itself" and found["address"].startswith(f"{scheme}://") and str(port) in found["address"], near
            assert tries(vm, f"add {found['address']}")[0] == 9, vm.run("cat /tmp/said")
            assert tries(vm, f"add {found['address']} --user ann --password-stdin", "wrong")[0] == 9, vm.run("cat /tmp/said")
            assert not one(vm, name)
            began = time.time()
            assert tries(vm, f"add {found['address']} --user ann --password-stdin", "right")[0] == 0, vm.run("cat /tmp/said")
            note(f"sign in, adding a printer over {scheme}", time.time() - began)
            p = becomes(vm, name, lambda p: p["state"] == "ready")
            assert p["signIn"] == {"user": "ann"} and not p["problems"], p
            began = time.time()
            ic(vm, f"print {at}/page.pdf --printer {p['id']}")
            becomes(vm, name, ended, 60)
            note(f"sign in, a page over {scheme}", time.time() - began)
            assert ("POST", "/ipp/print", "200", "ann") in hall.heard(port), hall.heard(port)
            # The printer has another password now. What is sent waits, and one telling is enough for all of it.
            hall.knows(port, "ann:hazelpin9")
            for _ in range(2):
                ic(vm, f"print {at}/page.pdf --printer {p['id']} --title Lease")
            p = becomes(vm, name, lambda p: p["problems"][:1] == ["sign-in"] and p["state"] == "stopped", 60)
            assert len(p["jobs"]) == 2 and not any(j["failed"] for j in p["jobs"]), p
            assert tries(vm, f"sign-in {p['id']} --user ann --password-stdin", "right")[0] == 9, vm.run("cat /tmp/said")
            assert len(one(vm, name)["jobs"]) == 2
            began = time.time()
            assert tries(vm, f"sign-in {p['id']} --user ann --password-stdin", "wrong")[0] == 0, vm.run("cat /tmp/said")
            p = becomes(vm, name, ended, 60)
            note(f"sign in, two pages that waited for it over {scheme}", time.time() - began)
            assert p["state"] == "ready" and not p["problems"], p
        assert int(vm.run("find /var/lib/room/paper-* -type f -size +1k | wc -l")) == 6, vm.run("ls -lR /var/lib/room/paper-*")
        vm.run("rm /tmp/watching")
        assert not vm.run("cat /tmp/seen"), vm.run("cat /tmp/seen")
        # CUPS keeps it, where only its account reads, and nothing else does.
        assert set(holds(vm)) <= {f"/var/lib/os/printing/cups/printers.conf{old}" for old in ("", ".O")}, holds(vm)
        assert vm.run("stat -c '%a %U' /var/lib/os/printing/cups/printers.conf*") == "600 printing\n600 printing"
        without_printers(vm)
        vm.until(f"! ({PRINTING}) | grep -q cupsd", 100, 0.5)
        assert holds(vm) == [], holds(vm)
        vm.run(f"rm {at}/right {at}/wrong")
        vm.os("off")
        vm.ended()


def read_pdf(data):
    """Of a PDF ic made: how large each page is, in points, and its picture in dots."""
    sizes = [tuple(round(float(n)) for n in re.findall(rb"[\d.]+", box)[2:]) for box in re.findall(rb"/MediaBox\s*\[([^\]]*)\]", data)]
    dots = [(int(w), int(h)) for w, h in re.findall(rb"/Width (\d+)\s*/Height (\d+)", data)]
    return list(zip(sizes, dots))


class Dock(printers.Cable):
    """A DisplayLink dock for dock.c, which is at the other end of the cable: what it sent, message by message."""

    def __init__(self, at):
        super().__init__(at, "Test", "USB 3.0 Dock", "D4711", "", (0x17E9, 0x6006))

    def messages(self):
        data, at = self.got, 0
        while at + 8 <= len(data):
            kind, length = data[at : at + 4].decode(), struct.unpack("<I", data[at + 4 : at + 8])[0]
            if at + 8 + length > len(data):
                return
            yield kind, data[at + 8 : at + 8 + length]
            at += 8 + length

    def heard(self, kind):
        return [body for one, body in self.messages() if one == kind]

    def shows(self):
        """How large the last picture is, and every eighth of its dots each way."""
        pictures = self.heard("PICT")
        return (struct.unpack("<HH", pictures[-1][:4]), pictures[-1][4:]) if pictures else ((0, 0), b"")

    def waits(self, right, limit=20):
        until = time.time() + limit
        while not right(self):
            assert time.time() < until, ([kind for kind, _ in self.messages()][-20:], self.shows()[0])
            time.sleep(0.1)


def test_docks():
    """On the desktop `desktop` installed: a DisplayLink dock asks its owner once for Synaptics' program, and then its screen is
    one more of the desktop's, over the plug pulled and a sleep. What stands in for that program is dock.c."""
    folder, away = work / "desktop", "/run/os/displaylink"
    args = [*USB_ONLY, "-device", "usb-kbd,bus=xhci.0", "-device", "usb-mouse,bus=xhci.0", "-chardev", f"socket,id=cable0,path={inside(folder)}/cable0,server=on,wait=off", "-device", "usb-redir,chardev=cable0"]
    with VM(folder, [("main", folder / "disk.img", "nvme")], args=args, sleeps=True) as vm:
        started(vm)
        served()
        vm.until("test -S /run/user/1000/sway.sock", 60)
        vm.until(f"{SWAY} -t get_tree | grep -q intentic", 90)
        if vm.run("pgrep -x swaylock || true"):
            vm.type("4711\n")
            vm.until("! pgrep -x swaylock", 20)
        # What a run of this before it chose.
        vm.run(session("ic os displaylink remove") + " 2>&1")
        said = lambda: ic(vm, "status", family="displaylink")["displaylink"]
        runs = lambda: vm.run("pgrep -f ^/package/ || true")
        # A busy sway may not answer in time, which is no screen yet.
        screen = lambda: next((one for one in json.loads(vm.run(f"{SWAY} -t get_outputs -r 2> /dev/null || echo []")) if one["name"].startswith("DVI")), None)

        def until(right, what, limit=20):
            end = time.time() + limit
            while not (found := right()):
                assert time.time() < end, (what, said(), screen(), vm.run("dmesg | grep -E 'displaylink|evdi|usb ' | tail -n 30"))
                time.sleep(0.1)
            return found

        there = lambda: until(screen, "a screen")

        def same(dock, limit=20):
            """Until the dock shows what the desktop has on that screen. Most of it is background, which is no proof, so what is not
            counts. A clock may have gone on between the two."""
            name, end = there()["name"], time.time() + limit
            while True:
                _, _, whole = base64.b64decode(vm.run(session(f"grim -t ppm -o {name} - | base64 -w 0"), 30)).removeprefix(b"P6\n").partition(b"\n255\n")
                (wide, high), seen = dock.shows()
                wanted = [whole[at : at + 3] for y in range(0, high, 8) for at in range(y * wide * 3, (y * wide + wide) * 3, 24)]
                got = [seen[at : at + 3] for at in range(0, len(seen), 3)]
                ground = max(set(wanted), key=wanted.count, default=b"")
                drawn = [a == b for a, b in zip(wanted, got) if a != ground or b != ground]
                if len(drawn) >= 10 and sum(drawn) / len(drawn) > 0.9:
                    return f"{sum(drawn)} of {len(drawn)}"
                assert time.time() < end, f"{sum(drawn)} of {len(drawn)} dots are right"
                time.sleep(0.5)

        try:
            # A PC without such a dock has nothing of it running.
            assert said() is None and not runs() and not vm.run("lsmod | grep evdi || true"), said()
            dock = Dock(folder / "cable0")
            until(lambda: (said() or {}).get("state") == "asks", "asked about")
            assert said()["dock"] == "Test USB 3.0 Dock" == vm.run("cat /run/os/dock-asks"), said()
            # Without the agreement nothing is fetched.
            assert "accept-licence" in vm.run(session("ic os displaylink get") + " 2>&1", check=False)
            time.sleep(2)
            assert said()["state"] == "asks" and vm.run("ls /var/lib/os/displaylink") == ""
            began = time.time()
            vm.run(session("ic os displaylink get --accept-licence") + " 2>&1")
            until(screen, "a screen", 60)
            dock.waits(lambda dock: dock.heard("PICT"))
            note("docks, from the owner's yes to the first picture", time.time() - began)
            assert said()["state"] == "runs" and vm.run("test -e /run/os/dock-asks || echo gone") == "gone", said()
            mode, name = there()["current_mode"], there()["name"]
            assert (mode["width"], mode["height"]) == (1280, 720) and there()["model"] == "Dock screen", there()

            # It is the desktop that is on it, with a window of the app's own, and what changes there changes on it.
            covered = lambda: next((one for one in json.loads(vm.run(f"{SWAY} -t get_tree -r"))["nodes"] if one["name"] == name and '"pid"' in json.dumps(one)), None)
            until(covered, "a window on the dock's screen", 60)
            note("docks, dots as the desktop has them", same(dock))
            before = dock.shows()[1]
            vm.run(f"{SWAY} output {name} scale 2")
            note("docks, and twice as large", same(dock))
            assert dock.shows()[1] != before
            (folder / "dock.ppm").write_bytes(b"P6\n160 90\n255\n" + dock.shows()[1])
            vm.run(f"{SWAY} output {name} scale 1")
            same(dock)

            # What Synaptics' program can get at: itself, the docks, and the screens that are not there.
            reach = dock.heard("MAYS")[0].decode().splitlines()
            print("    " + "\n    ".join(reach), flush=True)
            card = vm.run("basename $(ls -d /sys/devices/platform/evdi*/drm/card*)")
            plain = {"/dev/null", "/dev/zero", "/dev/full", "/dev/random", "/dev/urandom", "/dev/tty", "/dev/ptmx", "/dev/pts/ptmx"}
            opened = {line.split(" ")[1] for line in reach if line.startswith("opens")} - plain
            assert {one for one in opened if not one.startswith("/dev/bus/usb/")} == {f"/dev/dri/{card}"} and len(opened) == 2, opened
            assert [line for line in reach if not line.startswith("opens")] == ["user 0", "powers 0"], reach
            assert vm.run(f"awk '/^Uid/ {{ print $2 }}' /proc/{runs()}/status") == vm.run("id -u displaylink")

            # The plug is moved: its screen goes at once and is back at once, with the same program. Before that nothing happens for
            # longer than the program is kept without a dock.
            time.sleep(11)
            before = runs()
            dock.unplug()
            until(lambda: not (screen() or {}).get("active"), "no screen", 5)
            began, dock = time.time(), Dock(folder / "cable0")
            dock.waits(lambda dock: dock.heard("PICT"))
            note("docks, plugged in again to a picture", time.time() - began)
            assert runs() == before and same(dock)

            # The docks are told of a sleep before it begins, and show the desktop after it.
            vm.run("os sleep 15 > /var/tmp/slept 2>&1 &")
            slept(vm)
            assert dock.heard("NAPS"), [kind for kind, _ in dock.messages()][-5:]
            woken(vm, 60)
            dock.waits(lambda dock: dock.heard("WAKE") or not dock.heard("NAPS"))
            if vm.run("pgrep -x swaylock || true"):
                vm.type("4711\n")
                vm.until("! pgrep -x swaylock", 20)
            note("docks, dots as the desktop has them after a sleep", same(dock, 30))

            # It crashes, and is there again.
            vm.run(f"kill -9 {runs()}")
            dock.got = b""
            dock.waits(lambda dock: dock.heard("PICT"))
            assert same(dock)

            # Nothing of it runs for long without a dock, and the next one needs nobody.
            dock.unplug()
            until(lambda: not runs(), "ended without a dock", 20)
            assert said()["state"] == "rests" and vm.run(f"grep -c {away} /proc/mounts || true") == "0", said()
            vm.qmp("set_link", name="net0", up=False)
            began, dock = time.time(), Dock(folder / "cable0")
            dock.waits(lambda dock: dock.heard("PICT"))
            note("docks, plugged in to a picture", time.time() - began)
            vm.qmp("set_link", name="net0", up=True)

            # It stays plugged in over a restart, as it does on a desk.
            again(vm)
            dock.got = b""
            vm.until("test -S /run/user/1000/sway.sock", 60)
            dock.waits(lambda dock: dock.heard("PICT"), 60)
            note("docks, a picture on the machine's clock after a restart", int(vm.run("cut -d' ' -f1 /proc/uptime | tr -d .")) / 100)
            assert same(dock, 60)

            # The owner wants it gone.
            vm.run(session("ic os displaylink remove") + " 2>&1")
            until(lambda: said()["state"] == "asks" and not runs(), "gone", 10)
            assert vm.run("ls /var/lib/os/displaylink") == "", vm.run("ls /var/lib/os/displaylink")
            dock.unplug()
        except Exception:
            picture(vm, "failed")
            print(vm.run("tail -n 40 /var/log/os/session.log; cat /run/os/displaylink/own/log/* 2> /dev/null; ls -l /dev/dri; dmesg | tail -40", check=False))
            raise
        off(vm)


def test_scanners():
    """Scanners are found on the network and on cables, and what they read becomes one file: from the glass, from a stack, from
    one that asks who scans, and from an old one through its driver."""
    folder, at = work / "desktop", "/var/home/intentic"
    disks = [("main", folder / "disk.img", "nvme"), ("~room", pathlib.Path(os.environ["ROOM"]), "nvme")]
    cables = [word for i in range(3) for word in ("-chardev", f"socket,id=cable{i},path={inside(folder)}/cable{i},server=on,wait=off", "-device", f"usb-redir,chardev=cable{i}")]
    paper = folder / "paper"
    shutil.rmtree(paper, ignore_errors=True)
    paper.mkdir()
    into = f"{at}/Downloads"
    clean = f"rm -rf {into} {at}/*.pdf {at}/*.jpg {at}/pages /tmp/pages"

    def scan(vm, words, given="", timeout=120):
        """What ic ends with, and each line it says."""
        *said, code = vm.run(session(f"{given} ic os scanners {words} --json 2> /tmp/said; echo $?"), timeout).split("\n")
        return int(code), [json.loads(line) for line in said]

    def file(vm, name):
        return base64.b64decode(vm.run(f'base64 -w0 "{into}/{name}"'))

    def left(vm):
        """Nothing of a scan stays but its file, and nothing runs."""
        vm.until("! pgrep scanimage", 10)
        return vm.run("ls -d /tmp/ic-* /run/user/1000/ic-* 2> /dev/null || true") or vm.run(f'ls "{into}" | grep part || true')

    with VM(folder, disks, args=cables) as vm:
        started(vm)
        vm.until("test -S /run/user/1000/pipewire-0", 60)
        without_printers(vm)
        vm.run(f"{clean}; for name in right wrong; do echo $name > /tmp/$name; chmod 644 /tmp/$name; done")
        assert ic(vm, "look --seconds 1", family="scanners") == {"scanners": []}
        code, said = scan(vm, "scan")
        assert code == 1 and not said and "No scanner" in vm.run("cat /tmp/said"), (code, said, vm.run("cat /tmp/said"))

        # On the network: one that scans for anybody, and one that asks.
        hall, there = Hall(vm), Hall.there
        hall.office(8711, "--scans")
        hall.says("HP in the hall", "_uscan", 8711, "rs=eSCL", "ty=HP OfficeJet Pro 9010 series", "is=platen,adf", "pdl=application/pdf,image/jpeg")
        hall.office(8712, "--scans --way md5", "ann:right")
        hall.says("Brother upstairs", "_uscan", 8712, "rs=eSCL", "ty=Brother DCP-L2550DW", "is=platen,adf")
        began = time.time()
        # Said as soon as it is there, to whoever is shown the list.
        vm.run(session("(sleep 20 | ic os scanners look --follow --json > /tmp/follow 2>&1) &"))
        vm.until("grep -q OfficeJet /tmp/follow && grep -q Brother /tmp/follow", 12)
        note("scanners, found on the network", time.time() - began)
        near = {s["name"]: s for s in ic(vm, "look", family="scanners")["scanners"]}
        assert set(near) == {"HP OfficeJet Pro 9010", "Brother DCP-L2550DW"} and all(s["connection"] == "network" for s in near.values()), near
        hp, brother = near["HP OfficeJet Pro 9010"]["address"], near["Brother DCP-L2550DW"]["address"]
        assert hp == f"http://{there}:8711/eSCL", near
        shown = ic(vm, f"show {hp}", family="scanners")
        assert [(s["id"], s["dpis"], s["papers"][0]["name"]) for s in shown["sources"]] == [("glass", [75, 200, 300, 600], "A4"), ("feeder", [75, 200, 300], "A4"), ("both-sides", [75, 200, 300], "A4")], shown

        # The glass, as a whole page of A4, which is the paper here.
        began = time.time()
        assert scan(vm, f"scan {hp}") == (0, [{"done": {"pages": 1, "files": [f"{into}/Scan.pdf"], "problem": None}}]), vm.run("cat /tmp/said")
        note("scanners, a page from the glass", time.time() - began)
        assert read_pdf(file(vm, "Scan.pdf")) == [((595, 842), (2480, 3508))], read_pdf(file(vm, "Scan.pdf"))
        # A stack, both sides of it. What is there already stays.
        hall.told(8711, "sheets=3")
        assert scan(vm, f"scan {hp} --source both-sides --dpi 200 --color off")[1] == [{"done": {"pages": 6, "files": [f"{into}/Scan (2).pdf"], "problem": None}}], vm.run("cat /tmp/said")
        assert read_pdf(file(vm, "Scan (2).pdf")) == [((595, 842), (1653, 2338))] * 6 and b"/DeviceGray" in file(vm, "Scan (2).pdf")
        # Nobody said from where: there is paper in the feeder.
        hall.told(8711, "sheets=2")
        assert scan(vm, f"scan {hp} --to {at}/Lease.jpg --paper na_letter_8.5x11in")[1] == [{"done": {"pages": 2, "files": [f"{at}/Lease 1.jpg", f"{at}/Lease 2.jpg"], "problem": None}}]
        # Paper that gets stuck: what came before it is kept. And none at all.
        hall.told(8711, "sheets=3&jam=1")
        assert scan(vm, f"scan {hp} --source feeder --to {at}/stuck.pdf") == (0, [{"done": {"pages": 1, "files": [f"{at}/stuck.pdf"], "problem": "jam"}}])
        assert scan(vm, f"scan {hp} --source feeder") == (1, [{"done": {"pages": 0, "files": [], "problem": "jam"}}])
        hall.told(8711, "sheets=0&jam=0")
        assert scan(vm, f"scan {hp} --source feeder") == (1, [{"done": {"pages": 0, "files": [], "problem": "no-paper"}}])

        # Somebody thinks better of it: the lamp stops, and the pages that are there are kept for who asked for each.
        hall.told(8711, "sheets=5&slow=2")
        vm.run(session(f"mkdir -p {at}/pages; (ic os scanners scan {hp} --source feeder --into {at}/pages --json > /tmp/pages 2>&1; echo $? >> /tmp/pages) & sleep 0.1"))
        vm.until("grep -q '2.jpg' /tmp/pages", 30)
        began = time.time()
        vm.run("for p in $(pgrep -x ic); do tr '\\0' ' ' < /proc/$p/cmdline | grep -q ' scan ' && kill $p; done; true")
        vm.until("tail -1 /tmp/pages | grep -qx 1", 10, 0.05)
        note("scanners, stopping one", time.time() - began)
        said = [json.loads(line) for line in vm.run("grep '^{' /tmp/pages").split("\n")]
        pages = [line["page"]["file"] for line in said[:-1]]
        assert pages == [f"{at}/pages/{n}.jpg" for n in range(1, len(pages) + 1)] and said[-1] == {"done": {"pages": len(pages), "files": pages, "problem": "stopped"}}, said
        assert any(how == "DELETE" for how, *_ in hall.heard(8711)), hall.heard(8711)
        hall.told(8711, "sheets=0&slow=0")
        code, [saved] = scan(vm, f"save {at}/pages/2.jpg {at}/pages/1.jpg --to {at}/Both.pdf")
        assert code == 0 and saved == {"files": [f"{at}/Both.pdf"]}, saved

        # One that asks who scans.
        for words, password, right in ("", "", 9), ("--user ann --password-stdin < /tmp/wrong", "", 9), ("--user ann --password-stdin < /tmp/right", "", 0):
            code, said = scan(vm, f"show {brother} {words}")
            assert code == right, (words, code, said, vm.run("cat /tmp/said"))
        code, said = scan(vm, f"scan {brother} --user ann --password-stdin --to {at}/asked.pdf < /tmp/right")
        assert code == 0 and said == [{"done": {"pages": 1, "files": [f"{at}/asked.pdf"], "problem": None}}], (said, vm.run("cat /tmp/said"))
        assert not left(vm), left(vm)

        # On a cable: a new one that is a printer as well, each through the same network inside of it.
        logs = [open(folder / f"{name}.log", "wb") for name in ("printer", "office")]
        shutil.copy(pathlib.Path(__file__).parent / "office.py", folder / "office.py")
        behind = [subprocess.Popen([*WRAP, os.environ["TEST_PRINTER"], "-n", "localhost", "-p", "18641", "-d", inside(paper), "-k", "-f", "image/pwg-raster,image/jpeg", "-M", "HP", "-m", "OfficeJet Pro 9010 series", "-2", "-s", "60,60", "tester"], stdout=logs[0], stderr=subprocess.STDOUT),
                  subprocess.Popen([*WRAP, os.environ["TEST_PYTHON"], "-u", inside(folder / "office.py"), "127.0.0.1", "18642", "--scans", "--behind", "18641"], stdout=logs[1], stderr=subprocess.STDOUT)]
        try:
            until = time.time() + 20
            while b"here" not in (folder / "office.log").read_bytes():
                assert time.time() < until, (folder / "office.log").read_text()
                time.sleep(0.1)
            began = time.time()
            new = printers.Cable(folder / "cable1", "HP", "OfficeJet Pro 9010 series", "TH0123", "PCL,PJL", (0x03F0, 0x6E12), behind=18642)
            vm.until(session("ic os scanners look --seconds 1 --json | grep -q usb"), 40, 0.2)
            note("scanners, one plugged in to found", time.time() - began)
            [cable] = [s["address"] for s in ic(vm, "look --seconds 1", family="scanners")["scanners"] if s["connection"] == "usb"]
            urllib.request.urlopen("http://127.0.0.1:18642/office?sheets=2").close()
            code, said = scan(vm, f"scan {cable} --dpi 300 --to {at}/copy.pdf")
            assert code == 0 and said[0]["done"]["pages"] == 2, (said, vm.run("cat /tmp/said"))
            # What came off it is a file others read: it goes back out on the printer's side.
            pro = becomes(vm, "HP OfficeJet Pro 9010", lambda p: p["state"] == "ready", 60)
            ic(vm, f"print {at}/copy.pdf --printer {pro['id']} --paper iso_a4_210x297mm")
            becomes(vm, "HP OfficeJet Pro 9010", ended, 60)
            [raster] = paper.glob("*.pwg")
            out = pages_of(raster.read_bytes())
            assert [p[:2] for p in out] == [(4961, 7016)] * 2 and all(p[2] < 5 for p in out), out
            new.unplug()
        finally:
            for each in behind:
                each.kill()

        # Older ones, which need a driver: the owner may open them, and the printing account that is a printer besides.
        old = printers.Cable(folder / "cable0", "Canon", "CanoScan", "", "", (0x04A9, 0x1909))
        both = printers.Cable(folder / "cable2", "HP", "PSC 1400 series", "CN1", "PCL", (0x03F0, 0x4811))
        listed = "cat /run/os/printing/usb.json"
        vm.until(f"{listed} | grep 04a9 | grep -q 4811", 20)
        assert json.loads(vm.run(listed))["scanners"] in ([{"vendor": "04a9", "product": "1909"}, {"vendor": "03f0", "product": "4811"}], [{"vendor": "03f0", "product": "4811"}, {"vendor": "04a9", "product": "1909"}]), vm.run(listed)
        node = lambda ids: vm.run(f"for d in /sys/bus/usb/devices/*; do [ \"$(cat $d/idVendor 2> /dev/null):$(cat $d/idProduct 2> /dev/null)\" = {ids} ] && stat -c '%a %U %G' /dev/bus/usb/$(printf '%03d/%03d' $(cat $d/busnum $d/devnum)); done; true")
        assert (node("04a9:1909"), node("03f0:4811")) == ("660 root intentic", "660 printing intentic"), (node("04a9:1909"), node("03f0:4811"))
        # SANE's make-believe scanner in place of their drivers, which would want the real thing.
        given = "LD_LIBRARY_PATH=/tmp/away/scanner/lib SANE_CONFIG_DIR=/tmp/away/scanner/etc/sane.d"
        code, [near] = scan(vm, "look --seconds 1", given)
        assert "sane:test:0" in [s["address"] for s in near["scanners"]], (near, vm.run("cat /tmp/said"))
        code, [shown] = scan(vm, "show sane:test:0", given)
        assert [s["id"] for s in shown["sources"]] == ["glass", "feeder"], shown
        began = time.time()
        code, said = scan(vm, f"scan sane:test:0 --source glass --dpi 75 --to {at}/old.pdf", given)
        note("scanners, a page through a driver", time.time() - began)
        assert code == 0 and said == [{"done": {"pages": 1, "files": [f"{at}/old.pdf"], "problem": None}}], (said, vm.run("cat /tmp/said"))
        code, said = scan(vm, f"scan sane:test:0 --source feeder --dpi 75 --to {at}/stack.pdf", given)
        assert code == 0 and said[0]["done"]["pages"] == 10, (said, vm.run("cat /tmp/said"))
        old.unplug()
        both.unplug()
        vm.until(f"{listed} | grep -q '\"scanners\":\\[\\]'", 20)
        assert not left(vm), left(vm)
        without_printers(vm)
        vm.run(clean)
        vm.os("off")
        vm.ended()


def pages_of(data):
    """Of each page of a PWG raster: how wide and high it is in dots, and in hundredths of it how far down the first ink is
    and how many lines have any."""
    at, pages = 4, []
    while at + 1796 <= len(data):
        head = lambda i: struct.unpack_from(">I", data, at + i)[0]
        wide, high, bits, line = head(372), head(376), head(388), head(392)
        at, lines, step, inked = at + 1796, 0, bits // 8, []
        while lines < high:
            here, lines, at, dots, seen = lines, lines + data[at] + 1, at + 1, 0, set()
            while dots < line:
                n = data[at]
                seen.add(data[at + 1:at + 1 + step])
                dots, at = (dots + (n + 1) * step, at + 1 + step) if n < 128 else (dots + (257 - n) * step, at + 1 + (257 - n) * step)
            if len(seen) > 1:
                inked += range(here, lines)
        pages.append((wide, high, inked[0] * 100 // high if inked else 100, len(inked) * 100 / high))
    return pages


def types(vm):
    """The keyboard is one of the session's, so the lock screen's too, and its A arrives."""
    vm.until(f"{SWAY} -t get_inputs | grep -q 'Room Keyboard'", 20, 0.2)
    event = vm.run("grep -A5 'Name=\"Room Keyboard' /proc/bus/input/devices | grep -o 'event[0-9]*' | head -1")
    # type 1, a key; code 30, the A; value 1, down
    assert "0001 001e 0001" in vm.run(f"timeout 3 cat /dev/input/{event} | od -An -v -tx2 -w24 | cut -c 41-; true")


def plays(vm, room):
    """Sound of the session's reaches the headphones."""
    before = int(vm.run("stat -c %s /var/lib/room/heard.sbc"))
    vm.run(session("head -c 1000000 /dev/urandom | timeout 6 /usr/lib/os/programs/bin/pacat --rate=48000 --channels=2 --format=s16le || true"))
    room.says("headphones", "playing")
    time.sleep(1)
    heard = int(vm.run("stat -c %s /var/lib/room/heard.sbc")) - before
    # Five seconds of it are some 200 kB in the headphones' own format, on a computer with time to spare. Noise does not get
    # smaller when it is packed; silence is nothing then.
    packed = int(vm.run(f"tail -c +{before + 1} /var/lib/room/heard.sbc | gzip | wc -c"))
    assert heard > 20000 and packed > heard / 4, (heard, packed)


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
        # On a terminal of its own, where a session on the first one neither reads nor writes, and nothing of it stays there.
        key = (folder / "recovery").read_text()
        key_shown(vm, key, terminal=2)
        assert vm.run("cat /sys/class/tty/tty0/active") == "tty2"
        # Esc leaves it, and nothing says that the key is kept.
        vm.press("esc")
        vm.until("grep -qx tty1 /sys/class/tty/tty0/active", 10)
        assert key_gone(vm, key, 2) and status(vm)["keyKept"] is False
        worked(vm)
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
        # Asking is no change in the folder others wait for changes in, or each answer would have them ask again.
        changed = "stat -c '%Y %y' /run/os"
        before = vm.run(changed)
        for _ in range(3):
            vm.os("network")
        assert vm.run(changed) == before, vm.run("ls -la --full-time /run/os")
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
        off(vm)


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


def test_controllers():
    """A gamepad reaches only the sandbox granted controllers and disappears on withdrawal and unplug."""
    folder = work / "stick"
    # As `ic` creates one (_shared/sandbox-run, policy/handed.blood), of a program that waits.
    run = ("docker run -d --name intentic-sandbox-{0} --label dev.intentic.sandbox={0} --label dev.intentic.kind=sandbox "
           "{1} tiny /bin/busybox sleep 100000")
    handed = "--device-cgroup-rule='c 13:* rw' --cap-drop=MKNOD -v /run/intentic/input/box:/dev/input:ro"
    # The kernel numbers what is plugged in, and a keyboard is on the main board.
    pads = "grep -l 'Test Pad' /sys/class/input/event*/device/name | sed 's|.*/\\(event[0-9]*\\)/.*|\\1|'"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        started(vm)
        vm.until("os services | grep -q '\"name\":\"engine\",\"state\":\"up\"'", 40)
        container(vm)
        vm.run(f"rm -rf /var/tmp/p; mkdir -p /var/tmp/p; cd /var/tmp/p; wget -q {served()}/tools/pad; chmod +x pad; docker rm -f intentic-sandbox-box intentic-sandbox-other 2> /dev/null; true")
        vm.until("grep -q '\"guarded\":true' /run/intentic-os/input-guard.json", 20)
        assert vm.run("test -c /dev/input/event0 && ls /run/intentic/input && stat -f -c %T /run/intentic/input").split()[-1] == "tmpfs"
        # Allowed while it is there, and created anew with what it was allowed, as `ic` does it.
        vm.run(run.format("box", ""))
        vm.run(owner("ic os devices allow box --controllers") + " 2>&1")
        vm.run("docker rm -f intentic-sandbox-box")
        vm.run("mkfifo /var/tmp/p/hand; (sleep 100000 > /var/tmp/p/hand &); (/var/tmp/p/pad < /var/tmp/p/hand > /dev/null 2>&1 &)")
        vm.until(f"test -n \"$({pads})\"", 10)
        pad = vm.run(pads)
        vm.until(f"test -c /run/intentic/input/box/{pad}", 10)
        vm.run(run.format("box", handed))
        vm.run(run.format("other", ""))
        # Every device exposed to the player belongs to the test pad.
        inside = "docker exec -u 1000:1000 intentic-sandbox-box /bin/busybox"
        nodes = vm.run(f"{inside} ls /dev/input").split()
        assert pad in nodes, nodes
        for node in nodes:
            assert vm.run(f"cat /sys/class/input/{node}/device/name") == "Test Pad", node
        vm.run("docker exec intentic-sandbox-other /bin/busybox test ! -e /dev/input/" + pad)
        vm.run(f"({inside} timeout 60 /bin/busybox head -c 24 /dev/input/{pad} > /var/tmp/p/read 2>/var/tmp/p/errors &)")
        vm.until("echo a > /var/tmp/p/hand; test $(stat -c %s /var/tmp/p/read) = 24", 20, 0.5)
        # input_event ends with type EV_KEY, code BTN_SOUTH, value 1 (little endian).
        assert vm.run("tail -c 8 /var/tmp/p/read | od -An -tx1").split() == "01 00 30 01 01 00 00 00".split()
        vm.run(owner("ic os devices deny box --controllers") + " 2>&1")
        vm.until(f"{inside} test ! -e /dev/input/{pad}", 10)
        vm.run(owner("ic os devices allow box --controllers") + " 2>&1")
        vm.until(f"{inside} test -c /dev/input/{pad}", 10)
        # Unplugging removes the device even while permission remains.
        vm.run("echo q > /var/tmp/p/hand")
        vm.until(f"! test -e /run/intentic/input/box/{pad}", 10)
        vm.run(owner("ic os devices deny box --controllers") + " 2>&1; docker rm -f intentic-sandbox-box intentic-sandbox-other")
        off(vm)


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
        # Nor by a file that stands for one, which a container can make in a folder it was given: the disks in there are its own, with or without it.
        disk = vm.run("cat /sys/class/block/nvme0n1/dev").replace(":", " ")
        vm.run(f"rm -rf /var/lib/shared/disk; docker run --rm -v /var/lib/shared:/shared tiny /bin/busybox mknod /shared/disk b {disk}")
        disks = [vm.run(f"docker run --rm --runtime kata {given} tiny /bin/busybox cat /proc/partitions 2>&1", 240, check=False) for given in ("", "-v /var/lib/shared/disk:/dev/given")]
        note("the disks in a microVM, and with a file for ours", " | ".join(" ".join(d.split()) for d in disks))
        assert "major" in disks[0] and (disks[1] == disks[0] or "major" not in disks[1]), disks
        vm.run("rm /var/lib/shared/disk")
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
        off(vm)


def screen(vm, terminal=1):
    """What a terminal shows, the first one unless told."""
    return re.sub(r" +\n", "\n", vm.run(f"fold -w $(( $(od -An -tu1 -j1 -N1 /dev/vcsa{terminal}) )) /dev/vcs{terminal}") + "\n")


def shows(vm, pattern, timeout=30, terminal=1):
    until = time.time() + timeout
    while not re.search(pattern, screen(vm, terminal)):
        if time.time() > until:
            raise TimeoutError(f"no {pattern!r} on the screen:\n{screen(vm, terminal)}")
        time.sleep(0.1)
    # A terminal can have its text while the screen still has the session's last picture, or nothing. So each of its lines has to
    # be there, in its place, and no other one but the cursor's.
    while terminal != 1:
        lines = written_out(vm, terminal).split("\n")
        there = {n for n, line in enumerate(lines) if line[:20].strip()}
        seen = lit(vm, len(lines))
        if there and there <= seen and len(seen - there) <= 1:
            return
        if time.time() > until:
            picture(vm, "unseen")
            raise TimeoutError(f"{pattern!r} is in the terminal, and not on the screen")
        time.sleep(0.2)


def english(vm):
    """Past the installer's first question, the language, as whoever reads English passes it."""
    shows(vm, "Language:")
    vm.type("\n")
    shows(vm, "Number:")


def written_out(vm, terminal=1):
    """What a terminal shows, with the letters that English does without."""
    rows, columns = vm.run(f"od -An -tu1 -N2 /dev/vcsa{terminal}").split()
    said = base64.b64decode(vm.run(f"base64 -w0 /dev/vcsu{terminal}")).decode("utf-32-le")
    return "\n".join(said[row * int(columns) :][: int(columns)].rstrip() for row in range(int(rows)))


def reads(vm, *texts, timeout=30, terminal=1):
    """Until each of these is on a terminal, whichever way its lines are broken."""
    until = time.time() + timeout
    while missing := [text for text in texts if text not in " ".join(written_out(vm, terminal).split())]:
        if time.time() > until:
            raise TimeoutError(f"no {missing} on the screen:\n{written_out(vm, terminal)}")
        time.sleep(0.1)


CAPITALS = "CBDEFGHIJKLNRTUV"


def key_of(data):
    """10 bytes as a recovery key, five groups of four letters and a check, as base/disk/recovery_key.blood makes one."""
    def times(a, b):
        r = 0
        for _ in range(4):
            r ^= a if b & 1 else 0
            b, a = b >> 1, a << 1
            a ^= 0x13 if a & 16 else 0
        return r
    groups = []
    for g in range(5):
        four = [data[2 * g] >> 4, data[2 * g] & 15, data[2 * g + 1] >> 4, data[2 * g + 1] & 15]
        check = g + 1
        for weight, value in zip((2, 4, 8, 3), four):
            check ^= times(weight, value)
        groups.append("".join(CAPITALS[v] for v in [*four, check]))
    return "-".join(groups)


def key_shown(vm, key, timeout=30, terminal=1):
    """Until the key's screen has it: each group after its number, beside a code for a phone."""
    groups = key.split("-")
    shows(vm, rf"(?s)1   {groups[0]}\b.*{len(groups)}   {groups[-1]}\b", timeout, terminal)
    seen = written_out(vm, terminal)
    assert all(f"{n}   {group}" in seen for n, group in enumerate(groups, 1)) and "▀" in seen, seen


def key_gone(vm, key, terminal=1):
    return not any(group in screen(vm, terminal) for group in key.split("-"))


def keeps(vm, key, terminal=1, wrong=True):
    """Says at the key's screen that it is kept: Enter takes the key away and asks for one of its groups, which is typed back as
    from the paper. A group typed wrong is told first."""
    vm.press("ret")
    shows(vm, r"Group \d:", 10, terminal)
    n = int(re.search(r"Group (\d):", screen(vm, terminal))[1])
    assert key_gone(vm, key, terminal), screen(vm, terminal)
    group = key.split("-")[n - 1]
    if wrong:
        vm.type(group[:-1] + ("C" if group[-1] != "C" else "B") + "\n")
        reads(vm, f"That is not group {n}.", timeout=10, terminal=terminal)
        vm.press(*["backspace"] * len(group))
    vm.type(group.lower() + "\n")
    reads(vm, "Kept. This PC does not ask again.", timeout=10, terminal=terminal)


def test_language():
    """The installer asks for the language first, and all that has no app behind it speaks it: the installer, a disk that wants
    its key, the recovery menu, the pairing. Another one set later holds from the next word on."""
    folder = work / "language"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    disk = blank(folder / "disk.img", 24)
    main = ("main", disk, "nvme")
    with VM(folder, [("~stick", images / "one" / "disk.img", "usb"), main]) as vm:
        vm.ready()
        reads(vm, "1 English", "2 Deutsch", "3 Español", "4 Français", "5 Polski", "Language:")
        picture(vm, "asked")
        vm.type("5\n")
        reads(vm, "Na którym dysku go zainstalować?", "Numer:")
        picture(vm, "polish")
        assert vm.run("cat /run/os/language; echo; os language").split() == ["pl"] * 2
        vm.type("1\n")
        reads(vm, "zostanie wymazane. Wpisz ERASE")
        vm.type("ERASE\n")
        reads(vm, "Zeskanuj kod telefonem", "Bez klucza nikt nie otworzy twoich plików", timeout=90)
        reads(vm, "Gotowe. Wyjmij pendrive.", "Enter Mam go", "Esc Nie teraz", timeout=300)
        print("    " + written_out(vm).strip().replace("\n", "\n    "))
        picture(vm, "installed")
        recovery = vm.os("recovery-key")["RecoveryKey"]["key"]
        key_shown(vm, recovery)
        vm.press("ret")
        reads(vm, "Wpisz grupę", timeout=10)
        picture(vm, "asked back")
        vm.press("esc")
        key_shown(vm, recovery, 10)
        vm.press("esc")
        reads(vm, "połącz ten komputer ze swoim kontem Intentic", "wybierz „Nowy sandbox”", timeout=60)
        picture(vm, "pairing")
        off(vm)
    # Without the chip it is locked, and there is only what the boot partition says.
    with VM(folder, [main], chip=False) as vm:
        vm.ready()
        vm.until("test -e /run/os/locked", 30)
        reads(vm, "Ten komputer nie może sam odblokować dysku", "To 5 grup po 5 liter.", "Klucz odzyskiwania:")
        # A group typed wrong is told as soon as it is whole, and by its number.
        first = recovery.split("-")[0]
        vm.type(first[:-1] + ("C" if first[-1] != "C" else "B"))
        reads(vm, "Grupa 1 się nie zgadza.", timeout=10)
        # The screen draws a moment after the terminal has the text.
        time.sleep(1)
        picture(vm, "locked")
        vm.press("esc")
        vm.type(recovery + "\n")
        vm.until("test -d /var/lib/os", 30)
        # Somebody picks another in the app, or at a shell.
        assert "does not speak" in vm.os("language", "xx", check=False)["Refused"]["why"]
        vm.run(owner("ic os language set de"))
        assert json.loads(vm.run(owner("ic os language status --json")))["language"] == "de"
        assert vm.os("recovery") == "Done"
        vm.os("restart")
        vm.restarted()
        vm.until("test -e /run/os/locked", 30)
        reads(vm, "Dieser PC kann sein Laufwerk nicht von selbst entsperren", "Wiederherstellungsschlüssel:")
        vm.type(recovery + "\n")
        reads(vm, "Wiederherstellung von Intentic OS", "1 Wie gewohnt starten", "Nummer:")
        picture(vm, "recovery")
        vm.type("1\n")
        vm.until("test -d /var/lib/os && test -e /run/os/data", 60)
        off(vm)
    disk.unlink()


def test_welcome():
    """At the console, with a keyboard: picks the disk, spells out that it is erased, is given the key, and goes on to pairing."""
    folder = work / "welcome"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    disk = blank(folder / "disk.img", 24)
    with VM(folder, [("~stick", images / "one" / "disk.img", "usb"), ("main", disk, "nvme")]) as vm:
        vm.ready()
        english(vm)
        vm.type("7\n")
        shows(vm, "Number:.*Number:|Number: *7")
        vm.type("1\n")
        shows(vm, "Type ERASE")
        vm.type("yes\n")
        shows(vm, "Nothing was changed")
        vm.type("1\n")
        vm.type("ERASE\n")
        shows(vm, "Take the stick out", 90)
        print("    " + written_out(vm).strip().replace("\n", "\n    "))
        key = vm.os("recovery-key")["RecoveryKey"]["key"]
        key_shown(vm, key)
        picture(vm, "key")
        assert status(vm)["keyKept"] is False
        keeps(vm, key)
        picture(vm, "kept")
        shows(vm, "(?s)Take the stick out.*(code|pair|connect)", 60)
        assert key_gone(vm, key) and status(vm)["keyKept"] is True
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
    agent = f"https://github.com/intentic/intentic/releases/latest/download/intentic-machine-linux-{ARCH}.gz"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        started(vm)
        vm.until("grep -q '\"online\":true' /run/os/network.json", 15)
        said = vm.run(owner(f"mkdir -p ~/bin && curl -fsSL {agent} | gunzip > ~/bin/agent && chmod 755 ~/bin/agent && ~/bin/agent --version") + " 2>&1", 180)
        note("the machine's agent", said.split("\n")[-1])
        entry = "/var/home/intentic/.config/autostart/note.desktop"
        vm.run(owner(f"printf \"[Desktop Entry]\\nType=Application\\nExec=/usr/bin/sleep 4711\\n\" > {entry}"))
        vm.until("ps -o user,args | grep -q '^intentic .*[s]leep 4711'", 10)
        first = vm.run("pgrep -f '[s]leep 4711'")
        assert vm.run(f"cat /proc/{first}/cgroup") == "0::/os/programs/note"
        # Nothing of the base's own that is open goes along, like its watch over that folder.
        assert vm.run(f"ls /proc/{first}/fd").split() == ["0", "1", "2"], vm.run(f"ls -l /proc/{first}/fd")
        vm.run("pkill -9 -f '[s]leep 4711'")
        vm.until(f"p=$(pgrep -f '[s]leep 4711') && [ $p != {first} ]", 20)
        # One that ended badly waits a while, and not when its file is written again: that is how an updated agent is started.
        text, last = vm.run(f"cat {entry} | base64 -w0"), vm.run("pgrep -f '[s]leep 4711'")
        vm.run("pkill -9 -f '[s]leep 4711'; sleep 1; ! pgrep -f '[s]leep 4711'")
        vm.run(owner(f"echo {text} | base64 -d > {entry}"))
        vm.until(f"p=$(pgrep -f '[s]leep 4711') && [ $p != {last} ]", 2)
        vm.run(f"rm {entry}")
        vm.until("! pgrep -f '[s]leep 4711'", 10)
        vm.until("! test -e /sys/fs/cgroup/os/programs/note", 5)
        off(vm)


def usage(vm, minutes, *words):
    """What the system says used it in the last minutes, one step of it unless more are asked for."""
    return json.loads(vm.run(owner(f"ic os telemetry show --since $(( $(date +%s)000 - {round(minutes * 60000)} )) {' '.join(words)} --json 2> /dev/null")))


def part(step, name):
    return next((p for p in step["parts"] if p["part"] == name), {"cpuMs": 0, "memory": 0})


def minute_over(vm):
    """Waits until the system has written down another minute."""
    rows = "cat /run/os/telemetry/minute /var/lib/os/telemetry/minute-* 2> /dev/null | wc -l"
    before = int(vm.run(rows))
    vm.until(f"[ $({rows}) -gt {before} ]", 75, 0.2)


# What a packet adds to the file in it: 40 bytes of addresses and counting for each 1460.
FRAMED = 1500 / 1460


def test_usage():
    """What one part uses is found there, nearly everything is accounted for, and nothing is written down that is the owner's."""
    folder = work / "stick"
    big = images / "feed" / "usage.bin"
    big.parent.mkdir(exist_ok=True)
    big.write_bytes(os.urandom(1 << 20) * 200)
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        started(vm)
        served()
        vm.until("grep -q '\"online\":true' /run/os/network.json", 15)
        vm.until("os services | grep -q '\"name\":\"engine\",\"state\":\"up\"'", 40)
        minute_over(vm)
        # Something of the owner's own that starts with the machine: it computes, writes and fetches, then waits.
        at = "/var/home/intentic"
        script = ("t=$(cut -d\\  -f1 /proc/uptime); while [ $(cut -d. -f1 /proc/uptime) -lt $((${t%%.*} + 20)) ]; do i=0; while [ $i -lt 20000 ]; do i=$((i+1)); done; done; "
                  f"dd if=/dev/zero of={at}/secret-file bs=1M count=300 conv=fsync; "
                  "curl -s -o /dev/null http://10.0.2.2:18780/usage.bin; touch /tmp/used; sleep 4711")
        vm.run(f"echo '{base64.b64encode(script.encode()).decode()}' | base64 -d > {at}/secret-name.sh")
        vm.run(owner(f"mkdir -p {at}/.config/autostart; printf \"[Desktop Entry]\nType=Application\nExec=/usr/bin/busybox sh {at}/secret-name.sh\n\" > {at}/.config/autostart/secret-name.desktop"))
        group = "/sys/fs/cgroup/os/programs/secret-name"
        vm.until("test -e /tmp/used", 120, 0.5)
        spent = int(vm.run(f"awk '/^usage_usec/ {{ print $2 }}' {group}/cpu.stat")) / 1000
        minute_over(vm)
        said = usage(vm, 4, "--names")
        (work / "usage.json").write_text(json.dumps(said, indent=1))
        step = said["steps"][0]
        ours, machine = part(step, "programs/another"), step["machine"]
        for name, found, expected in (("processor time, ms", ours["cpuMs"], spent), ("written, MB", ours.get("written", 0) / 1e6, 300 * 1.048576), ("received, MB", ours.get("received", 0) / 1e6, 200 * 1.048576 * FRAMED)):
            note(f"{name}: used {expected:.0f}, found", f"{found:.0f}")
            assert abs(found - expected) < expected * 0.05, (name, found, expected)
        # Whoever fetched it, all of it is in some part.
        fetched = sum(p.get("received", 0) for p in step["parts"])
        note("of what the machine received in some part", f"{fetched / machine['received'] * 100:.1f} %")
        assert abs(fetched - machine["received"]) < machine["received"] * 0.05, (fetched, machine["received"])
        unexplained = part(step, "unexplained")
        note("of the machine's processor time in no part", f"{unexplained['cpuMs'] / machine['cpuMs'] * 100:.1f} %")
        note("of the machine's memory in no part", f"{unexplained['memory'] / machine['memory'] * 100:.1f} %")
        for what, of in (("cpuMs", machine["cpuMs"]), ("memory", machine["memory"])):
            # The parts add up to the machine, but for what is rounded.
            assert abs(sum(p[what] for p in step["parts"]) - of) < of * 0.01, (what, step)
            assert abs(unexplained[what]) < of * 0.05, (what, unexplained, of)
        # Work like this may have it take a closer look (base/telemetry/capture.blood): over a second of its own, and rare.
        cost, looked = part(step, "telemetry"), [one["why"] for one in said["captures"]]
        note("the telemetry itself", f"{cost['cpuMs'] / step['seconds'] / 10:.2f} % of a processor, {cost['memory'] / 1e6:.0f} MB, closer looks: {looked}")
        assert cost["cpuMs"] / step["seconds"] / 10 < 1 + 2 * len(looked) and cost["memory"] < 40e6, (cost, looked)
        # Its own program, which is the image's, goes by its name, and what it was told to do is nowhere.
        assert any(p["part"] == "programs/another" and p["program"] == "busybox" for p in said["programs"]), said["programs"]
        vm.run(f"rm {at}/.config/autostart/secret-name.desktop {at}/secret-*")

        # Somebody takes all the memory there is. One of these gives up at 2 GB, for which the machine still finds room.
        eater = "/var/home/intentic/.config/autostart/secret-eater.desktop"
        vm.run(owner(f"printf \"[Desktop Entry]\nType=Application\nExec=/usr/bin/busybox sh -c \\\"{' & '.join(['cat /dev/zero | tail'] * 3)}\\\"\n\" > {eater}"))
        vm.until("ls /var/lib/os/telemetry | grep -q '^capture-.*-memory'", 90, 0.5)
        vm.run(f"rm -f {eater}; pkill tail; true")
        time.sleep(1)
        taken = usage(vm, 5)["captures"]
        assert taken and taken[-1]["why"] == "memory", taken
        text = vm.run(owner(f"ic os telemetry capture {taken[-1]['at']}"))
        (work / "capture.txt").write_text(text)
        print("    " + "\n    ".join(text.split("\n")[:60]))
        assert "programs/another" in text, text

        # And one that somebody asks for.
        vm.run(owner("ic os telemetry capture") + " 2>&1")
        vm.until("ls /var/lib/os/telemetry | grep -q '^capture-.*-asked$'", 45, 0.5)
        text = vm.run("cat /var/lib/os/telemetry/capture-*-asked")
        (work / "asked.txt").write_text(text)
        assert "because somebody asked for it" in text and "WHERE THE PROCESSORS WERE" in text, text

        vm.run("sync")
        kept = vm.run("cat /var/lib/os/telemetry/* /run/os/telemetry/* | grep -c secret || true")
        assert kept == "0", vm.run("grep -o '.\\{40\\}secret.\\{20\\}' -r /var/lib/os/telemetry /run/os/telemetry | head")
        vm.run(owner("ic os telemetry set off") + " 2>&1")
        vm.until("[ -z \"$(ls /var/lib/os/telemetry /run/os/telemetry | grep -E 'full|minute|capture')\" ]", 80, 0.5)
        said = usage(vm, 5)
        assert said["telemetry"] == "off" and said["steps"] == [], said
        vm.run(owner("ic os telemetry set local") + " 2>&1")
        off(vm)
    big.unlink()


# What each part may take of a machine nobody uses, by image: `limits.json`, written by `LIMITS=write system.py … limits`.
# `work` is processor time a minute, told in the time a fixed piece of work takes on the same processors just then, so that a
# slow or busy host does not look like a system that does more. `memory` is in MB, `wakes` how often a second any program runs.
# No two runs are the same, so each is worth the most it had in any: `LIMITS=write` begins anew, and `LIMITS=more` adds a run.
LIMITS = pathlib.Path(__file__).parent / "limits.json"
OVER = {"work": 1.6, "memory": 1.25, "wakes": 1.6}
# What nobody notices, whatever the part had before: 0.3 % of a processor, 8 MB, and 10 turns a second.
UNNOTICED = {"work": 0.1, "memory": 8, "wakes": 10}


def yardstick(vm):
    """The processor time, in ms, of a loop that is always the same."""
    said = vm.run("busybox sh -c 'i=0; while [ $i -lt 1000000 ]; do i=$((i+1)); done; times' | tail -n 2 | head -n 1; true")
    minutes, seconds = re.match(r"(\d+)m([\d.]+)s", said).groups()
    return (int(minutes) * 60 + float(seconds)) * 1000


def over_limits(used, limits):
    """The parts that take more than they may, in words."""
    found = []
    for part in sorted(used):
        for what, value in used[part].items():
            had = limits.get(part, {}).get(what, 0)
            most = max(had * OVER[what], had + UNNOTICED[what])
            if value > most:
                found.append(f"{part}: {what} {value:g}, was {had:g} and may be {most:.3g}")
    return found


# What a part's memory is made of, then each of its processes: the second after the system's start it began at, its own MB, and what it is.
HELD = r"""cd /sys/fs/cgroup/os/%s && awk '/^(anon|shmem|kernel) / { printf "%%s %%d MB  ", $1, $2 / 1000000 } END { print "" }' memory.stat
for p in $(find . -name cgroup.procs -exec cat {} +); do
  [ -e /proc/$p ] && echo "$(sed 's/.*) //' /proc/$p/stat | awk '{ print int($20 / 100) }') s, $(awk '/^Pss_(Anon|Shmem):/ { kb += $2 } END { print int(kb * 1.024 / 1000) }' /proc/$p/smaps_rollup) MB, $(tr '\0' ' ' < /proc/$p/cmdline | cut -c1-140)"
done 2> /dev/null | sort -n"""


def held_by(vm, part):
    """Which processes have a part's memory. Told each time, as what had too much in one run may not in the next: a release was
    stopped by 134 MB in the app that nobody could name afterwards (2026-12-30)."""
    for line in vm.run(HELD % part, check=False).splitlines():
        print(f"    {part}, {line}", flush=True)


def at_rest(image):
    """What each part takes in a minute, once the machine has been left alone for a while."""
    folder = work / ("desktop" if image == "desktop" else "stick")
    disk = [("main", folder / "disk.img", "nvme")]
    # No sandbox of its own meanwhile, whose image is 2 GB and fetched for as long as it is not there.
    with VM(folder, disk) as vm:
        started(vm)
        vm.run("mkdir -p /etc/intentic; echo '{\"ownSandbox\": false}' > /etc/intentic/os.json")
        off(vm)
        vm.ended()
    with VM(folder, disk) as vm:
        started(vm)
        if image == "desktop":
            drawn(vm)
        vm.until("os services | grep -q '\"name\":\"engine\",\"state\":\"up\"'", 40)
        worked(vm)
        # A server nobody has connected fetches the sandbox's image ahead, which is 2 GB. Without it this is a machine at rest.
        if image != "desktop":
            vm.run("for i in $(seq 30); do pkill -f '[i]mage prefetch' && break; sleep 1; done; pkill -f '[d]ocker.* pull'; true", 60)
        before = yardstick(vm)
        # The first minutes are the start's own.
        time.sleep(150)
        minute_over(vm)
        # Steps of two minutes are the finest that divide the kernel's work.
        for _ in range(6):
            minute_over(vm)
        steps = usage(vm, 6, "--steps 3")["steps"]
        # What reads ahead has ended by now. The kernel's notes on the files it read are left, which are given back like the
        # files are, and there were 3 to 15 MB of them on the same disk: it is held to what is not given back.
        noted = int(vm.run("awk '$1 == \"slab_reclaimable\" { print $2 }' /sys/fs/cgroup/os/ahead/memory.stat")) if image == "desktop" else 0
        fetched = sum(s["machine"].get("received", 0) for s in steps)
        # The desktop received 10 MB in one run, most likely what its browser fetches for itself. An image would be far more.
        assert fetched < 50e6, f"{image} is not at rest: it received {fetched / 1e6:.0f} MB meanwhile"
        loop = (before + yardstick(vm)) / 2
        for held in ("session/app", "session/browser") if image == "desktop" else ():
            held_by(vm, held)
        vm.run("rm /etc/intentic/os.json")
        off(vm)
        vm.ended()
    # The busiest step is left out: something that comes once in a while is not what a machine at rest costs.
    def typical(values):
        return sum(sorted(values)[:-1]) / (len(values) - 1)
    # `test` is the way in that a published image does not have. What interrupts take in a virtual machine, and what is in no
    # part, depends on what else its host does: how often it wakes stands for the first, and the `usage` test has the second.
    names = {p["part"] for s in steps for p in s["parts"]} - {"test", "kernel/interrupts", "unexplained"}
    busy = {name: typical([part(s, name)["cpuMs"] / s["seconds"] * 60 for s in steps]) / loop for name in names}
    # Without the files kept in memory, which are whoever's that read them first.
    memory = {name: typical([part(s, name)["memory"] - part(s, name).get("cache", 0) for s in steps]) / 1e6 for name in names - {"kernel/files"}}
    if "ahead" in memory:
        memory["ahead"] = max(0, memory["ahead"] - noted / 1e6)
    used = {name: {"work": round(busy[name], 4), "memory": round(memory[name], 1)} for name in names if not name.startswith("kernel")}
    # The kernel's work goes from one of its parts to another with how quick the host's disk is.
    used["the kernel"] = {"work": round(sum(ms for name, ms in busy.items() if name.startswith("kernel")), 4),
                          "memory": round(sum(mb for name, mb in memory.items() if name.startswith("kernel")), 1)}
    used["the machine"] = {"work": round(sum(busy.values()), 4), "wakes": round(typical([s["machine"]["wakes"] / s["seconds"] for s in steps]), 1)}
    note(f"{image}, a loop of the yardstick, ms", f"{loop:.0f}")
    return used


def test_limits():
    """No part takes more of a machine at rest than it did: `limits.json` says what that was."""
    known = json.loads(LIMITS.read_text()) if LIMITS.exists() else {}
    there = [image for image, folder in (("one", "stick"), ("desktop", "desktop")) if (work / folder / "disk.img").exists()]
    over = []
    # At the same time: two machines at rest leave each other alone.
    with concurrent.futures.ThreadPoolExecutor() as at_once:
        for image, used in zip(there, at_once.map(at_rest, there)):
            for name in sorted(used, key=lambda n: -used[n].get("work", 0)):
                note(f"{image} at rest, {name}", ", ".join(f"{what} {value:g}" for what, value in used[name].items()))
            if os.environ.get("LIMITS") in ("write", "more"):
                before = known.get(image, {}) if os.environ["LIMITS"] == "more" else {}
                known[image] = {name: {what: max(each.get(name, {}).get(what, 0) for each in (used, before)) for what in used.get(name) or before[name]}
                                for name in sorted({*used, *before})}
                LIMITS.write_text(json.dumps(known, indent=4) + "\n")
            over += [f"{image}, {each}" for each in over_limits(used, known[image])]
            # Twice the work is found, or this test is worth nothing.
            busiest = max((name for name in used if "work" in used[name]), key=lambda name: used[name]["work"])
            assert over_limits({busiest: {"work": known[image][busiest]["work"] * 2}}, known[image]), (busiest, used[busiest])
    assert not over, "\n    ".join(["more than it was", *over])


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
        shows(vm, "Language:")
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
        vm.qmp("device_del", id="dev-stick")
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
    # The stick was left in, and the firmware prefers it. It erases nothing again and starts what it installed, and the sandbox comes
    # back.
    with VM(folder, disks, memory=5120) as vm:
        vm.ready()
        reads(vm, "The PC starts it in 15 seconds.")
        vm.restarted(90)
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
    """A desktop's stick with choices and no key: installed with nobody there, in the language it says, and nobody who signs in is
    given a sandbox."""
    folder = work / "choices"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    choices = folder / "intentic-install.json"
    choices.write_text(json.dumps({"unattended": True, "ownSandbox": False, "language": "fr"}))
    stick = stick_with(folder, choices, image="desktop")
    disk = blank(folder / "disk.img", 24)
    with VM(folder, [("~stick", stick, "usb"), ("main", disk, "nvme")]) as vm:
        vm.ready()
        reads(vm, "Terminé. Retirez la clé USB.", timeout=300)
        vm.until("test -e /var/lib/intentic-os/own-sandbox.json", 30)
        # The session is told it, and with it the app and its browser.
        vm.until("tr '\\0' '\\n' < /proc/$(pgrep -x sway)/environ | grep -qx LANGUAGE=fr:en", 60)
        assert vm.run("cat /var/lib/os/language") == "fr"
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


def confirm_key(vm):
    """What the owner of a PC with Secure Boot on does once, by keyboard: ../../../docs/guide/intentic-os.md says the same."""
    at = 0
    for shown, *keys in (
        ("Security Violation", "ret"),
        ("any key to perform MOK management", "ret"),
        ("Enroll key from disk", "down", "ret"),
        ("INTENTIC", "ret"),
        ("intentic-key.cer", "down", "ret"),
        ("View key 0", "down", "ret"),
        ("Enroll the key", "down", "ret"),
        ("Reboot", "ret"),
    ):
        at = vm.console.wait(shown.encode(), 40, at)[0].end()
        time.sleep(0.5)
        picture(vm, f"key-{shown.split()[0].lower()}")
        if shown == "Reboot":
            # It is seen starting again, so what counts the starts has to look before the key is down.
            threading.Timer(0.5, vm.press, keys).start()
            return vm.restarted()
        vm.press(*keys)


def checks_starts(vm):
    """Whether the firmware checks what it starts."""
    return vm.run("od -An -tu1 /sys/firmware/efi/efivars/SecureBoot-8be4df61-93ca-11d2-aa0d-00e098032b8c").split()[-1] == "1"


def secure_boot(folder, on):
    """What its owner does in the firmware's settings."""
    subprocess.run([os.environ["VIRT_FW_VARS"], "--inplace", folder / "vars.fd", "--set-true" if on else "--set-false", "SecureBootEnable"], check=True, capture_output=True)


def boot_files(vm):
    """What is on the disk's boot partition, and which of it the firmware's menu names, first the one it starts."""
    files = vm.run("mkdir -p /tmp/esp; mount -t vfat -o ro /dev/nvme0n1p1 /tmp/esp; cd /tmp/esp; find . -type f | sort; cd /; umount /tmp/esp").split()
    order = vm.run("cd /sys/firmware/efi/efivars; tail -c +5 BootOrder-* | od -An -v -tx2 -w2 | tr -d ' ' | tr a-f A-F").split()
    named = [vm.run(f"tr -d '\\0' < /sys/firmware/efi/efivars/Boot{n}-8be4df61-93ca-11d2-aa0d-00e098032b8c | grep -aoi 'EFI.intentic.*efi' || true") for n in order]
    return [f[2:] for f in files], [n.replace("\\", "/") for n in named if n]


PLACES = [f"EFI/{place}/{file}" for place in ("BOOT", "intentic/a", "intentic/recovery") for file in ("BOOTX64.EFI" if place == "BOOT" else "shimx64.efi", "grubx64.efi", "mmx64.efi")]


def test_signed():
    """On a PC with Secure Boot on, as it comes from the shop, the owner confirms our key once. The stick, the disk and the next version start from then on, and nothing that was changed."""
    folder = work / "signed"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    stick, disk, locked = images / "one" / "disk.img", blank(folder / "disk.img", 24), images / "tools" / "locked.fd"
    with VM(folder, [("~stick", stick, "usb"), ("main", disk, "nvme")], vars_from=locked) as vm:
        confirm_key(vm)
        assert checks_starts(vm), "the firmware does not check what it starts"
        install(vm, "/dev/nvme0n1")
        vm.until("! test -e /run/os/installing", 60)
        assert not vm.run("cat /run/os/install-failed 2> /dev/null || true"), say(vm)
        vm.os("off")
        vm.ended()
    with VM(folder, [("main", disk, "nvme")]) as vm:
        note("disk to a shell, with Secure Boot", started(vm))
        s = status(vm)
        assert checks_starts(vm) and s["secureBoot"] and s["guard"] == "chip", s
        files, menu = boot_files(vm)
        assert {f for f in files if f.lower().endswith(".efi")} == set(PLACES) and "intentic-key.cer" in files, files
        assert menu == ["EFI/intentic/a/shimx64.efi", "EFI/intentic/recovery/shimx64.efi"], menu
        # It would stop at a blue screen nobody is there to see.
        fetch(vm, "unsigned")
        said = vm.os("stage", "/var/tmp/r", timeout=60, check=False)
        assert "not signed for Secure Boot" in said["Refused"]["why"], said
        fetch(vm, "two")
        assert vm.os("stage", "/var/tmp/r", timeout=60, check=False) == "Done"
        vm.os("restart")
        vm.restarted()
        vm.until("test -d /var/lib/os", 20)
        assert version(vm) == "2099.12.2.0" and checks_starts(vm)
        vm.until("dmesg | grep -q 'the new system stays'", 90)
        assert boot_files(vm)[1][0] == "EFI/intentic/b/shimx64.efi"
        # Nor does it go back to one, however it got there.
        fetch(vm, "unsigned")
        vm.run("mount -t vfat /dev/nvme0n1p1 /tmp/esp; cp /var/tmp/r/kernel.efi /tmp/esp/EFI/intentic/a/grubx64.efi; umount /tmp/esp")
        said = vm.os("back", check=False)
        assert "not signed for Secure Boot" in said["Refused"]["why"], said
        off(vm)
    # A firmware that lost its settings knows our key no more. The disk has it too, and the chip opens the disk as before.
    (folder / "vars.fd").unlink()
    with VM(folder, [("main", disk, "nvme")], vars_from=locked) as vm:
        confirm_key(vm)
        vm.until("test -d /var/lib/os", 20)
        assert version(vm) == "2099.12.2.0" and checks_starts(vm) and not vm.run("ls /run/os/locked 2> /dev/null || true")
        off(vm)
    # Turned off it changes nothing, and turned on again nobody is asked anything.
    for on in False, True:
        secure_boot(folder, on)
        with VM(folder, [("main", disk, "nvme")]) as vm:
            started(vm)
            assert checks_starts(vm) == on and status(vm)["secureBoot"] == on
            off(vm)
    # One byte of the kernel on the stick, on a PC that knows our key and starts the stick as it was.
    changed = folder / "changed.img"
    shutil.copy(stick, changed)
    kernel = bytearray((images / "one" / "stick.efi").read_bytes())
    kernel[8 << 20] ^= 1
    (folder / "changed.efi").write_bytes(kernel)
    subprocess.run(["mcopy", "-o", "-i", f"{changed}@@1M", folder / "changed.efi", "::/EFI/BOOT/grubx64.efi"], check=True, env={**os.environ, "MTOOLS_SKIP_CHECK": "1"})
    for image, starts in (stick, True), (changed, False):
        with VM(folder, [("~stick", image, "usb")]) as vm:
            if starts:
                vm.ready()
                assert checks_starts(vm)
                continue
            vm.console.wait(rb"Security Violation", 40)
            time.sleep(3)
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
        for file in "kernel.efi", "shimx64.efi":
            shutil.copy(images / "one" / file, work / "proof" / file)
        off(vm)


def picture(vm, name):
    """The screen as a picture, among this machine's files."""
    vm.qmp("screendump", filename=inside(vm.folder / f"{name}.png"), format="png")


def colours(vm):
    """How many there are on the screen: none is black, text a handful, and the app's own background hundreds."""
    vm.qmp("screendump", filename=inside(vm.folder / "drawn.ppm"), format="ppm")
    seen = (vm.folder / "drawn.ppm").read_bytes()
    return len({seen[i : i + 3] for i in range(15, len(seen) - 3, 291)})


def lit(vm, rows=0):
    """The lines of text there are at the screen's left edge, of a terminal with so many rows, or of letters 16 dots high. What
    QEMU and the firmware show before that is in its middle."""
    vm.qmp("screendump", filename=inside(vm.folder / "drawn.ppm"), format="ppm")
    size, _, dots = (vm.folder / "drawn.ppm").read_bytes().removeprefix(b"P6\n").partition(b"\n255\n")
    wide, high = map(int, size.split())
    across = wide * 3
    tall = high // rows if rows else 16
    tops = range(0, len(dots) - tall * across + 1, tall * across)
    return {n for n, line in enumerate(tops) if any(any(dots[at : at + 480]) for at in range(line, line + tall * across, across))}


def written(vm):
    return len(lit(vm))


def drawn(vm, timeout=90):
    """Until the app's own background is on the screen, by its many colours. No picture is taken before the app has a window,
    and then one a second, as plain bytes: while QEMU makes one, the machine's chip and its screen wait. With ten a second
    from the start on, a session that takes 4 s took 16. A picture the processor was still drawing when it was sent stays as it
    was until something on it changes, which on a locked screen nothing does: so sway draws all of it again."""
    until = time.time() + timeout
    vm.until(f"{SWAY} -t get_tree 2> /dev/null | grep -q '\"name\": \"Intentic Browser\"'", timeout, 0.1)
    since = time.time()
    while colours(vm) <= 600:
        if time.time() > since + 5:
            vm.run(f"{SWAY} reload", check=False)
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
    ("display brightness --json", r'^\{"panel":null,"percent":null\}'),
    ("bluetooth status --json", r'"adapter":false'),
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
        english(vm)
        vm.until("test -e /run/os/devices", 60)
        picture(vm, "install")
        # Whoever is asked for a disk takes a moment to answer, and the session's programs are read meanwhile.
        time.sleep(4)
        vm.type("1\n")
        shows(vm, "Type ERASE")
        began = time.time()
        vm.type("ERASE\n")
        shows(vm, "This PC's recovery key|Recovery key of", 60)
        note("desktop, install to a usable machine", time.time() - began)
        # Promised before the copy is done: the app asks as it starts, and fetches the sandbox's image from then on.
        vm.until("test -e /var/lib/intentic-os/own-sandbox.json", 5)
        assert vm.run("test -e /run/os/installing && echo copying"), "promised only once the copy was done"
        # While the system is copied, the keys do nothing: the session would take the screen, and the key with it.
        reads(vm, "Leave the stick in while the system is copied.", timeout=30)
        picture(vm, "key while copied")
        vm.press("esc")
        shows(vm, "Take the stick out", 300)
        note("desktop, install to a stick that can come out", time.time() - began)
        assert not vm.run("cat /run/os/install-failed 2> /dev/null || true"), say(vm)
        # The key stays on the screen until its owner says so.
        time.sleep(2)
        key = vm.os("recovery-key")["RecoveryKey"]["key"]
        key_shown(vm, key)
        assert not vm.run("ls /run/user/1000/sway.sock 2> /dev/null || true") and "I have kept it" in screen(vm), screen(vm)
        picture(vm, "key")
        began = time.time()
        keeps(vm, key)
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
            counted(vm, "session", {"sway": "^sway ", "app": "^intentic-desktop", "browser": "browser-engine/intentic-browser", "sound": "^pipewire$", "helpers": "^mako "})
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
            # The disk's recovery key comes up beside the session, where no program of the owner's can look, until it is typed
            # back or left.
            assert json.loads(asked("status --json"))["keyKept"] is True
            vm.run("rm /var/lib/os/recovery-key-kept")
            assert json.loads(asked("status --json"))["keyKept"] is False
            key = vm.os("recovery-key")["RecoveryKey"]["key"]
            said = asked("recovery show --json")
            assert "on this machine's own screen" in said and key not in said, said
            key_shown(vm, key, terminal=2)
            # What the app waits for (key_kept.rs): the note, or this gone.
            assert vm.run(owner("test -e /run/os/screen-aside && echo there")) == "there"
            time.sleep(1)
            picture(vm, "key beside the session")
            assert vm.run("cat /sys/class/tty/tty0/active") == "tty2"
            assert "Permission denied" in vm.run(owner("cat /dev/vcs2") + " 2>&1", check=False)
            # Esc leaves without, and the status says so still.
            vm.press("esc")
            vm.until("grep -qx tty1 /sys/class/tty/tty0/active && ! test -e /run/os/screen-aside", 10)
            assert key_gone(vm, key, 2) and json.loads(asked("status --json"))["keyKept"] is False
            drawn(vm)
            assert "on this machine's own screen" in asked("recovery show --json")
            key_shown(vm, key, terminal=2)
            vm.press("ret")
            shows(vm, r"Group \d:", 10, 2)
            time.sleep(1)
            picture(vm, "key asked back")
            vm.press("esc")
            key_shown(vm, key, 10, 2)
            keeps(vm, key, 2, wrong=False)
            vm.until("test -e /var/lib/os/recovery-key-kept", 10)
            vm.until("grep -qx tty1 /sys/class/tty/tty0/active", 10)
            assert key_gone(vm, key, 2) and json.loads(asked("status --json"))["keyKept"] is True
            drawn(vm)
            # Whoever has the graphics card can read what is on the screen and keep the session's dark, and nobody has it as the
            # terminals switch. A program that is after it does not get it, and the session does.
            vm.run(f"cd /var/tmp && wget -q {served()}/tools/card && chmod 755 card && " + owner("(setsid /var/tmp/card > /var/tmp/card.said 2>&1 &)"))
            vm.until("grep -q wants /var/tmp/card.said", 10)
            # Nor do the keys keep it there that switch terminals or hold what one shows.
            for keys in (), (("ctrl", "alt", "f1"), ("ctrl", "s")), (("scroll_lock",),):
                assert "on this machine's own screen" in asked("recovery show --json")
                key_shown(vm, key, terminal=2)
                for each in keys:
                    person.press(vm, *each)
                time.sleep(1)
                assert vm.run("cat /sys/class/tty/tty0/active") == "tty2"
                vm.press("esc")
                vm.until("grep -qx tty1 /sys/class/tty/tty0/active", 10)
                vm.until(f"""{SWAY} -t get_outputs -r | grep -q '"active": true'""", 10)
            assert vm.run("pkill -x /var/tmp/card && cat /var/tmp/card.said && rm /var/tmp/card*") == "wants it"
            drawn(vm)
            # With a key on its screen the machine stays awake, and with what nobody put away as long as it takes to clear that.
            assert "on this machine's own screen" in asked("recovery show --json")
            assert "a key is on its screen" in vm.run("os sleep 60 2>&1", check=False)
            vm.press("esc")
            vm.until("grep -qx tty1 /sys/class/tty/tty0/active && ! test -e /run/os/screen-aside", 10)
            vm.run("echo > /run/os/screen-aside")
            assert "a key is on its screen" in vm.run("os sleep 60 2>&1", check=False)
            vm.until("grep -qx tty1 /sys/class/tty/tty0/active && ! test -e /run/os/screen-aside", 20)
            drawn(vm)
            # A session that lets go of the screen only long after nobody waits for the key any more has it back all the same.
            vm.run("pkill -STOP /seatd")
            said = asked("recovery show --json")
            assert "could not show it" in said, said
            time.sleep(10)
            assert vm.run("cat /sys/class/tty/tty0/active; pkill -CONT /seatd") == "tty1"
            time.sleep(3)
            assert vm.run("cat /sys/class/tty/tty0/active") == "tty1" and key_gone(vm, key, 2)
            vm.until(f"""{SWAY} -t get_outputs -r | grep -q '"active": true'""", 10)
            drawn(vm)
            assert "on this machine's own screen" in asked("recovery show --json")
            key_shown(vm, key, terminal=2)
            vm.press("esc")
            vm.until("grep -qx tty1 /sys/class/tty/tty0/active", 10)
            drawn(vm)
            # A sandbox is still to come, for whoever signs in first.
            own = json.loads(asked("own-sandbox status --json"))
            assert own["wanted"] and own["of"] is None and re.fullmatch("[0-9a-f-]{36}", own["computer"]["request"]) and own["computer"]["name"], own
            # Locked with a PIN, a wrong one keeps it shut.
            vm.run(owner("echo 4711 | XDG_RUNTIME_DIR=/run/user/1000 ic os lock set-pin"))
            vm.run(f"{sway} exec /usr/lib/os/desktop/screen-lock")
            # Before it covers the screen, what is typed goes to the window below. A wrong PIN is on the disk before it is answered.
            vm.until("test -s /run/user/1000/rest/locked", 60)
            time.sleep(3)
            vm.type("9999\n")
            vm.until("grep -q 'pam_authenticate failed' /var/log/os/session.log", 60)
            vm.run("pgrep -x swaylock")
            vm.type("4711\n")
            vm.until("! pgrep -x swaylock", 20)
            # A website is a tab of that same browser: the image has no other, and no page process may see the machine's.
            page = person.Page()
            opens(vm, page)
            assert "Chrome/" in page.wait("owner", "ready", timeout=60), page.seen
            time.sleep(3)
            picture(vm, "browser")
            assert not vm.run("ls -d /nix/store/*chromium* /nix/store/*firefox* 2> /dev/null || true"), "another browser is in the image"
            apart = "for p in $(pgrep -f '[b]rowser-engine/intentic-browser'); do echo $(readlink /proc/$p/ns/pid) $(awk '/^Seccomp:/ { print $2 }' /proc/$p/status); done | sort -u | grep ."
            # A process that ended meanwhile leaves an empty line.
            assert re.search(r" 2$", vm.run(apart), re.M) and len({line.split()[0] for line in vm.run(apart).splitlines()}) > 1, vm.run(apart)
        except Exception:
            picture(vm, "failed")
            print(vm.run(f"tail -n 40 /var/log/os/session.log /var/log/os/seat.log; {sway} -t get_tree | grep -E 'name|app_id' | head -20; dmesg | tail -20", check=False))
            raise
        vm.os("off")
        vm.ended()


class Past:
    """`ic os past keep` in the owner's session, asked the way the machine's agent asks it."""

    def __init__(self, vm):
        self.vm, self.asked = vm, 0
        vm.run("rm -f /var/tmp/past.*; mkfifo -m 644 /var/tmp/past.ask")
        # Somebody has it open for writing the whole time: with its input it would end.
        vm.run("(sleep 100000 > /var/tmp/past.ask & echo $! > /var/tmp/past.pid) > /dev/null 2>&1 &")
        vm.run(session("(setsid ic os past keep < /var/tmp/past.ask > /var/tmp/past.said 2> /var/tmp/past.why &)"))
        vm.until("grep -q '\"ready\":true' /var/tmp/past.said", 10)

    def ask(self, what, **more):
        """Its answer, and the bytes that came with it."""
        self.asked += 1
        end = self.vm.run("wc -c < /var/tmp/past.said").strip()
        self.vm.run(f"echo '{json.dumps({'id': self.asked, 'do': what, **more})}' > /var/tmp/past.ask")
        read = f"tail -c +{int(end) + 1} /var/tmp/past.said"
        self.vm.until(f"{read} | head -n 1 | grep -aq '\"id\":{self.asked}[,}}]'", 10)
        said = json.loads(self.vm.run(f"{read} | head -n 1"))
        assert "error" not in said, said
        size = said.get("bytes", 0)
        if not size:
            return said, b""
        self.vm.until(f"test $({read} | tail -n +2 | wc -c) -ge {size}", 10)
        return said, base64.b64decode(self.vm.run(f"{read} | tail -n +2 | base64 -w0", 60))

    def becomes(self, why):
        """Until the last thing it has of the screen is that it keeps nothing, and why, or with None that it keeps it again."""
        until = time.time() + 15
        while True:
            said, _ = self.ask("moments")
            last = said["gaps"][-1] if said["gaps"] else {"why": None, "end": 0}
            if (last["why"] == why and "end" not in last) if why else "end" in last:
                return said
            assert time.time() < until, (why, said["gaps"], said["moments"][-3:])
            time.sleep(0.2)


def test_past():
    """On the desktop `desktop` installed: once the owner turns it on, the last five minutes of the screen, and nothing of a
    private window, of a password that can be read or of the lock screen."""
    folder, page = work / "desktop", person.Page()
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        vm.ready()
        # Not `drawn`, which has sway read its settings again: it then forgets where the app told it to put each window.
        vm.until(f"{SWAY} -t get_tree 2> /dev/null | grep -q '\"name\": \"Intentic Browser\"'", 90, 0.1)

        def unlocks():
            time.sleep(2)
            vm.type("4711\n")
            vm.until("! pgrep -x swaylock", 20)

        try:
            # `desktop` leaves it with a PIN.
            if vm.run("test -e /run/user/1000/rest/locked && echo locked || true"):
                unlocks()
            kept = lambda: json.loads(vm.run(session("ic os past status --json")))["screenHistory"]
            vm.run(session("ic os past off"))
            assert not kept()
            assert "on this machine" in vm.run(session("ic os past keep") + " 2>&1", check=False)
            # No agent turns it on, and none gets at it beside the machine's own.
            for words in "on", "off", "keep":
                said = vm.run(session(f"INTENTIC_AGENT_COMMAND=1 ic os past {words} < /dev/null") + " 2>&1; true")
                assert re.search("Only the owner|machine agent", said), said
            assert not kept()
            vm.run(session("ic os past on"))
            assert kept()
            past = Past(vm)
            opens(vm, page)
            page.wait("owner", "ready", timeout=60)
            time.sleep(2)
            # Something flashes up, and is gone.
            newest = past.ask("moments")[0]["moments"][-1]["number"]
            person.press(vm, "q")
            page.wait("owner", "key", lambda key: key == "q")
            time.sleep(1.5)
            said, _ = past.ask("moments")
            came = [one for one in said["moments"] if one["number"] > newest]
            assert came and came[0]["app"] == "intentic-browser" and came[0]["title"] == "Intentic Browser" and came[0]["ago"] < 4000, said["moments"][-4:]
            shown, pixels = past.ask("picture", moment=came[0]["number"], region=came[0]["part"])
            seen = {pixels[at : at + 3] for at in range(0, len(pixels), 3)}
            assert len(pixels) == shown["width"] * shown["height"] * 3 and len(seen) > 4, (shown, len(seen))
            # What its being kept costs while nothing on the screen moves.
            spent = lambda: int(vm.run("awk '{ print $14 + $15 }' /proc/$(pgrep -f '[i]c os past keep' | tail -n 1)/stat"))
            before = spent()
            time.sleep(10)
            note("past, the processor's time of ten seconds of nothing", (spent() - before) / 100)
            note("past, its memory in KiB", int(vm.run("awk '/^VmRSS/ { print $2 }' /proc/$(pgrep -f '[i]c os past keep' | tail -n 1)/status")))

            def unseen(why, comes, goes):
                """Nothing is kept from when it comes until it goes, and then again."""
                comes()
                said = past.becomes(why)
                last = said["moments"][-1]["number"]
                # Whatever happens on the screen meanwhile.
                person.press(vm, "q")
                time.sleep(2)
                said, _ = past.ask("moments")
                assert said["moments"][-1]["number"] <= last, (why, said["moments"][-3:])
                goes()
                past.becomes(None)
                print(f"    nothing was kept of it: {why}", flush=True)

            # A field of dots is a field like any other.
            person.press(vm, "p")
            page.wait("owner", "secret", lambda kind: kind == "password")
            time.sleep(1)
            assert not past.ask("moments")[0]["gaps"], past.ask("moments")[0]["gaps"]

            def shows():
                person.press(vm, "p")
                page.wait("owner", "secret", lambda kind: kind == "text")

            unseen("passwords", shows, lambda: person.press(vm, "p"))
            unseen("private", lambda: person.press(vm, "ctrl", "shift", "n"), lambda: person.press(vm, "ctrl", "w"))
            vm.run(owner("echo 4711 | XDG_RUNTIME_DIR=/run/user/1000 ic os lock set-pin"))
            unseen("locked", lambda: vm.run(f"{SWAY} exec /usr/lib/os/desktop/screen-lock") and vm.until("test -s /run/user/1000/rest/locked", 60), unlocks)
            # Turned off, it ends, and with it goes what it had.
            vm.run(session("ic os past off"))
            vm.until("! pgrep -f '[i]c os past keep'", 10)
            # Nothing of it went wrong, and nothing of it is anywhere else.
            assert not vm.run("cat /var/tmp/past.why")
        except Exception:
            picture(vm, "failed")
            print(vm.run(f"cat /var/tmp/past.why; tail -n 20 /var/log/os/session.log; {SWAY} -t get_tree | grep -E 'name|app_id' | head -20", check=False))
            raise
        finally:
            vm.run("kill $(cat /var/tmp/past.pid); rm -f /var/tmp/past.*", check=False)
        vm.run(session("ic os lock off"))
        vm.os("off")
        vm.ended()


def test_lost_screen():
    """Settings that keep every window off the screen: a new system that starts with them is left again, and the recovery
    menu puts them aside."""
    folder = work / "desktop"
    menu = r"(?m)^ +(\d)  Start with the screen, keyboard and mouse settings"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        vm.ready()
        drawn(vm)
        old = version(vm)
        vm.run("echo kept > /var/home/intentic/note")
        fetch(vm, "desktop-two")
        assert vm.os("stage", "/var/tmp/r", timeout=120, check=False) == "Done"
        # The session ends itself as soon as it has begun, for as long as this is there.
        vm.run("mkdir -p /var/lib/intentic-os/etc/sway.d; echo 'exec swaymsg exit' > /var/lib/intentic-os/etc/sway.d/60-broken.conf")
        began = time.time()
        vm.os("restart")
        vm.restarted()
        assert version(vm) != old
        assert vm.run("test -e /var/lib/os/screen-worked && echo it did") == "it did"
        vm.restarted(240)
        note("back from a system that shows nothing", time.time() - began)
        vm.until("test -d /var/lib/os", 30)
        assert version(vm) == old and vm.os("status")["Status"]["failed"], vm.os("status")
        assert vm.os("recovery") == "Done"
        vm.os("restart")
        vm.restarted()
        shows(vm, "Number:")
        picture(vm, "recovery")
        vm.type(re.search(menu, screen(vm))[1] + "\n")
        drawn(vm)
        picture(vm, "recovered")
        assert vm.run("cat /var/lib/intentic-os/etc/sway.d.aside-1/60-broken.conf") == "exec swaymsg exit"
        assert vm.run("cat /var/home/intentic/note") == "kept"
        # With them gone there is nothing left to put aside.
        assert vm.os("recovery") == "Done"
        vm.os("restart")
        vm.restarted()
        shows(vm, "Number:")
        assert not re.search(menu, screen(vm)), screen(vm)
        vm.type("1\n")
        drawn(vm)
        vm.os("off")
        vm.ended()


def test_release():
    """An image as it is published, `release`, has no shell for these tests: installed and started by its keyboard and screen alone."""
    folder = work / "release"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    disk = blank(folder / "disk.img", 24)

    def wait(vm, what, there, timeout):
        until = time.time() + timeout
        while not there():
            if time.time() > until:
                picture(vm, "failed")
                raise TimeoutError(f"{what}: not within {timeout} s")
            time.sleep(1)

    def partitioned():
        with open(disk, "rb") as f:
            f.seek(512)
            return f.read(8) == b"EFI PART"

    with VM(folder, [("~stick", images / "release" / "disk.img", "usb"), ("main", disk, "nvme")]) as vm:
        began = time.time()
        # Its name, a line for each language, and where the answer goes. What is typed before that is lost, and the question can be
        # there before the keyboard's driver is.
        wait(vm, "the question which language", lambda: written(vm) >= 7, 150)

        def disks():
            vm.type("\n")
            return 4 <= written(vm) < 7

        # Its name, the question, the one disk there is, and where the answer goes.
        wait(vm, "the question which disk", disks, 90)
        picture(vm, "install")
        asked = written(vm)
        for _ in range(6):
            # Whoever sees nothing happen presses again.
            vm.type("1\n")
            until = time.time() + 15
            while written(vm) == asked and time.time() < until:
                time.sleep(1)
            if written(vm) > asked:
                break
        time.sleep(1)
        vm.type("ERASE\n")
        wait(vm, "the disk's own partitions", partitioned, 60)

        def app():
            # The key stays on the screen until somebody presses Esc, and nothing says from outside when it is there. Enter asks
            # for one of its groups back, which nobody here has read.
            vm.press("esc")
            return colours(vm) > 600

        wait(vm, "the app after an install", app, 300)
        picture(vm, "app")
        note("release, stick to the app of an installed machine", time.time() - began)
        assert b"<<here>>" not in vm.harness.data, "a published image has the tests' root shell"
        # The copy goes on behind the app; the next start needs all of it.
        copied = lambda: os.stat(disk).st_blocks
        size = [0, copied()]
        while size[-1] != size[-2]:
            time.sleep(10)
            size.append(copied())
    with VM(folder, [("main", disk, "nvme")]) as vm:
        began = time.time()
        wait(vm, "the app from the disk", lambda: colours(vm) > 600, 120)
        picture(vm, "started")
        note("release, disk to the app", time.time() - began)
        assert b"<<here>>" not in vm.harness.data, "a published image has the tests' root shell"


SWAY = "XDG_RUNTIME_DIR=/run/user/1000 SWAYSOCK=/run/user/1000/sway.sock /usr/lib/os/programs/bin/swaymsg"
USB_ONLY = ["-machine", "i8042=off"]


def counted(vm, service, parts):
    """Each part of a service holds the program it is there for, and together they are all of it."""
    group = f"/sys/fs/cgroup/os/{service}"
    for part, program in parts.items():
        where = vm.run(f"cat /proc/$(pgrep -o -f '{program}')/cgroup")
        assert where == f"0::/os/{service}/{part}", f"{program}: {where}"
        assert int(vm.run(f"cat {group}/{part}/memory.current")) > 0, part
    assert vm.run(f"cat {group}/cgroup.procs") == "", "something of it is in no part"
    # Read in one go, the whole before its parts and after them.
    spent = [int(n) for n in vm.run(f"cd {group}; awk '/^usage_usec/ {{ print $2 }}' cpu.stat */cpu.stat cpu.stat").split()]
    # A part that ended took its own with it: none has here. Each number is cut to a whole microsecond.
    assert spent[0] - len(spent) <= sum(spent[1:-1]) <= spent[-1], spent
    print("    " + vm.run(f"cd {group}; for p in */; do echo $p $(awk '/^usage_usec/ {{ print int($2 / 1000) }}' $p/cpu.stat) ms $(($(cat $p/memory.current) / 1048576)) MiB; done").replace("\n", ", "))


def session(command):
    """A command of the owner's, in their session."""
    return owner(f"export PATH=/usr/bin:/usr/lib/os/programs/bin XDG_RUNTIME_DIR=/run/user/1000 SWAYSOCK=/run/user/1000/sway.sock WAYLAND_DISPLAY=wayland-1; {command}")


def opens(vm, page, asked="who=owner", at=None):
    """The probe's page as a tab of Intentic Browser, the way another program of the owner's opens a link."""
    at = at or f"http://10.0.2.2:{page.port}"
    # What the session gives its programs, from the oldest of them that has the app's name.
    given = 'tr "\\\\0" "\\\\n" < /proc/$(pgrep -o -f "[i]ntentic-desktop")/environ | grep -E "^(DBUS_SESSION_BUS_ADDRESS|WAYLAND_DISPLAY|INTENTIC_KIOSK|XDG_[A-Z_]*)="'
    vm.run(session(f'export $({given}); intentic-desktop --browser "{at}/?{asked}"'), 60)


def hears(path, what):
    """Until the headphones play the page's tone, and nothing much else."""
    until = time.time() + 15
    while person.played(path)[0] < 0.003 or person.played(path)[1] < 0.8:
        assert time.time() < until, f"{what} is not in the headphones: loudness and share of the tone {person.played(path)}"
        time.sleep(1)


def window_nodes(vm):
    """The windows on the screen, including floating ones."""
    look = [json.loads(vm.run(f"{SWAY} -t get_tree -r"))]
    while look:
        node = look.pop()
        look += node["nodes"] + node["floating_nodes"]
        if node.get("pid"):
            yield node


def windows(vm):
    """The windows on the screen: the sandbox each belongs to, or None, and where it is."""
    return [(node.get("sandbox_app_id"), node["app_id"], node["rect"]) for node in window_nodes(vm)]


def ways_in(vm):
    """How many channels programs are told the output in use has."""
    things = json.loads(vm.run(session("pw-dump")))
    said = {one["info"]["props"].get("node.name"): one["id"] for one in things if one["type"].endswith("Node")}
    [name] = re.findall(r'node.name = "([^"]*)"', vm.run(session("wpctl inspect @DEFAULT_AUDIO_SINK@")))
    ports = [one["info"] for one in things if one["type"].endswith("Port")]
    return sum(port["direction"] == "input" and port["props"].get("node.id") == said[name] for port in ports)


def goes_first(vm, name):
    """Whether one of a program's threads goes before all that only wants to: the policies FIFO and RR."""
    return vm.run(f"awk '$41 == 1 || $41 == 2' /proc/$(pgrep -xo {name})/task/*/stat | wc -l") != "0"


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
                if vm.run("pgrep -x swaylock || true"):
                    vm.type("4711\n")
                    vm.until("! pgrep -x swaylock", 20)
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
            if turn == 0:
                for name in ("pipewire", "sway"):
                    assert goes_first(vm, name), f"{name} waits behind everybody else"
                # Headphones become a room with eight speakers, and the owner's choice is there for the next ones.
                assert ways_in(vm) == 2
                said = json.loads(vm.run(session("ic os sound set-effects --surround on --even on --json 2> /dev/null")))
                assert said == {"fuller": False, "even": True, "surround": True}, said
                vm.until(session("wpctl settings intentic.sound.surround | grep -q 'Value: true'"), 5)
            until = time.time() + 5
            while ways_in(vm) != 8:
                assert time.time() < until, f"programs are told of {ways_in(vm)} channels"
                time.sleep(0.3)
            # What is looked at is the last second of what they played.
            time.sleep(2)
            hears(sound, "the browser, in a room,")
            for thing in ("keyboard", "mouse", "phones"):
                person.unplug(vm, f"{thing}{turn}")
            vm.until(f"! {SWAY} -t get_inputs -r | grep -q 'QEMU USB'", 10)
        vm.os("off")
        vm.ended()


# What a program finds of the machine and of the owner's, a line each.
REACHES = r"""
for path in /run/docker.sock /run/containerd /data /var/lib /tmp/theirs ~/.ssh ~/mine ~/Downloads /run/user/1000/sway.sock /run/user/1000/bus /run/user/1000/pulse/native; do [ ! -e $path ] || echo there $path; done
for process in /proc/[0-9]*; do read -r name < $process/comm && echo runs $name; done 2> /dev/null
for device in $(find /dev -type c -o -type b 2> /dev/null); do case $device in /dev/tty*|/dev/ptmx|/dev/console) continue ;; esac; timeout 1 sh -c "exec 3< $device" 2> /dev/null && echo opens $device; done
echo may $(awk '/^CapEff/ { print $2 }' /proc/self/status) $(awk '/^NoNewPrivs/ { print $2 }' /proc/self/status)
touch ~/left
"""
# One more of the browser's container, made with the words the system made its own with, and that look from inside it.
APART = r"""
main=$(pgrep -of 'bwrap --unshare-user')
tr '\0' '\n' < /proc/$main/cmdline | sed '/^--$/,$d' > /run/words
while IFS= read -r word; do set -- "$@" "$word"; done < /run/words
look=$(cat /run/user/1000/reaches)
exec nsenter -t $main -m -S 83 -G 83 "$@" -- /bin/sh -c "$look"
"""


def reaches(vm, script):
    """What `reaches` finds as the owner, or `apart` in the browser's container: by its first word, all that came after it."""
    vm.run(f"cat > /run/user/1000/reaches << 'END'\n{REACHES}\nEND\n")
    vm.run(f"cat > /run/user/1000/apart << 'END'\n{APART}\nEND\n")
    found = {"there": set(), "runs": set(), "opens": set(), "may": set()}
    # The browser's account is entered by root alone.
    look = f"sh /run/user/1000/{script}"
    for line in vm.run(session(look) if script == "reaches" else f"PATH=/usr/bin:/usr/lib/os/programs/bin {look}").splitlines():
        first, _, rest = line.partition(" ")
        found[first].add(rest)
    return found


def carded(vm, title, limit=20):
    """Whether the app asks on a card of its own called `title`, once that takes keys."""
    try:
        vm.until(f"{SWAY} -t get_tree -r | grep -q '\"name\": \"{title}\"'", limit, 0.2)
    except RuntimeError:
        return False
    time.sleep(3)
    return True


def test_apart():
    """On the desktop `desktop` installed: whoever took the browser over has nothing of the owner's, and its pages still keep, print and take files."""
    folder, page = work / "desktop", person.Page()
    args = [*USB_ONLY, "-device", "usb-kbd,bus=xhci.0", "-device", "usb-mouse,bus=xhci.0"]
    with VM(folder, [("main", folder / "disk.img", "nvme")], args=args) as vm:
        vm.ready()
        vm.until("test -S /run/user/1000/sway.sock", 60)
        vm.until(f"{SWAY} -t get_tree | grep -q intentic", 90)
        if vm.run("pgrep -x swaylock || true"):
            vm.type("4711\n")
            vm.until("! pgrep -x swaylock", 20)
        vm.until("test -S /run/docker.sock && pgrep -of 'bwrap --unshare-user'", 60)
        vm.run(owner("rm -rf ~/Downloads ~/left; mkdir -p ~/.ssh ~/Downloads; echo mine > ~/mine; echo theirs > /tmp/theirs"))

        inside = reaches(vm, "apart")
        assert not inside["there"], inside
        assert inside["runs"] <= {"bwrap", "sh"}, inside
        assert inside["may"] == {"0000000000000000 1"}, inside
        # Left over are the graphics chip, and the system's own disk, which anyone may read and nobody write.
        harmless = {f"/dev/{name}" for name in ("null", "zero", "full", "random", "urandom", "ntsync")}
        others = [each for each in inside["opens"] - harmless if not each.startswith("/dev/dri/")]
        assert all(vm.run(f"stat -c %a {each}") == "444" for each in others), others
        vm.run(owner("! test -e ~/left"))
        # And the same look from outside finds them, so it can.
        outside = reaches(vm, "reaches")
        assert len(outside["there"]) == 11 and "sway" in outside["runs"], outside
        sealed(vm)

        try:
            opens(vm, page)
            page.wait("owner", "ready", timeout=60)
            time.sleep(1)
            vm.run(f"{SWAY} seat - cursor set 640 500")
            # A page that has only just loaded may not have been drawn yet, and what is not hears nothing of a mouse.
            for _ in range(20):
                person.move(vm, 4, 4)
                if any(said["kind"] == "move" for said in list(page.seen)):
                    break
                time.sleep(1)
            page.wait("owner", "move")
            person.click(vm)
            page.wait("owner", "down")
            vm.type("d")
            vm.until(owner('grep -qx "from a page" ~/Downloads/kept.txt'), 15)
            assert vm.run("stat -c '%U %G' /var/home/intentic/Downloads/kept.txt").split()[0] == "intentic"
            person.press(vm, "ctrl", "p")
            # A sheet asks where to, which without a printer is a PDF, and Enter takes that. It hears no key before it is up, and
            # has nothing to save before the page is laid out.
            saved = owner("head -c 5 ~/Downloads/probe.pdf 2> /dev/null") + " | grep -q %PDF"
            for _ in range(10):
                time.sleep(2)
                person.press(vm, "ret")
                try:
                    vm.until(saved, 2)
                    break
                except RuntimeError:
                    continue
            vm.run(saved)
            # It is there a moment before the sheet goes and the page has the keys again.
            for _ in range(20):
                person.press(vm, "shift")
                if any((said["kind"], said["value"]) == ("key", "Shift") for said in list(page.seen)):
                    break
                time.sleep(0.5)
            vm.type("u")
            assert carded(vm, "Choose a file"), "the app's picker never came"
            vm.type("~/mine\n")
            given = page.wait("owner", "given", timeout=20)
            assert given == [["mine", "mine\n"]], given

            def goes_to(path):
                person.press(vm, "ctrl", "l")
                time.sleep(0.5)
                vm.type(f"file:///var/home/intentic/{path}\n")

            # A file is shown at once where the browser put it itself, and else only when the owner says so.
            goes_to("Downloads/kept.txt")
            assert not carded(vm, "Question", 5), "a download is asked about"
            goes_to("mine")
            if not carded(vm, "Question"):
                # On a busy host the keys can come before the address bar takes them, and then nothing was asked for.
                goes_to("mine")
                assert carded(vm, "Question"), "a file of the owner's is shown without a question, or its address never got to the bar"
            picture(vm, "asked")
            # Its window is there before what it asks is, and hears no key until then.
            for _ in range(10):
                person.press(vm, "esc")
                time.sleep(1)
                if '"name": "Question"' not in vm.run(f"{SWAY} -t get_tree -r"):
                    break
            else:
                raise AssertionError("the question does not go away")
            # Left open, it would be asked about again at the next start, by a page of 130 MB that stays (run 52747334564, where
            # `limits` found it). A backup brought back has its tabs in a folder of its own, so they are looked for in all of
            # them, and found there first.
            home = "~/.local/share/dev.intentic.desktop/browser"
            tabs = f"cat {home}/session.json {home}/at-*/session.json 2> /dev/null | grep -q intentic/mine"
            vm.until(owner(tabs), 10)
            person.press(vm, "ctrl", "w")
            vm.until(owner(f"! {tabs}"), 10)
        except Exception:
            picture(vm, "failed")
            print(vm.run(owner("ls -la ~/Downloads") + "; tail -n 20 /var/log/os/session.log", check=False))
            raise
        vm.os("off")
        vm.ended()


VAULT = "/var/lib/os/browser/profile"


def sealed(vm):
    """What the browser keeps is its own account's: no program of the owner's reads it, looks into the browser or has it started."""
    vm.until("[ $(pgrep -f '[b]rowser-engine/intentic-browser' | wc -l) -gt 4 ]", 60)
    who = vm.run("for p in $(pgrep -f '[b]rowser-engine/intentic-browser'); do stat -c %U /proc/$p 2> /dev/null; done | sort | uniq -c")
    assert who.split()[1:] == ["browser"], who
    for asked in (f"ls {VAULT}", f"cat {VAULT}/Default/Cookies", "ls /var/lib/os/browser", "cat /proc/$(pgrep -of \"bwrap --unshare-user\")/environ", "ls /proc/$(pgrep -of \"[b]rowser-engine/intentic-browser\")/root"):
        said = vm.run(owner(asked) + " 2>&1", check=False)
        assert "denied" in said, f"{asked}: {said}"
    # This is not the session, and nor is what an agent runs on the machine.
    for _ in range(10):
        said = vm.run(owner("curl -sS --http0.9 --max-time 5 --unix-socket /run/os/browser.sock http://os/") + " 2>&1", check=False)
        # It is refused before it has asked, and curl reads nothing of that when it is still sending, or not yet done connecting.
        if "Broken pipe" not in said and "Could not connect" not in said:
            break
    assert "only the app on this screen starts the browser" in said, said


def test_vault():
    """On the desktop `desktop` installed: what the browser keeps is its own account's and out of every other program's reach, and a page finds it again after a restart."""
    folder, page = work / "desktop", person.Page()

    def up(vm):
        vm.ready()
        vm.until("test -S /run/user/1000/sway.sock", 60)
        vm.until(f"{SWAY} -t get_tree | grep -q intentic", 90)
        vm.until("pgrep -f '[b]rowser-engine/intentic-browser'", 60)
        if vm.run("pgrep -x swaylock || true"):
            vm.type("4711\n")
            vm.until("! pgrep -x swaylock", 20)

    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        up(vm)
        try:
            opens(vm, page, "who=owner&keep=1")
            first = page.wait("owner", "kept", timeout=60)
            assert all(first), first
            assert vm.run(f"stat -c %U {VAULT} {VAULT}/Default").split() == ["browser"] * 2
            sealed(vm)
            # The app counts what each page takes, though another account runs them.
            vm.until("grep -Eq '\"kind\": ?\"page\"' /run/user/1000/usage/tabs.json", 150)
            tabs = json.loads(vm.run("cat /run/user/1000/usage/tabs.json"))["tabs"]
            assert all(any(tab["kind"] == kind and tab["memory"] > 0 for tab in tabs) for kind in ("page", "browser")), tabs
        except Exception:
            picture(vm, "failed")
            print(vm.run("tail -n 30 /var/log/os/session.log; dmesg | grep browser: | tail -20; ls -la /var/lib/os/browser", check=False))
            raise
        vm.os("off")
        vm.ended()
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        up(vm)
        page.seen.clear()
        opens(vm, page, "who=owner&keep=1")
        assert page.wait("owner", "had", timeout=60) == first, (first, page.seen)
        vm.os("off")
        vm.ended()


PASSWORDS = "/var/lib/os/passwords"


def keeper(vm, asked):
    """What the owner's passwords answer a program of the owner's that is not the app on the screen: a terminal's, or an agent's."""
    # By Gopher, as in `asking`.
    line = urllib.parse.quote(json.dumps(asked))
    return json.loads(vm.run(owner(f"curl -sS --max-time 30 --unix-socket /run/os/passwords.sock gopher://os/1{line}"), 60))


def signs_in(vm, page):
    """Somebody types a name and a password at a site's sign-in. What is kept of that: all there is, once it is."""
    opens(vm, page, "who=first&sign=1")
    page.wait("first", "hears", timeout=60)
    vm.type("ada\tenchantress-1843\n")
    # On its first start the machine fetches its own sandbox, 2 GB, beside this, and the page waits for the disk meanwhile: up to
    # 16 s for one key, with three such machines on one host. None of 2000 was lost.
    assert page.wait("first", "signed", timeout=90) == ["ada", "enchantress-1843"], page.seen[-6:]
    for _ in range(20):
        entries = keeper(vm, {"op": "list"})["entries"]
        if entries:
            break
        time.sleep(1)
    assert [(each["username"], each["hosts"]) for each in entries] == [("ada", ["10.0.2.2"])], entries
    return entries


def test_passwords():
    """On the desktop `desktop` installed: a password typed at a sign-in is kept and is there at the next one, after a restart too, with nothing asked; and no other program of the owner's gets it."""
    folder, page = work / "desktop", person.Page()
    args = [*USB_ONLY, "-device", "usb-kbd,bus=xhci.0", "-device", "usb-mouse,bus=xhci.0"]
    kept = PASSWORDS

    def up(vm):
        vm.ready()
        vm.until("test -S /run/user/1000/sway.sock", 60)
        vm.until(f"{SWAY} -t get_tree | grep -q intentic", 90)
        if vm.run("pgrep -x swaylock || true"):
            vm.type("4711\n")
            vm.until("! pgrep -x swaylock", 20)
        vm.until("pgrep -f '[b]rowser-engine/intentic-browser'", 60)

    def comes_back(vm, who):
        """The sign-in fills itself once there is somebody at it, and not before."""
        # Under a mouse at rest, which the page is told of as it opens.
        vm.run(f"{SWAY} seat - cursor set 600 560")
        opens(vm, page, f"who={who}&sign=1")
        page.wait(who, "ready", timeout=60)
        time.sleep(4)
        assert not [said for said in page.seen if said["who"] == who and said["kind"] == "pass"], "it was filled in with nobody there"
        vm.run(f"{SWAY} seat - cursor set 640 600")
        for _ in range(20):
            person.click(vm)
            if [said for said in list(page.seen) if said["who"] == who and said["kind"] == "pass"]:
                break
            time.sleep(1)
        assert page.wait(who, "pass", timeout=60) == "enchantress-1843", page.seen[-6:]
        assert page.wait(who, "user") == "ada", page.seen[-6:]

    with VM(folder, [("main", folder / "disk.img", "nvme")], args=args) as vm:
        up(vm)
        try:
            name = signs_in(vm, page)[0]["name"]
            # A program of the owner's learns that it is there, and gets no further, by the door or by the files.
            for asked in ({"op": "reveal", "name": name}, {"op": "fill-value", "origin": {"kind": "site", "host": "10.0.2.2"}, "name": name},
                          {"op": "copy", "name": name, "field": "password", "clearAfterSeconds": 30}, {"op": "own-sandboxes", "sandboxes": ["https://a.example.com"]}):
                said = keeper(vm, asked)
                assert said["ok"] is False and "enchantress" not in json.dumps(said), said
            said = vm.run(owner(f"ls {kept}") + " 2>&1", check=False)
            assert "denied" in said, said
            assert vm.run(f"stat -c '%U %a' {kept} {kept}/vault.json").split() == ["passwords", "700", "passwords", "600"]
            assert "enchantress" not in vm.run(f"cat {kept}/*"), "it is kept as it was typed"
            assert keeper(vm, {"op": "state"})["state"]["posture"] == "comfort"
            comes_back(vm, "again")
        except Exception:
            picture(vm, "failed")
            print(vm.run("tail -n 30 /var/log/os/session.log; dmesg | grep passwords: | tail -20; ls -la " + kept, check=False))
            raise
        # It ends when nobody has asked for a while, so it costs a machine at rest nothing.
        vm.until("! pgrep -f '[i]ntentic-keyring service'", 180)
        vm.os("off")
        vm.ended()
    with VM(folder, [("main", folder / "disk.img", "nvme")], args=args) as vm:
        up(vm)
        try:
            comes_back(vm, "tomorrow")
        except Exception:
            picture(vm, "failed")
            print(vm.run("tail -n 30 /var/log/os/session.log; dmesg | grep passwords: | tail -20", check=False))
            raise
        vm.os("off")
        vm.ended()


def asking(asked, *lends):
    """The command that asks the browser's door as the app does: from the app's own part of the session, which is what the door
    goes by, with what it lends open from number 7 on, each given as the shell is to open it."""
    opened = " ".join(f"{number}{each}" for number, each in enumerate(lends, 7))
    # Of all that curl speaks, Gopher sends a line as it is and takes what comes until the end.
    line = urllib.parse.quote(json.dumps(asked))
    return (f"sh -c 'echo $$ > /sys/fs/cgroup/os/session/app/cgroup.procs; "
            f"exec su -s /bin/sh intentic -c \"exec curl -sS --max-time 300 --unix-socket /run/os/browser.sock gopher://os/1{line}\"' {opened}")


def asks(vm, asked, *lends):
    return json.loads(vm.run(asking(asked, *lends), 300))


def test_backup():
    """On the desktop `desktop` installed: what the browser keeps, and the owner's passwords, go into one sealed file, on this PC or a stick, and come back here or on another PC, for whoever has the key."""
    folder, page = work / "desktop", person.Page()
    stick, small = blank(folder / "usb.img", 1), blank(folder / "small.img", 1 / 16)
    home = "/var/home/intentic"
    app = f"{home}/.local/share/dev.intentic.desktop/browser"
    made, to = {"made": True}, f"> {home}/Downloads/a.intentic-browser"
    with VM(folder, [("main", folder / "disk.img", "nvme"), ("other", stick, "usb"), ("small", small, "usb")]) as vm:
        vm.ready()
        vm.until("test -S /run/user/1000/sway.sock", 60)
        vm.until(f"{SWAY} -t get_tree | grep -q intentic", 90)
        if vm.run("pgrep -x swaylock || true"):
            vm.type("4711\n")
            vm.until("! pgrep -x swaylock", 20)

        def visits(kind="had"):
            page.seen.clear()
            opens(vm, page, "who=owner&keep=1")
            return page.wait("owner", kind, timeout=60)

        def written():
            """Waits until what the site keeps is on the disk. Its cookies are written half a minute later, and later than that while the
            disk is busy: a backup made after 35 s had none (2026-12-31)."""
            time.sleep(35)
            cookies = "/var/lib/os/browser/profile/web/Cookies"
            vm.until(f"grep -qa 10.0.2.2who {cookies} && ! test -s {cookies}-journal", 120, 0.5)

        def starts_again():
            """The whole app, as it does by itself once it was told that it is done."""
            old = vm.run("pgrep -of '^intentic-desktop'")
            vm.run(f"kill {old}")
            vm.until(f"! test -e /proc/{old} && pgrep -f '[b]rowser-engine/intentic-browser' && test -e {VAULT}/Default && ! ls /var/lib/os/browser | grep -q ^next-", 60)
            assert not vm.run(f"ls {app} | grep -E '^(pack-|at-none)|[.]n(ext|ew)$' || true")

        def place(state):
            """Where what the app keeps of the browser is in that state."""
            return app if state == "first" else f"{app}/at-{state}"

        def brings(backup):
            """Asks for a backup as the app does: what the app itself keeps comes into a folder of its own, by the name of what the browser has then."""
            state = os.urandom(16).hex()
            vm.run(owner(f"mkdir -m 700 {place(state)}"))
            return state, asking({"asks": "restore", "app": 7, "from": 8, "state": state}, f"< {place(state)}", f"< {backup}")

        def restores(backup):
            state, command = brings(backup)
            assert json.loads(vm.run(command, 300)) == made
            return state

        def is_in(state, app_has, before=None):
            """Both halves of what the browser keeps are of that state, the system's and the app's, and so is what was before."""
            is_now = asks(vm, {"asks": "settle"})
            assert (is_now["is"], is_now["before"], is_now["doing"]) == (state, before or "", False), is_now
            assert vm.run(f"cat {place(state)}/folds.json 2> /dev/null || true") == app_has
            assert set(vm.run(f"ls {app} | grep ^at- || true").split()) == {f"at-{each}" for each in (state, before) if each and each != "first"}
            # And the app, which was told as it started, reads and writes there: its tabs are.
            vm.until(f"test -s {place(state)}/session.json", 20)

        def types_a_key(*typed):
            """A backup from another PC asks for that one's key, on the screen that no program of the owner's reads."""
            state, command = brings(f"{home}/Downloads/a.intentic-browser")
            vm.run(f"rm -f /tmp/said; ({command} > /tmp/said 2>&1 &)")
            vm.until("test -e /dev/vcsa2", 20)
            shows(vm, r"Recovery key:\n", terminal=2)
            # The first to open a graphics card that nobody has gets it, and the session's screen would stay dark. Whoever asks has
            # it for that long, but only a moment after its words can be read there.
            vm.until("for p in /proc/[0-9]*; do had=$(ls -l $p/fd 2> /dev/null); case $had in */dev/dri/card*/dev/tty2*|*/dev/tty2*/dev/dri/card*) exit 0;; esac; done; exit 1", 10)
            vm.run("(setsid sleep 600 < /dev/dri/card0 > /dev/null 2>&1 &)")
            for text, answer in typed:
                shows(vm, r"Recovery key:\n", terminal=2)
                assert vm.run("cat /sys/class/tty/tty0/active") == "tty2"
                vm.type(text + "\n")
                if answer:
                    shows(vm, answer, terminal=2)
            # What comes back is on the disk first, which takes as long as that has other things to write.
            vm.until("test -s /tmp/said", 300)
            vm.until("grep -qx tty1 /sys/class/tty/tty0/active", 10)
            assert "Recovery key" not in screen(vm, 2)
            vm.until(f"""{SWAY} -t get_outputs -r | grep -q '"active": true'""", 10)
            vm.run("pkill -f 'sleep 600'")
            return state, json.loads(vm.run("cat /tmp/said"))

        try:
            first = visits("kept")
            assert all(first), first
            kept = signs_in(vm, page)[0]["name"]
            written()
            # A file of the app's that it only writes when somebody folds a bar.
            vm.run(owner(f"mkdir -p ~/Downloads ~/ours/reading; echo ours > ~/ours/reading/a; echo {{}} > ~/ours/folds.json; touch ~/Downloads/a.intentic-browser; echo {{ }} > {app}/folds.json"))
            in_ours, backup = f"< {home}/ours", f"{home}/Downloads/a.intentic-browser"
            before = time.time()
            backs_up = {"asks": "backup", "state": "first", "app": 7}
            said = asks(vm, {**backs_up, "to": 8}, in_ours, to)
            assert said["made"] and abs(said["at"] / 1000 - time.time()) < 600, said
            note("desktop, the browser backed up", time.time() - before)
            note("desktop, a backup's size in KiB", int(vm.run(f"stat -c %s {home}/Downloads/a.intentic-browser")) // 1024)
            assert vm.run(f"head -n 1 {home}/Downloads/a.intentic-browser") == "intentic-browser 1"
            assert "frozen 0" in vm.run("cat /sys/fs/cgroup/os/session/browser/cgroup.events") and visits() == first
            # Among the downloads it counts once the app gave it its name.
            assert asks(vm, {"asks": "kept"})["at"] == 0
            assert asks(vm, {"asks": "made", "at": said["at"]}) == made
            at, said = said["at"], asks(vm, {"asks": "kept"})
            assert said["at"] == at and said["drive"] == "" and said["before"] is False and said["key"] is False, said
            # Nowhere but into a plain file of the owner's on this disk.
            for other in ("> /tmp/a", "> /dev/null", "< /dev/null", "> /var/lib/os/a"):
                assert asks(vm, {**backs_up, "to": 8}, in_ours, other) == {"no": "failed"}, other
            # Nor of two halves that are not of one state, and the browser does not start with those either.
            vm.run(f"echo kept > {home}/Downloads/b; chown intentic {home}/Downloads/b")
            for other in ({}, {"state": ""}, {"state": os.urandom(16).hex()}):
                assert asks(vm, {"asks": "backup", "app": 7, "to": 8, **other}, in_ours, f"> {home}/Downloads/b") == {"no": "failed"}, other
                wants = {"wire": 7, "session": 7, "lent": 7, "fetched": 7, "folder": app, **other}
                assert "no" in asks(vm, wants, in_ours), other

            # On a stick, which can be pulled out at once and is opened again by whoever looks for it.
            sda, sdb = [vm.run(f"for d in sda sdb; do [ $(cat /sys/block/$d/size) {how} 1000000 ] && echo $d; done || true") for how in ("-gt", "-lt")]
            vm.run(f"busybox mkfs.vfat -n HOLIDAY /dev/{sda}; busybox mkfs.vfat -n SMALL /dev/{sdb}; mkdir -p /tmp/u; mount -t vfat /dev/{sdb} /tmp/u; "
                   "head -c $(($(df -k /tmp/u | awk 'END { print $4 }') - 20))k /dev/zero > /tmp/u/films; umount /tmp/u")
            assert asks(vm, {**backs_up, "drive": f"/dev/{sda}", "name": "b.intentic-browser"}, in_ours)["made"]
            assert asks(vm, {"asks": "kept"})["drive"] == "HOLIDAY"
            # Some of them end while they are read.
            assert f"/dev/{sda}" not in vm.run("cat /proc/[0-9]*/mounts 2> /dev/null || true")
            at = vm.os("drives", "open", f"/dev/{sda}")["Opened"]["folder"]
            assert vm.run(f"ls -A {at}") == "b.intentic-browser"
            state = restores(f"{at}/b.intentic-browser")
            assert vm.run(f"cat {place(state)}/reading/a; stat -c '%U %a' {place(state)}/reading/a {place(state)}/reading").split() == ["ours", "intentic", "600", "intentic", "700"]
            assert asks(vm, {**backs_up, "drive": f"/dev/{sdb}", "name": "b.intentic-browser"}, in_ours) == {"no": "full"}
            assert vm.run(f"ls -A {vm.os('drives', 'open', f'/dev/{sdb}')['Opened']['folder']}") == "films", "half a backup is left on the stick"
            for name in ("../b", "/b", ".b", ""):
                assert asks(vm, {**backs_up, "drive": f"/dev/{sda}", "name": name}, in_ours) == {"no": "failed"}, name
            assert "no" in asks(vm, {**backs_up, "drive": "/dev/nvme0n1p4", "name": "b"}, in_ours)

            # What is decided stays so until the app has started again.
            for other in ("forget", "undo"):
                assert "no" in asks(vm, {"asks": other}), other
            assert json.loads(vm.run(brings(backup)[1], 300)) == {"no": "busy"}
            starts_again()
            assert visits() == first
            is_in(state, "{}", before="first")
            assert vm.run(f"cat {app}/folds.json") == "{ }", "what was before is not as it was left"

            # While the system does not say which state it is, the app leaves every one alone. It starts again once that is said.
            vm.run(f"(flock /run/os/vault-places sleep 45 > /dev/null 2>&1 &); kill $(pgrep -of '^intentic-desktop')")
            vm.until("test -d /run/user/1000/intentic-browser-nowhere", 40)
            unsure = vm.run("pgrep -of '^intentic-desktop'")
            assert not vm.run("pgrep -f '[b]rowser-engine/intentic-browser' || true")
            vm.until(f"! test -e /proc/{unsure} && pgrep -f '[b]rowser-engine/intentic-browser'", 120)
            assert visits() == first
            is_in(state, "{}", before="first")

            # Nothing is decided for an app that has ended meanwhile: the next one was told how things are, and works with that.
            vm.run("(flock /run/os/vault-places sleep 4 > /dev/null 2>&1 &)")
            vm.run(asking({"asks": "forget"}).replace("--max-time 300", "--max-time 1"), check=False)
            time.sleep(5)
            assert not vm.run("ls /var/lib/os/browser | grep ^next- || true")

            # Removed, nothing of it is left; and then back from the file.
            assert asks(vm, {"asks": "forget"}) == made
            vm.run(owner(f"mkdir -p {app}/engine-profile; echo cookies > {app}/history.json.next"))
            starts_again()
            empty = asks(vm, {"asks": "settle"})
            # Once it is in use it is empty no more, and is kept without the word for that.
            used = empty["is"].removeprefix("none-")
            assert empty["empty"] and vm.run(f"ls {app} | grep ^at-") == f"at-{used}" and not vm.run(f"ls -d {app}/folds.json {app}/engine-profile {app}/history.json.next 2> /dev/null || true"), empty
            # The app's tabs come back, as it was not told here, and may have been there first.
            now = visits()
            assert not set(now) & set(first) and not vm.run("ls /var/lib/os/browser | grep ^before- || true"), (first, now)
            time.sleep(3)
            second = visits()
            assert all(second), second
            written()
            vm.run(owner(f"echo {{ }} > {place(used)}/folds.json"))
            state = restores(backup)
            starts_again()
            assert visits() == first
            assert asks(vm, {"asks": "kept"})["before"] is True
            is_in(state, "{}", before=used)
            # Nor does it wait for others on a slow disk, which has half a minute's worth of theirs to write. An app that is not told in
            # time leaves the browser closed, and starts once more later.
            nowhere = "/run/user/1000/intentic-browser-nowhere"
            rates = dict.fromkeys(("bps", "bps_rd", "bps_wr", "iops", "iops_rd", "iops_wr"), 0)
            vm.qmp("block_set_io_throttle", id="/machine/peripheral/dev-main", **rates | {"bps_wr": 12_000_000})
            vm.run(f"rm -r {nowhere}; " + owner(f"(setsid dd if=/dev/urandom of={home}/large bs=1M count=3000 > /dev/null 2>&1 &)"))
            vm.until("[ $(awk '/^(Dirty|Writeback):/ { all += $2 } END { print all }' /proc/meminfo) -gt 350000 ]", 30)
            began = time.time()
            assert asks(vm, {"asks": "undo"}) == made
            starts_again()
            assert time.time() - began < 60, "it waited for what others write"
            assert not vm.run(f"ls -d {nowhere} 2> /dev/null || true"), "the app was not told in time"
            vm.run("pkill -x dd")
            vm.qmp("block_set_io_throttle", id="/machine/peripheral/dev-main", **rates)
            vm.run(f"rm {home}/large")
            assert visits() == second
            is_in(used, "{ }", before=state)

            # What is no backup, or not all of one, changes nothing.
            vm.run(f"cd {home}/Downloads; head -c -100 a.intentic-browser > short; {{ head -c 300000 a.intentic-browser; echo x; tail -c +300003 a.intentic-browser; }} > other; echo no > no; "
                   "{ cat a.intentic-browser; echo x; } > long; sed '2s/\"system\":\"[^\"]*\"/\"system\":\"2999.1.1.0\"/' a.intentic-browser > newer; chown intentic *")
            for name, why in (("short", "damaged"), ("other", "damaged"), ("long", "damaged"), ("no", "damaged"), ("newer", "newer")):
                assert json.loads(vm.run(brings(f"{home}/Downloads/{name}")[1], 300)) == {"no": why}, name
                assert not vm.run("ls /var/lib/os/browser | grep next || true"), name
            # Nor does one without a name of its own, or with one that is there.
            for number, name in enumerate(("", "../a", state, used)):
                vm.run(owner(f"mkdir ~/again{number}"))
                assert asks(vm, {"asks": "restore", "app": 7, "from": 8, "state": name}, f"< {home}/again{number}", f"< {backup}") == {"no": "failed"}, name

            # On another PC, which has a key of its own.
            key = vm.os("recovery-key")["RecoveryKey"]["key"]
            other = key_of(os.urandom(10))
            vm.run(f"cp -p /var/lib/os/recovery-key /tmp/key; printf %s '{other}' > /var/lib/os/recovery-key")
            # And no passwords.
            vm.run(f"pkill -f '[i]ntentic-keyring service'; rm -r {PASSWORDS}/*")
            assert types_a_key(("", ""))[1] == {"no": "key"} and keeper(vm, {"op": "list"})["entries"] == []
            # A letter read wrong is told by its group, typed as a French keyboard does it, with 6 for a dash.
            typo = key[:7] + ("C" if key[7] != "C" else "B") + key[8:]
            # Whoever looks for the key longer than the screen stays lit comes back to a dark one, and the app starts beside it.
            vm.run(session("ic os power rest"))
            rests(vm, dark=True, locked=bool(vm.run("pgrep -x swaylock || true")))
            state, said = types_a_key(("cbdef", "not a whole recovery key"), (typo.replace("-", "6"), "Group 2 does not match"), (other, "does not open it"), (key.lower(), ""))
            assert said == made
            vm.run("cat /tmp/key > /var/lib/os/recovery-key")
            # They are there at once. This asks as the app on the screen does, past the door that knows it is not.
            assert [each["username"] for each in keeper(vm, {"op": "list"})["entries"]] == ["ada"]
            line = json.dumps({"op": "reveal", "name": kept})
            told = json.loads(vm.run(f"(printf 'screen\\n%s\\n' '{line}'; sleep 3) | curl -sS --max-time 30 --unix-socket /run/os/passwords/door.sock telnet://os"))
            assert told.get("value") == "enchantress-1843", told
            assert not vm.run(f"ls {PASSWORDS} | grep returned || true") and not vm.run("ls /var/lib/os/browser | grep passwords || true")
            assert not inner(vm)["lit"], "the screen was lit"
            starts_again()
            assert visits() == first
            is_in(state, "{}", before=used)
        except Exception:
            picture(vm, "failed")
            # Whether the session was refused its graphics card, and who has it open.
            print(vm.run("tail -n 10 /var/log/os/seat.log; for p in /proc/[0-9]*; do ls -l $p/fd 2> /dev/null | grep -q /dev/dri/card && echo $p $(tr '\\0' ' ' < $p/cmdline); done; "
                         "tail -n 20 /var/log/os/session.log; dmesg | grep -E 'browser:|drives:' | tail -30; ls -la /var/lib/os/browser; ls -la " + app + "; cat /tmp/said", check=False))
            raise
        off(vm)
    stick.unlink()
    small.unlink()


def noticed(vm, limit=20):
    """How high the newest notification is, by its border down the right of the screen and two round corners, once two looks agree."""
    until, before = time.time() + limit, 0
    while time.time() < until:
        # As in `drawn`: a picture that was sent half made stays so.
        vm.run(f"{SWAY} reload", check=False)
        time.sleep(0.4)
        vm.qmp("screendump", filename=inside(vm.folder / "drawn.ppm"), format="ppm")
        size, _, dots = (vm.folder / "drawn.ppm").read_bytes().removeprefix(b"P6\n").partition(b"\n255\n")
        across = int(size.split()[0]) * 3
        down = [dots[at : at + 3] == b"\xe5\xc4\x89" for at in range(across - 13 * 3, len(dots), across)]
        high = down[down.index(True) :].index(False) + 24 if True in down else 0
        if high and high == before:
            return high
        before = high
    raise TimeoutError("no notification came up")


def test_notified():
    """On the desktop `desktop` installed: a site's notification says all it has to, and a press on it leads back to its tab."""
    folder, page = work / "desktop", person.Page()
    args = [*USB_ONLY, "-device", "usb-kbd,bus=xhci.0", "-device", "usb-mouse,bus=xhci.0"]
    with VM(folder, [("main", folder / "disk.img", "nvme")], args=args) as vm:
        vm.ready()
        vm.until("test -S /run/user/1000/sway.sock", 60)
        vm.until(f"{SWAY} -t get_tree | grep -q intentic", 90)
        if vm.run("pgrep -x swaylock || true"):
            vm.type("4711\n")
            vm.until("! pgrep -x swaylock", 20)
        # Only a site nobody on the way can change may notify, and the machine's own is one.
        vm.run(f"mkdir -p /tmp/site; cat > /tmp/site/index.html << 'END'\n{person.PAGE.decode()}\nEND\nbusybox httpd -p 127.0.0.1:8099 -h /tmp/site")

        def click(x, y):
            vm.run(f"{SWAY} seat - cursor set {x} {y}")
            person.move(vm, 2, 2)
            person.click(vm)

        def leaves():
            """For the tab beside it, with the notification still up."""
            person.press(vm, "ctrl", "shift", "tab")
            page.wait("owner", "seen", lambda seen: not seen)
            page.seen.clear()

        try:
            opens(vm, page, "who=another")
            page.wait("another", "ready", timeout=60)
            opens(vm, page, f"who=owner&to=http://10.0.2.2:{page.port}", "http://localhost:8099")
            page.wait("owner", "ready", timeout=20)
            time.sleep(2)
            click(640, 500)
            page.wait("owner", "down")
            vm.type("n")
            try:
                page.wait("owner", "told", timeout=3)
            except TimeoutError:
                # Allow, at the end of the row under the address bar, unless an earlier run of this has.
                click(1238, 106)
                page.wait("owner", "told")
            high = noticed(vm)
            picture(vm, "notified")
            assert high > 110, f"{high} px have no room for what it says"
            leaves()
            click(1100, 80)
            page.wait("owner", "seen", lambda seen: seen)

            # The page that put it up is gone, for all that the site still has its tab.
            time.sleep(1)
            click(640, 500)
            vm.type("n")
            page.wait("owner", "told")
            noticed(vm)
            page.seen.clear()
            person.press(vm, "f5")
            page.wait("owner", "ready")
            leaves()
            click(1100, 80)
            page.wait("owner", "seen", lambda seen: seen)
            time.sleep(1)
            assert not any(said["kind"] == "ready" for said in page.seen), "the site has two tabs now"
            others = [app for _, app, _ in windows(vm) if app and "chrom" in app.lower()]
            assert not others, others
        except Exception:
            picture(vm, "failed")
            print(vm.run("tail -n 20 /var/log/os/session.log", check=False))
            raise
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
        # Trusted to run on this computer's kernel is not yet trusted to fill its screen.
        vm.run(session("ic os screen allow --trusted box") + " 2>&1")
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
        # Surround brings the sandbox a second pipe. One from before that plays on into the first.
        around = "docker exec intentic-sandbox-box test -p /run/intentic/screen/surround"
        assert vm.run(f"{around} || echo none") == "none"
        vm.run(session("ic os sound set-effects --surround on"))
        vm.until(around, 10)
        time.sleep(2)
        hears(sound, "the sandbox's browser, with surround on,")
        vm.run(session("ic os sound set-effects --surround off"))
        vm.until(f"! {around}", 10)
        # In full screen it comes before every other sandbox, and out of it it is one of them again.
        vm.run(f"docker run -d --name beside --network none --entrypoint sleep {SANDBOX} 600")
        weights = "echo $(cat /sys/fs/cgroup/work/cpu.weight; for box in intentic-sandbox-box beside; do cat /sys/fs/cgroup/work/$(docker inspect -f '{{.Id}}' $box)/cpu.idle; done)"
        assert vm.run(weights) == "100 0 0"
        [window] = [node["id"] for node in window_nodes(vm) if node.get("sandbox_app_id") == "box"]
        split = "cat /proc/sys/kernel/split_lock_mitigate 2>/dev/null || echo absent"
        original = vm.run(split)
        said = json.loads(vm.run(session("ic os games status --json 2> /dev/null")))
        assert said["first"] == "off" and not said["relaxSplitLocks"] and not said["stopHung"], said
        assert not said["hdmiAwake"], said
        vm.run(f"{SWAY} '[con_id={window}] fullscreen enable'")
        vm.run(session("ic os games set --first fullscreen --relax-split-locks on"))
        during = "absent" if original == "absent" else "0"
        vm.until(f"test \"$({weights})\" = '1000 0 1' && test $({split}) = {during}", 10)
        said = json.loads(vm.run(session("ic os games status --json 2> /dev/null")))
        assert said["sandbox"] == "box" and said["first"] == "fullscreen", said
        # One that starts beside the game gives way as well.
        vm.run(f"docker rm -f beside && docker run -d --name beside --network none --entrypoint sleep {SANDBOX} 600")
        vm.until(f"test \"$({weights})\" = '1000 0 1'", 10)
        vm.run(f"{SWAY} '[con_id={window}] fullscreen disable'")
        vm.until(f"test \"$({weights})\" = '100 0 0' && test $({split}) = {original}", 10)
        vm.run(session("ic os games set --first off --relax-split-locks off"))
        vm.run("docker rm -f beside")
        vm.os("off")
        vm.ended(60)


def dots(vm):
    """What is on the screen, of a machine that draws with its processor: how wide it is, and its dots. Such a machine has its
    picture on the screen before it is through with it, and where nothing moves afterwards it stays like that. So the pointer
    goes to the strip's button for a new tab first, and everything is drawn anew."""
    for x in 600, 295:
        vm.run(f"{SWAY} seat - cursor set {x} 20")
        person.move(vm, 1, 1)
        time.sleep(0.3)
    vm.qmp("screendump", filename=inside(vm.folder / "drawn.ppm"), format="ppm")
    size, _, seen = (vm.folder / "drawn.ppm").read_bytes().removeprefix(b"P6\n").partition(b"\n255\n")
    return int(size.split()[0]), seen


def presses_recording(vm, limit=10):
    """The sign in the bar of a sandbox that records, which is the only red there."""
    until, red = time.time() + limit, []
    while len(red) < 20:
        assert time.time() < until, "nothing in the bar says that a sandbox records"
        wide, seen = dots(vm)
        red = [(at % wide, at // wide) for at in range(wide * 48) if seen[at * 3] > 170 and seen[at * 3] - seen[at * 3 + 1] > 55 and seen[at * 3 + 2] > 80]
    picture(vm, "records")
    x, y = (sorted(each)[len(red) // 2] for each in zip(*red))
    vm.run(f"{SWAY} seat - cursor set {x} {y}")
    person.move(vm, 1, 1)
    person.click(vm)


def asked_to_record(vm):
    """What the shell shows of who records: each sandbox's name, and how it stands with its microphone and its camera."""
    return {row["slug"]: (row["microphone"], row["camera"]) for row in json.loads(vm.run("cat /run/user/1000/intentic/screen/.recording.json"))}


def lately(vm, box, what, test, limit=15):
    """What a program in a sandbox said of the last second, once that is as it should be."""
    until = time.time() + limit
    while True:
        said = vm.run(f"docker exec intentic-sandbox-{box} /bin/busybox tail -n 2 /tmp/{what}", check=False).splitlines()
        # The last line can be half there.
        whole = [json.loads(line) for line in said if line.endswith("}")]
        if whole and test(whole[-1]):
            return whole[-1]
        assert time.time() < until, f"{box}, {what}: {said}; {asked_to_record(vm)}; {vm.run('tail -n 20 /var/log/os/session.log', check=False)}"
        time.sleep(0.3)


LOOKS = "exec /bin/call looks $(echo /run/intentic/camera/video*) > /tmp/seen"


def recording_box(vm, slug, more=""):
    """A sandbox as `ic` makes one (_hosts/ic/src/os/policy/desktop.blood), of a program that waits, with test/call.c in it."""
    vm.run(f"install -d -o 1000 -g 1000 -m 700 /run/user/1000/intentic/screen/{slug}; docker run -d --name intentic-sandbox-{slug} --label dev.intentic.sandbox={slug} "
           f"--label dev.intentic.kind=sandbox --device-cgroup-rule='c 81:* rw' -v /run/user/1000/intentic/screen/{slug}:/run/intentic/screen:ro "
           f"-v /run/intentic/camera/{slug}:/run/intentic/camera:ro -v /var/tmp/p/call:/bin/call:ro --tmpfs /tmp:mode=1777 {more} tiny /bin/busybox sleep 100000")


def as_an_app(slug, script, how=""):
    """A program in there, as the account apps have."""
    return f"docker exec -u 1000:1000 {how} intentic-sandbox-{slug} /bin/busybox sh -c '{script}'"


def sound_nodes(vm):
    """The sound server's, by name."""
    found = json.loads(vm.run(session("pw-dump")))
    return {one["info"]["props"].get("node.name"): one for one in found if one["type"].endswith("Node")}


def answers_recording(vm, allows):
    """The card's own button, pressed with the mouse. The card is in the middle of the screen, and the yes is the light one."""
    until = time.time() + 20
    while True:
        wide, seen = dots(vm)
        middle = wide // 2, len(seen) // 3 // wide // 2
        at = (middle[1] + 46) * wide + middle[0] + 150
        if sum(seen[at * 3:at * 3 + 3]) > 400:
            break
        assert time.time() < until, "nobody is asked on the screen"
    # What is pressed in its first moment does not count.
    time.sleep(1)
    picture(vm, "asked to record")
    vm.run(f"{SWAY} seat - cursor set {middle[0] + (150 if allows else 70)} {middle[1] + 56}")
    person.move(vm, 1, 1)
    person.click(vm)


def test_call():
    """On the desktop `desktop` installed: an app in a sandbox hears the microphone and sees the camera once its owner says so
    on the shell's card, for as long as it has them open, and by no other way."""
    folder = work / "desktop"
    # A sound card with a microphone, too, for the sandbox that tries every device there is.
    args = [*USB_ONLY, "-device", "usb-kbd,bus=xhci.0", "-device", "usb-mouse,bus=xhci.0", "-audiodev", "none,id=quiet", "-device", "intel-hda", "-device", "hda-duplex,audiodev=quiet"]
    wanted, heard = "/run/intentic/screen/microphone-wanted", "/run/intentic/screen/microphone"
    with VM(folder, [("main", folder / "disk.img", "nvme")], args=args, sleeps=True) as vm:
        started(vm)
        vm.until("test -S /run/user/1000/sway.sock", 60)
        vm.until(f"{SWAY} -t get_tree | grep -q intentic", 90)
        if vm.run("pgrep -x swaylock || true"):
            vm.type("4711\n")
            vm.until("! pgrep -x swaylock", 20)
        vm.until("os services | grep -q '\"name\":\"engine\",\"state\":\"up\"'", 40)
        container(vm)
        vm.run(f"rm -rf /var/tmp/p; mkdir -p /var/tmp/p; cd /var/tmp/p; wget -q {served()}/tools/call; chmod 755 . call; docker rm -f intentic-sandbox-box intentic-sandbox-other 2> /dev/null; true")
        # What a run of this before it was answered.
        vm.run("rm -f /var/lib/intentic-os/devices-allowed.json")

        def listens(slug):
            vm.run(as_an_app(slug, f"exec 3> {wanted}; printf . >&3; exec /bin/call listens 2 < {heard} > /tmp/heard", "-d"))

        def looks(slug):
            vm.run(as_an_app(slug, LOOKS, "-d"))

        def microphone(name, loudness):
            """One that is not there, hears beeps and is the one in use."""
            vm.run(session(f'pw-cli create-node adapter "{{ factory.name=support.null-audio-sink node.name={name} media.class=Audio/Source/Virtual audio.position=[ MONO ] object.linger=true priority.session=3000 }}"'))
            vm.run(session(f'(/var/tmp/p/call beeps {loudness} | pw-cat --playback --raw --format s16 --rate 48000 --channels 1 --latency 5ms --target 0 -P "{{ node.name=beeps-{name} }}" - > /dev/null 2>&1 &)'))
            vm.until(session(f"pw-link beeps-{name}:output_MONO {name}:input_MONO"), 10, 0.2)
            vm.run(session(f"pactl set-default-source {name}"))

        nodes, answers = lambda: sound_nodes(vm), lambda allows: answers_recording(vm, allows)
        silent, dark = lambda now: now["loudest"] == 0 and now["seconds"] > 0.9, lambda now: now["ofTheCamera"] == 0 and now["pictures"] >= 8
        hears, sees = lambda now: now["loudest"] > 15000, lambda now: now["ofTheCamera"] >= 20
        try:
            # A webcam and a microphone of this machine's.
            vm.run("mkfifo /var/tmp/p/hand; (sleep 100000 > /var/tmp/p/hand &); (/var/tmp/p/call camera < /var/tmp/p/hand > /var/tmp/p/camera 2>&1 &)")
            vm.until("test -c \"$(cat /var/tmp/p/camera)\"", 10)
            own = vm.run("basename $(cat /var/tmp/p/camera)")
            microphone("first", 20000)

            recording_box(vm, "box")
            # What a sandbox may have at most, and then some.
            recording_box(vm, "other", "--cap-add=SYS_ADMIN --security-opt apparmor=unconfined")
            for slug in ("box", "other"):
                vm.until(as_an_app(slug, f"test -p {heard} && test -c /run/intentic/camera/video*"), 20, 0.2)
            cameras = {slug: vm.run(as_an_app(slug, "cd /run/intentic/camera; echo *")) for slug in ("box", "other")}
            assert own not in cameras.values() and cameras["box"] != cameras["other"], (own, cameras)
            # The PC's own programs are not offered the sandboxes' cameras, and nothing of the PC's is open while nobody records.
            offered = lambda: [one["info"]["props"].get("api.v4l2.cap.card") for one in nodes().values() if one["info"]["props"].get("media.class") == "Video/Source"]
            began = time.time()
            while "Test Camera" not in offered():
                assert time.time() < began + 10, offered()
                time.sleep(0.2)
            # WirePlumber shows a camera a second after it came, so one of a sandbox's would be here by then.
            time.sleep(1.5)
            assert offered() == ["Test Camera"], offered()
            assert asked_to_record(vm) == {} and not [name for name in nodes() if "sandbox" in str(name)], nodes().keys()

            # A program records: silence and a dark picture until the owner has answered, and then the real ones.
            listens("box")
            lately(vm, "box", "heard", silent)
            looks("box")
            lately(vm, "box", "seen", dark)
            assert asked_to_record(vm) == {"box": ("asks", "asks")}, asked_to_record(vm)
            answers(True)
            lately(vm, "box", "heard", hears)
            lately(vm, "box", "seen", sees)
            assert asked_to_record(vm) == {"box": ("open", "open")}, asked_to_record(vm)
            now = lately(vm, "box", "heard", lambda now: hears(now) and now["delayMs"] >= 0)
            note("a microphone, until a sandbox's program has what it hears (ms)", now["delayMs"])
            assert now["delayMs"] < 150, now
            now = lately(vm, "box", "seen", sees)
            note("a camera, until a sandbox's program has what it sees (ms)", now["delayMs"])
            note("pictures of the camera a second, in a sandbox", now["ofTheCamera"])
            assert now["delayMs"] < 250, now

            # The sandbox beside it, which nobody allowed, gets nothing by any way: not its own camera's or microphone's, and no
            # device file it makes or finds opens, of the PC's or of the other's.
            listens("other")
            looks("other")
            lately(vm, "other", "heard", silent)
            lately(vm, "other", "seen", dark)
            tried = vm.run(f"""docker exec intentic-sandbox-other /bin/busybox sh -c '
cd /tmp; /bin/busybox mkdir -p dev; /bin/busybox mount -t devtmpfs none dev || exit 9
for at in dev/{own} dev/{cameras["box"]} dev/snd/* dev/bus/usb/*/*; do echo "$at $(/bin/call looks $at)"; done
/bin/busybox mknod own c $(/bin/busybox cat /sys/class/video4linux/{own}/dev | /bin/busybox tr : " ") && echo "own $(/bin/call looks own)"' 2>&1""", check=False)
            print("    " + tried.replace("\n", "\n    "))
            lines = tried.splitlines()
            assert len(lines) >= 8 and all("not permitted" in line for line in lines), tried
            # Nor does one that is allowed get past its own two.
            said = vm.run(f"docker exec intentic-sandbox-box /bin/busybox sh -c 'cd /tmp; /bin/busybox mknod own c $(/bin/busybox cat /sys/class/video4linux/{own}/dev | /bin/busybox tr : \" \") && /bin/call looks own' 2>&1", check=False)
            assert "not permitted" in said, said
            answers(False)
            time.sleep(2)
            lately(vm, "other", "heard", silent)
            lately(vm, "other", "seen", dark)
            assert asked_to_record(vm) == {"box": ("open", "open")}, asked_to_record(vm)

            # Another microphone in use, that one unplugged, and the camera unplugged and back. The programs go on.
            microphone("second", 9000)
            lately(vm, "box", "heard", lambda now: 8000 < now["loudest"] < 10000)
            vm.run(session(f"pw-cli destroy {nodes()['second']['id']}"))
            lately(vm, "box", "heard", hears)
            # The sound server holds it, and lets go when the kernel says that it is gone. One that is only made up waits for that.
            vm.run(session(f"pw-cli destroy {next(one['id'] for one in nodes().values() if one['info']['props'].get('api.v4l2.path') == f'/dev/{own}' and 'media.class' in one['info']['props'])}"))
            vm.run("echo q > /var/tmp/p/hand")
            vm.until(f"! test -e /dev/{own}", 5)
            lately(vm, "box", "seen", dark)
            vm.run("(/var/tmp/p/call camera < /var/tmp/p/hand > /var/tmp/p/camera 2>&1 &)")
            lately(vm, "box", "seen", sees, 20)

            # A sleep, from which the machine comes back locked. The call goes on.
            vm.run("os sleep 20 > /var/tmp/p/slept 2>&1 &")
            slept(vm)
            woken(vm, 60)
            lately(vm, "box", "heard", lambda now: now["loudest"] > 8000)
            lately(vm, "box", "seen", sees)
            if vm.run("pgrep -x swaylock || true"):
                vm.type("4711\n")
                vm.until("! pgrep -x swaylock", 20)

            # A press on the sandbox's sign in the bar ends it at once, and nobody is asked about what goes on.
            presses_recording(vm)
            began = time.time()
            vm.until(session("pw-cli ls Node > /tmp/nodes; ! grep -q intentic-sandbox- /tmp/nodes"), 5, 0.02)
            note("ended from the bar, until nothing of this machine's is open for the sandbox", time.time() - began)
            lately(vm, "box", "heard", silent)
            lately(vm, "box", "seen", dark)
            time.sleep(3)
            assert asked_to_record(vm) == {} and not [name for name in nodes() if "sandbox" in str(name)], asked_to_record(vm)
            # The next time it asks. Whoever looks again gets no picture from before, whose time a recorder would begin at.
            vm.run("docker exec intentic-sandbox-box /bin/busybox pkill call")
            time.sleep(2)
            listens("box")
            looks("box")
            time.sleep(3)
            first = json.loads(vm.run("docker exec intentic-sandbox-box /bin/busybox head -n 1 /tmp/seen"))
            assert 0 <= first["oldestMs"] < 500 and first["pictures"] > 0, first
            answers(False)
            time.sleep(1)
            lately(vm, "box", "heard", silent)
            lately(vm, "box", "seen", dark)

            # An agent's yes is none, and the owner's is heard where the program is.
            said = vm.run(session("INTENTIC_AGENT_COMMAND=1 ic os devices allow box --microphone") + " 2>&1", check=False)
            assert "came from an agent" in said, said
            lately(vm, "box", "heard", silent)
            vm.run(session("ic os devices allow box --microphone") + " 2>&1")
            lately(vm, "box", "heard", lambda now: now["loudest"] > 8000)
            vm.run(session("ic os devices deny box --microphone") + " 2>&1")
            lately(vm, "box", "heard", silent)
        except Exception:
            picture(vm, "failed")
            print(vm.run("tail -n 40 /var/log/os/session.log; cat /var/tmp/p/camera; dmesg | tail -20", check=False))
            raise
        vm.run("docker rm -f intentic-sandbox-box intentic-sandbox-other")
        # Their cameras go with them.
        vm.until("test $(grep -l 'Intentic camera' /sys/class/video4linux/*/name | wc -l) = 0", 20)
        off(vm)


def test_built_in_camera():
    """On the desktop `desktop` installed: a laptop's camera that is not on USB is one camera to a page and to an app in a sandbox, in
    colour and only while somebody looks. The kernel's made-up sensors stand in for a real one."""
    folder, page = work / "desktop", person.Page()
    site, own = "http://localhost:8099", "/var/home/intentic/.local/share/dev.intentic.desktop/browser"
    args = [*USB_ONLY, "-device", "usb-kbd,bus=xhci.0", "-device", "usb-mouse,bus=xhci.0"]
    with VM(folder, [("main", folder / "disk.img", "nvme")], args=args) as vm:
        started(vm)
        vm.until("test -S /run/user/1000/sway.sock", 60)
        vm.until(f"{SWAY} -t get_tree | grep -q intentic", 90)
        unlocks(vm)
        # Without such a camera nothing of it is there: no driver, no library, no process, no file.
        vm.until("pgrep -x wireplumber && pgrep -f '[b]rowser-engine/intentic-browser'", 60)
        time.sleep(3)
        assert vm.run("lsmod | grep -cE '^(ipu|intel_ipu|vimc|ov[0-9]|hi556|ivsc|v4l2_fwnode|v4l2_cci)' || true") == "0", vm.run("lsmod")
        assert not vm.run("grep -l libcamera /proc/[0-9]*/maps 2> /dev/null; pgrep -f '[i]ntentic-capture own'; ls /run/os/cameras 2> /dev/null; true")
        # The real drivers load, every one, and find nothing to do here.
        drivers = vm.run("cd /usr/lib/modules/*/kernel/drivers; find media/i2c media/pci/intel staging/media media/platform/amd platform/x86/intel/int3472 . -name '*.ko' | grep -E '^[^.]|(mei-vsc|ljca|usbio)[^/]*$' | sed 's|.*/||; s|\\.ko$||' | sort -u").split()
        assert len(drivers) > 25, drivers
        vm.run(f"for one in {' '.join(drivers)}; do modprobe -q -- $one || exit 1; done")
        loaded = vm.run("cut -d ' ' -f 1 /proc/modules").split()
        assert not [one for one in drivers if one.replace("-", "_") not in loaded], (drivers, loaded)
        vm.run("sleep 1; ! test -e /run/os/cameras")

        # Three sensors, which is how many the kernel makes up, before the session that is to have them starts.
        vm.run(f"rm -rf /var/tmp/p; mkdir -p /var/tmp/p {own}; cd /var/tmp/p; wget -q {served()}/tools/call; chmod 755 . call; echo '{{\"{site}\":{{\"camera\":\"allow\"}}}}' > {own}/permissions.json; chown -R 1000:1000 {own}/permissions.json")
        vm.run("rm -f /var/lib/intentic-os/devices-allowed.json; docker rm -f intentic-sandbox-box 2> /dev/null; modprobe -q -- vimc")
        vm.until("test $(grep -c . /run/os/cameras) = 3", 10)
        made = dict(line.split() for line in vm.run("cat /run/os/cameras").splitlines())
        assert sorted(made) == ["32", "33", "34"], made
        was = vm.run("pgrep -ox sway")
        vm.run("pkill -x sway")
        vm.until(f"pgrep -ox sway | grep -vx {was} && test -S /run/user/1000/sway.sock && {SWAY} -t get_tree | grep -q intentic", 90)
        unlocks(vm)
        try:
            # Who may have what: the owner's programs the parts, the browser's account only the made one.
            said = vm.run("stat -c '%n %U %G %a' /dev/media* /dev/v4l-subdev* /dev/video*")
            print("    " + said.replace("\n", "\n    "))
            assert all(line.split()[1:] == (["root", "video", "660"] if line.split()[0].startswith("/dev/video3") else ["root", "intentic", "660"]) for line in said.splitlines()), said
            assert not [line for line in said.splitlines() if re.match(r"/dev/video([0-9]|[12][0-9]) ", line)], "a raw camera has a webcam's number"
            vm.until(f"grep -q YUYV /sys/class/video4linux/video32/format", 60)
            cameras = lambda: {name: one for name, one in sound_nodes(vm).items() if one["info"]["props"].get("media.class") == "Video/Source"}
            there = cameras()
            assert len(there) == 3 and all(one["info"]["props"]["device.api"] == "libcamera" for one in there.values()), there
            rests = lambda: all(one["info"]["state"] == "suspended" for one in cameras().values()) and not vm.run("pgrep vimc || true")
            assert rests(), cameras()

            # A page.
            vm.run(f"mkdir -p /tmp/site; cat > /tmp/site/index.html << 'END'\n{person.PAGE.decode()}\nEND\nbusybox httpd -p 127.0.0.1:8099 -h /tmp/site")
            opens(vm, page, f"camera=1&who=owner&to=http://10.0.2.2:{page.port}", site)
            labels = page.wait("owner", "cameras", timeout=90)
            assert labels == ["Built-in camera", "Built-in camera 2", "Built-in camera 3"], labels
            seen = page.wait("owner", "camera", lambda now: isinstance(now, str) or now["pictures"] >= 5 and bars(now["bars"]), timeout=30)
            picture(vm, "a page with the camera")
            assert not isinstance(seen, str) and seen["size"] == [1280, 720], seen
            note("a built-in camera's pictures a second, in a page", seen["pictures"])
            print("   ", seen)
            assert not rests(), "a page has pictures and the camera rests"
            # Its light is out soon after the last one looked.
            person.move(vm, 4, 4)
            vm.type("h")
            page.wait("owner", "hung up")
            began = time.time()
            while not rests():
                assert time.time() < began + 10, cameras()
                time.sleep(0.2)
            note("a built-in camera, until it rests after the last look (s)", time.time() - began)

            # An app in a sandbox, by its own way.
            vm.until("os services | grep -q '\"name\":\"engine\",\"state\":\"up\"'", 40)
            container(vm)
            recording_box(vm, "box")
            # A camera to programs once somebody can give it a picture.
            vm.until("for one in /run/intentic/camera/box/video*; do grep -q YUYV \"/sys/class/video4linux/${one##*/}/format\"; done", 20, 0.2)
            vm.run(as_an_app("box", LOOKS, "-d"))
            lately(vm, "box", "seen", lambda now: now.get("pictures", 0) >= 8 and not bars(now["bars"], yuv=True))
            assert rests(), "nobody allowed it, and the camera does not rest"
            answers_recording(vm, True)
            now = lately(vm, "box", "seen", lambda now: now.get("pictures", 0) >= 5 and bars(now["bars"], yuv=True), 20)
            note("a built-in camera's pictures a second, in a sandbox", now["pictures"])
            print("   ", now)
            vm.run("docker rm -f intentic-sandbox-box")
            time.sleep(4)
            assert rests(), cameras()

            # What `ic os check` shows of it.
            drawn = json.loads(vm.run(session("ic os check --json --probe camera")))["detail"]
            assert len(set(drawn.replace("\n", ""))) >= 4, drawn

            # A driver that is taken out takes its cameras along. libcamera itself lets go only of cameras on USB: what
            # sits on a mainboard never leaves, so PipeWire's list is not looked at here.
            vm.run("echo vimc.0 > /sys/bus/platform/drivers/vimc/unbind")
            vm.until("! ls /dev/video3*", 10)
            vm.until("! grep -q . /run/os/cameras", 5)
        except Exception:
            picture(vm, "failed")
            print(vm.run("tail -n 60 /var/log/os/session.log; cat /run/os/cameras; cat /run/user/1000/camera-without-picture; dmesg | tail -20", check=False))
            raise
        off(vm)


def unlocks(vm):
    if vm.run("pgrep -x swaylock || true"):
        vm.type("4711\n")
        vm.until("! pgrep -x swaylock", 20)


def bars(seen, yuv=False):
    """Whether eight colours are white, yellow, cyan, green, magenta, red, blue and black, one darker than the one before it."""
    if yuv:
        seen = [(y + 1.4 * (v - 128), y - .34 * (u - 128) - .71 * (v - 128), y + 1.77 * (u - 128)) for y, u, v in seen]
    high = [[light > sum(each) / 3 + 15 for light in each] for each in seen]
    return [each for each in high[1:7]] == [[True, True, False], [False, True, True], [False, True, False], [True, False, True], [True, False, False], [False, False, True]] and sum(seen[0]) > sum(seen[7]) + 200


def inner(vm):
    """The screen as its session has it: ic's word on it, and whether any monitor is lit."""
    said = json.loads(vm.run(session("ic os power state --json 2> /dev/null")))
    said["lit"] = any(output.get("power") for output in json.loads(vm.run(f"{SWAY} -t get_outputs -r")))
    return said


def rests(vm, dark, locked, limit=30):
    """Until the screen is dark or lit, locked or not, and says so itself."""
    until = time.time() + limit
    while True:
        now = inner(vm)
        if (now["screen"] == "dark", now["lit"], now["locked"]) == (dark, not dark, locked):
            return now
        assert time.time() < until, f"dark {dark} and locked {locked} was wanted: {now}; {vm.run('tail -n 20 /var/log/os/rest.log /var/log/os/session.log', check=False)}"
        time.sleep(0.2)


HANDS = pathlib.Path(__file__).parent / "hands.py"
# A page in the sandbox's own browser, drawn through its DevTools as an agent sees it, and how long the drawing took.
SHOT = """const [port, name] = process.argv.slice(2);
const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((each) => each.type === 'page');
const way = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((open) => (way.onopen = open));
const began = Date.now();
way.send(JSON.stringify({ id: 1, method: 'Page.captureScreenshot', params: { format: 'png' } }));
const said = await new Promise((done, fail) => { way.onmessage = (heard) => done(JSON.parse(heard.data)); setTimeout(() => fail(new Error('no picture in 10 s')), 10000); });
console.log(JSON.stringify({ took: Date.now() - began, bytes: Buffer.from(said.result?.data ?? '', 'base64').length, error: said.error?.message }));
process.exit(0);"""


def test_rest():
    """On the desktop `windows` installed: the screen goes dark and locks, by itself, the button and the lid, and nothing an
    agent does notices. Then the machine sleeps and its own clock wakes it for what a sandbox on it has planned."""
    folder, page = work / "windows", person.Page()
    box = lambda command: f"docker exec intentic-sandbox-box {command}"
    beats = f"http://10.0.2.2:{page.port}/?beat=1&who="
    args = [*USB_ONLY, "-device", "usb-kbd,bus=xhci.0", "-device", "usb-mouse,bus=xhci.0"]
    with VM(folder, [("main", folder / "disk.img", "nvme")], memory=6144, args=args, sleeps=True) as vm:
        vm.ready()
        vm.until("test -S /run/user/1000/sway.sock", 60)
        # A run of this that broke off may have left the box asleep. The device's agent would start it, and none runs here.
        vm.until("docker ps", 60, 0.5)
        print("    " + vm.run(owner("ic sandbox wakes --json") + " 2>&1", 300), flush=True)
        vm.until(HEALTHY, 240, 0.5)
        vm.until("docker exec intentic-sandbox-box sh -c 'test -S /run/intentic/screen/wayland-0'", 30)
        try:
            if inner(vm)["locked"]:
                # Its disk is one that a run of this before has left with a PIN.
                person.press(vm, "shift")
                vm.type("4711\n")
                rests(vm, dark=False, locked=False)
                vm.run(session("ic os power set --dark-after 5"))
            vm.run(owner("echo 4711 | XDG_RUNTIME_DIR=/run/user/1000 ic os lock set-pin"))
            # The three kinds of window an agent works in: Intentic Browser's own, a sandbox's on this screen, and one on the
            # sandbox's own.
            chromium = "--no-first-run --user-data-dir=/tmp/{0} --remote-debugging-port={1} '" + beats + "{2}'"
            # What a run of this before left in the same container goes first.
            within = f"""rm -rf /tmp/.X77-lock /tmp/.X11-unix/X77 /tmp/in
Xvfb :77 -screen 0 1280x800x24 &
until [ -S /tmp/.X11-unix/X77 ]; do sleep 0.2; done
DISPLAY=:77 exec "$(ls -d $HOME/.cache/ms-playwright/chromium-*/chrome-linux*/chrome | head -1)" --no-sandbox --ozone-platform=x11 {chromium.format("in", 9334, "inside")}"""
            for name, body in (("shot.mjs", SHOT.encode()), ("hands.py", HANDS.read_bytes()), ("within.sh", within.encode())):
                vm.run(f"echo {base64.b64encode(body).decode()} | base64 -d > /var/tmp/{name}")
            vm.run("docker cp /var/tmp/within.sh intentic-sandbox-box:/tmp/within.sh")
            vm.run("docker cp /var/tmp/shot.mjs intentic-sandbox-box:/tmp/shot.mjs")
            vm.run("docker exec -d intentic-sandbox-box sh /tmp/within.sh")
            opens(vm, page, "beat=1&who=owner")
            for who in ("inside", "owner"):
                page.wait(who, "beat", timeout=240)
            front = ["owner"]

            def reads(name):
                """The owner opens another page, which is the one in front."""
                opens(vm, page, f"beat=1&who={name}")
                page.wait(name, "beat", lambda said: said["frames"] > 5, timeout=30)
                front[0] = name

            vm.run("docker exec -d intentic-sandbox-box on-screen chromium " + chromium.format("out", 9333, "window"))
            page.wait("window", "beat", timeout=240)
            # It opens behind what the owner reads, where nothing is asked to draw, dark or not. The owner looks at it.
            until = time.time() + 60
            while page.beats("window", 2)[1] < 5:
                assert time.time() < until, "the sandbox's window does not come to the front"
                person.press(vm, "ctrl", "9")
            front[0] = "window"
            shot = lambda port: json.loads(vm.run(box(f"node /tmp/shot.mjs {port}"), 30))
            everyone = {}

            def goes_on(where):
                """The page in front, and the one on the sandbox's own screen, as awake as with the screen on."""
                found = {who: page.beats(who, 4) for who in (*front, "inside")}
                shots = {port: shot(port) for port in (9333, 9334)}
                print(f"    {where}: ticks and frames a second {found}, DevTools pictures {shots}", flush=True)
                before = everyone.setdefault(front[0], found)
                for who, (ticks, frames) in found.items():
                    # A page nobody is shown runs its timers once a second and draws once a second or never. How far above that
                    # this machine gets, drawing with its processor, is its host's to say.
                    assert ticks > 5 and frames > 5, f"{where}, {who}: {found} after {before}"
                assert all(one["bytes"] > 1000 and one["took"] < 5000 for one in shots.values()), shots

            goes_on("lit")
            assert rests(vm, dark=False, locked=False)["darkAfterMinutes"] == 5
            # The power button, pressed for a moment: dark and locked, and the machine is not off.
            vm.qmp("system_powerdown")
            rests(vm, dark=True, locked=True)
            picture(vm, "dark")
            goes_on("dark and locked, by the button")
            window = json.loads(vm.run(f"{SWAY} -t get_tree -r"))
            look, ids = [window], {}
            while look:
                node = look.pop()
                look += node["nodes"] + node["floating_nodes"]
                if node.get("foreign_toplevel_identifier"):
                    ids[node["name"]] = node["foreign_toplevel_identifier"]
            for name, one in ids.items():
                size = int(vm.run(session(f"timeout 10 grim -T {one} /tmp/shot.png && stat -c %s /tmp/shot.png")))
                print(f"    the picture of {name!r}, dark and locked: {size} bytes", flush=True)
                assert size > 3000, name
            # A program of the owner's cannot type the PIN, and the owner can.
            hands = "docker run --rm -i --privileged --network none -e XDG_RUNTIME_DIR=/r -e WAYLAND_DISPLAY=$(basename $(ls -d /run/user/1000/wayland-? | head -1)) -v /run/user/1000:/r -v /var/tmp/hands.py:/hands.py:ro --user 1000 --entrypoint python3 " + SANDBOX + " /hands.py "
            assert "typed" in vm.run(hands + "4711")
            time.sleep(3)
            assert inner(vm)["locked"], "a program typed the PIN"
            person.press(vm, "shift")
            rests(vm, dark=False, locked=True)
            goes_on("lit and locked")
            picture(vm, "locked")
            vm.type("9999\n")
            time.sleep(3)
            assert inner(vm)["locked"]
            vm.type("4711\n")
            rests(vm, dark=False, locked=False)
            # Unlocked, the same program types where the keys go, so the lock is what refused it.
            assert "typed" in vm.run(hands + "1")
            # With nobody there, and a page of the owner's own in front.
            reads("news")
            goes_on("lit again")
            vm.run(session("ic os power set --dark-after 1"))
            began = time.time()
            rests(vm, dark=True, locked=True, limit=90)
            note("nobody there, to dark", time.time() - began)
            goes_on("dark and locked, with nobody there")
            person.move(vm, 60, 60)
            rests(vm, dark=False, locked=True)
            vm.type("4711\n")
            rests(vm, dark=False, locked=False)
            # What fills the screen keeps it on, and so does a film that does not.
            for keep, let_go in ((lambda: vm.run(f"{SWAY} '[title=\"Intentic Browser\"] fullscreen enable'"), lambda: vm.run(f"{SWAY} '[title=\"Intentic Browser\"] fullscreen disable'")),
                                 (lambda: (opens(vm, page, "film=1&who=film"), page.wait("film", "film", lambda said: said == "plays")), lambda: person.press(vm, "ctrl", "w"))):
                keep()
                time.sleep(75)
                assert (inner(vm)["screen"], inner(vm)["locked"]) == ("on", False)
                let_go()
            # The lid, of a laptop. It is the machine's own: no container may make one.
            reads("mail")
            vm.run(f"cd /var/tmp; rm -f pad lid; wget -q {served()}/tools/pad; chmod +x pad; mkfifo lid; (sleep 100000 > lid &); (./pad lid < lid > lid.log 2>&1 &)")
            vm.until("grep -q open /run/os/lid", 30)
            vm.run("echo closed > /var/tmp/lid")
            rests(vm, dark=True, locked=True)
            goes_on("dark and locked, by the lid")
            vm.run("echo open > /var/tmp/lid")
            rests(vm, dark=False, locked=True)
            vm.type("4711\n")
            rests(vm, dark=False, locked=False)
            # Asleep, and woken by the machine's own clock.
            vm.run(session("ic os power set --dark-after never"))
            vm.run("os sleep 25 > /var/tmp/slept 2>&1 &")
            slept(vm)
            began = time.time()
            woken(vm, 60)
            note("asleep until the clock", time.time() - began)
            vm.until("grep -q '\"clock\"' /var/tmp/slept", 20, 0.2)
            assert abs(float(vm.run("date +%s.%N")) - time.time()) < 3, "the clock is wrong after a sleep"
            vm.until(HEALTHY, 30, 0.5)
            page.wait("window", "beat")
            vm.until("curl -fsS -o /dev/null http://10.0.2.2:%d/" % page.port, 20, 0.5)
            goes_on("after a sleep")
            # The box asleep with something planned: the machine sleeps, wakes ahead of it, starts the box, and the screen
            # stays dark.
            print("    " + vm.run(owner("ic sandbox sleep box") + " 2>&1", 120))
            # Five minutes ahead it would stay awake: the box is started two before, the machine is awake before that, and a
            # sleep under a minute and a half is none.
            due = int(time.time() * 1000) + 7 * 60_000
            record = "/var/home/intentic/.intentic/sandbox-box.channel"
            vm.run(f"grep -v '^wake_at' {record} > /var/tmp/record; echo wake_at={due} >> /var/tmp/record; cat /var/tmp/record > {record}")
            planned = inner(vm)
            print(f"    planned: {planned}")
            vm.run(session("ic os power sleep"))
            slept(vm)
            left = due / 1000 - time.time()
            woken(vm, left + 30)
            note("woken ahead of what was planned", due / 1000 - time.time())
            vm.until("docker ps --format '{{.Names}}' | grep -q intentic-sandbox-box", 180, 1)
            now = inner(vm)
            assert now["screen"] == "dark" and now["locked"] and now["sleeping"], now
            note("the box runs again, ahead of it", due / 1000 - time.time())
            # Quiet again, it goes back to sleep by itself, until somebody comes.
            slept(vm, 600)
            vm.qmp("system_wakeup")
            woken(vm, 20)
            person.press(vm, "shift")
            rests(vm, dark=False, locked=True)
            assert inner(vm)["sleeping"] is None
        except Exception:
            picture(vm, "failed")
            print(vm.run("tail -n 60 /var/log/os/rest.log /var/log/os/session.log /run/user/1000/rest/state.json; dmesg | tail -40", check=False))
            raise
        vm.os("off")
        vm.ended(60)


def asleep(vm):
    return vm.qmp("query-status")["status"] == "suspended"


def slept(vm, limit=60):
    until = time.time() + limit
    while not asleep(vm):
        assert time.time() < until, "the machine did not go to sleep: " + vm.run("tail -n 30 /var/log/os/rest.log; dmesg | tail -20", check=False)
        time.sleep(0.2)


def woken(vm, limit):
    until = time.time() + limit
    while asleep(vm):
        assert time.time() < until, "nothing woke the machine"
        time.sleep(0.2)
    vm.until("true", 30)


def test_battery():
    """On the same desktop, with a battery that is not there: it runs out, and the machine stops in order."""
    folder = work / "windows"
    with VM(folder, [("main", folder / "disk.img", "nvme")], memory=6144) as vm:
        vm.ready()
        vm.until("test -S /run/user/1000/sway.sock", 60)
        supplies = "/sys/class/power_supply"
        charge = lambda percent: vm.run(f"echo {percent} > {supplies}/BAT0/capacity")
        vm.run(f"mount -t tmpfs none {supplies} && cd {supplies} && mkdir BAT0 AC && echo Battery > BAT0/type && echo Discharging > BAT0/status && echo Mains > AC/type && echo 0 > AC/online")
        charge(40)
        assert inner(vm)["onBattery"]
        charge(4)
        time.sleep(70)
        vm.os("status")
        charge(3)
        vm.ended(240)
    with VM(folder, [("main", folder / "disk.img", "nvme")], memory=6144) as vm:
        vm.ready()
        vm.until("test -d /var/log/os", 60)
        said = vm.run("tail -n 60 /var/log/os/power.log.1 /var/log/os/power.log 2> /dev/null; ls /var/log/os", check=False)
        print("    " + said.replace("\n", "\n    "))
        vm.until(HEALTHY, 240, 0.5)
        vm.os("off")
        vm.ended(60)


def place(disk, name):
    """Where a partition of a disk of ours begins, in bytes."""
    with open(disk, "rb") as f:
        f.seek(1024)
        table = f.read(128 * 128)
    entry = next(table[i : i + 128] for i in range(0, len(table), 128) if table[i + 56 : i + 128].decode("utf-16").strip("\0") == name)
    return int.from_bytes(entry[32:40], "little") * 512


def cryptsetup(disk, words, *command):
    """Another Linux's own tool, on the data partition of a disk of ours."""
    part = disk.with_suffix(".data")
    # The header and the keys; the data behind them is not looked at.
    with open(disk, "rb") as f, open(part, "wb") as t:
        f.seek(place(disk, "intentic-data"))
        t.write(f.read(16 << 20))
        t.truncate(64 << 20)
    r = subprocess.run([*WRAP, CRYPTSETUP, *command, inside(part)], input=words, capture_output=True, text=True)
    part.unlink()
    return r


def taught(vm):
    """Until the chip knows this start. The machine waits for its disk on the way there, as long as the host is busy with its own."""
    vm.until("dmesg | grep -q 'the chip opens the disk again'", 90)


def test_keys():
    """The disk opens for this machine and for the paper key, and for nothing else."""
    folder = work / "stick"
    recovery = (folder / "recovery").read_text()
    dump = cryptsetup(folder / "disk.img", "", "luksDump")
    # The chip's slot is quick, and the recovery key's as slow as a passphrase's: its 80 bits are all there is to guess.
    assert dump.returncode == 0 and dump.stdout.count("argon2id") == 1 and re.search(r"Memory:\s+262144\n", dump.stdout) and "intentic-tpm2" in dump.stdout, dump
    assert re.fullmatch(r"([CBDEFGHIJKLNRTUV]{5}-){4}[CBDEFGHIJKLNRTUV]{5}", recovery), recovery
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
    copied(folder / "disk.img", other / "disk.img")
    with VM(other, [("main", other / "disk.img", "nvme")]) as vm:
        vm.ready()
        vm.until("test -e /run/os/locked", 20)
        s = status(vm)
        assert s["locked"] and not vm.run("ls /var/lib 2> /dev/null || true"), s
        assert "Refused" in vm.run("echo cccccccc | os unlock", check=False)
        assert vm.run(f"echo {recovery} | os unlock") == '"Done"'
        taught(vm)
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


def meets(vm):
    """Has the start come to its verdict just as the install moves over to the disk, by keeping the engine's answer back until then."""
    door = "/run/os/engine/docker.sock"
    vm.run(f"""( while ! dmesg | grep -q 'init: engine up'; do sleep 0.01; done; mv {door} {door}.held
while ! ls -d /sys/block/dm-0/slaves/nvme*; do sleep 0.02; done; mv {door}.held {door} ) > /dev/null 2>&1 &""")


def test_passphrase():
    """With a passphrase the machine asks at every start, chip or not."""
    folder = work / "passphrase"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    disk = blank(folder / "disk.img", 24)
    with VM(folder, [("~stick", images / "one" / "disk.img", "usb"), ("main", disk, "nvme")]) as vm:
        vm.ready()
        meets(vm)
        began = time.time()
        recovery = install(vm, "/dev/nvme0n1", "correct horse battery")
        note("install with a passphrase", time.time() - began)
        assert len(recovery) == 29
        vm.until("test -d /var/lib/os && ! test -e /run/os/installing", 60)
        assert not vm.run("cat /run/os/install-failed 2> /dev/null || true"), say(vm)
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
        # A recovery key read wrong is no passphrase either, and which group it is helps more.
        typo = recovery[:13] + ("C" if recovery[13] != "C" else "B") + recovery[14:]
        vm.type(typo + "\n")
        reads(vm, "Group 3 does not match.", timeout=20)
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


def off(vm):
    """Off in order, once this start counts as one that worked. The tests share a disk, and three starts in a row that ended
    before that bring up the recovery menu, where the next test finds nothing running."""
    worked(vm)
    vm.os("off")
    vm.ended()


def worked(vm):
    vm.until("test -e /run/os/works", 60)


def again(vm):
    """A restart in order, until the data is there again."""
    worked(vm)
    vm.os("restart")
    vm.restarted()
    vm.until("test -d /var/lib/os", 20)


def test_disk():
    """The installed disk starts by itself, with what was kept on it."""
    folder = work / "stick"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        note("disk to a shell", started(vm))
        shares(vm)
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
        off(vm)


MARKED = "docker run --rm -v intentic-workspace-box:/w tiny /bin/busybox"


def engine(vm):
    vm.until("os services | grep -q '\"name\":\"engine\",\"state\":\"up\"'", 60)


def test_repair():
    """A PC whose system is ruined gets it back from a stick, with every file, volume and setting where it was."""
    folder = work / "repair"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    disk = blank(folder / "disk.img", 24)
    empty = blank(folder / "empty.img", 24)
    with VM(folder, [("~stick", images / "one" / "disk.img", "usb"), ("main", disk, "nvme"), ("other", empty, "virtio")]) as vm:
        vm.ready()
        assert "no Intentic OS" in vm.os("repair", "/dev/vda", check=False)["Refused"]["why"]
        recovery = install(vm, "/dev/nvme0n1")
        vm.until("test -d /var/lib/os && ! test -e /run/os/installing", 90)
        engine(vm)
        container(vm)
        # What a sandbox lives in is a volume of the engine's.
        vm.run("docker volume create intentic-workspace-box; " + MARKED + " sh -c 'echo work > /w/note'")
        vm.run("echo kept > /var/home/intentic/note; os timezone Asia/Tokyo; sync")
        assert "install stick" in vm.os("repair", "/dev/vda", check=False)["Refused"]["why"]
        vm.os("off")
        vm.ended()
    empty.unlink()
    # The boot partition is not one any more, and the system is full of holes.
    with open(disk, "r+b") as f:
        for name, bytes in (("intentic-boot", 1 << 20), ("intentic-root-a", 64 << 20)):
            f.seek(place(disk, name))
            f.write(os.urandom(bytes))
    with VM(folder, [("~stick", images / "two" / "disk.img", "usb"), ("main", disk, "nvme")]) as vm:
        vm.ready()
        english(vm)
        reads(vm, "Intentic OS and what you keep on it")
        vm.type("1\n")
        shows(vm, "keep every file")
        began = time.time()
        vm.type("1\n")
        shows(vm, "Take the stick out", 200)
        note("a system put back from the stick", time.time() - began)
        print("    " + screen(vm).strip().replace("\n", "\n    "))
        vm.qmp("device_del", id="dev-stick")
        time.sleep(1)
        vm.type("\n")
        vm.restarted()
        # Another version than the one that locked the disk, so the key is asked for, once.
        vm.until("test -e /run/os/locked", 30)
        vm.type(recovery + "\n")
        vm.until("test -d /var/lib/os", 30)
        assert version(vm) == "2099.12.2.0"
        assert vm.run("cat /var/home/intentic/note") == "kept" and vm.run("date +%Z") == "JST"
        engine(vm)
        assert vm.run(MARKED + " cat /w/note", 60) == "work"
        s = status(vm)
        assert [(x["release"] or {}).get("version") for x in s["slots"] if x["running"]] == ["2099.12.2.0"] and s["guard"] == "chip", s
        taught(vm)
        vm.os("restart")
        vm.restarted()
        vm.until("test -d /var/lib/os", 30)
        assert not vm.run("ls /run/os/locked 2> /dev/null || true")
        vm.os("off")
        vm.ended()
    # A stick with the version that is damaged on the disk starts from the stick all the same. The lock knows this version, so
    # nobody is asked for anything.
    with open(disk, "r+b") as f:
        f.seek(place(disk, "intentic-root-a"))
        f.write(os.urandom(64 << 20))
    with VM(folder, [("~stick", images / "two" / "disk.img", "usb"), ("main", disk, "nvme")]) as vm:
        vm.ready()
        shows(vm, "Language:")
        assert vm.os("repair", "/dev/nvme0n1", timeout=200) == "Done"
        print(say(vm, ".*back on"))
        vm.os("off")
        vm.ended()
    with VM(folder, [("main", disk, "nvme")]) as vm:
        started(vm)
        assert vm.run("cat /var/home/intentic/note") == "kept" and version(vm) == "2099.12.2.0"
        vm.os("off")
        vm.ended()


def test_recovery():
    """The recovery menu: asked for, from the firmware's menu, after starts that were cut off, and when the disk cannot be read."""
    folder = work / "recovery"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    disk = blank(folder / "disk.img", 24)
    with VM(folder, [("~stick", images / "one" / "disk.img", "usb"), ("main", disk, "nvme")]) as vm:
        vm.ready()
        install(vm, "/dev/nvme0n1")
        vm.until("test -d /var/lib/os && ! test -e /run/os/installing", 90)
        vm.run("echo kept > /var/home/intentic/note; sync")
        vm.os("off")
        vm.ended()
    main = [("main", disk, "nvme")]
    with VM(folder, main) as vm:
        started(vm)
        assert vm.os("recovery") == "Done"
        vm.os("restart")
        vm.restarted()
        shows(vm, "Number:")
        print("    " + screen(vm).strip().replace("\n", "\n    "))
        # Nothing of the data is used until somebody has chosen.
        assert "asked to stop here" in screen(vm) and "waiting" in vm.run("os services | grep -o 'engine\",\"state\":\"[a-z]*'")
        assert "instead of" not in screen(vm), screen(vm)
        vm.type("1\n")
        engine(vm)
        # Chosen in the firmware's menu.
        entry = vm.run(OURS.replace("[ab]", "recovery")).split()
        assert len(entry) == 1, entry
        vm.run(f"printf '\\007\\000\\000\\000\\x{entry[0][6:8]}\\x{entry[0][4:6]}' > /sys/firmware/efi/efivars/BootNext-8be4df61-93ca-11d2-aa0d-00e098032b8c")
        vm.os("restart")
        vm.restarted()
        shows(vm, "Number:")
        assert "asked to stop here" in screen(vm), screen(vm)
        # With nothing wrong, checking the disk leads back to the menu.
        vm.type("2\n")
        shows(vm, "(?s)in order.*Number:", 60)
        # And a file system without its beginning, which is what a start would find.
        vm.run("d=$(cat /run/os/data-device); umount /var; umount /data; dd if=/dev/zero of=$d bs=4096 count=1 conv=fsync; echo 3 > /proc/sys/vm/drop_caches")
        vm.type("1\n")
        shows(vm, "(?s)cannot be read.*Number:", 20)
        print("    " + screen(vm).strip().replace("\n", "\n    "))
        assert "Which disk" not in screen(vm)
        vm.type("1\n")
        vm.until("test -d /var/lib/os && test -e /run/os/data", 60)
        assert vm.run("cat /var/home/intentic/note") == "kept"
        engine(vm)
        # The system beside it, by its version.
        fetch(vm, "two")
        assert vm.os("stage", "/var/tmp/r", timeout=60, check=False) == "Done"
        vm.os("restart")
        vm.restarted()
        vm.until("dmesg | grep -q 'the new system stays'", 90)
        assert version(vm) == "2099.12.2.0"
        vm.os("off")
        vm.ended()
    for turn in range(3):
        with VM(folder, main) as vm:
            started(vm)
            vm.until(f"grep -qx {turn + 1} /var/lib/os/starts", 10)
            time.sleep(1)
            assert not vm.run("ls /run/os/recovery 2> /dev/null || true"), turn
    with VM(folder, main) as vm:
        vm.ready()
        shows(vm, "Number:")
        assert "did not get as far" in screen(vm) and "version 2099.12.1.0 instead of 2099.12.2.0" in screen(vm), screen(vm)
        vm.type("2\n")
        vm.restarted()
        vm.until("test -d /var/lib/os", 30)
        assert version(vm) == "2099.12.1.0"
        # What works now is what is started when all else is lost, and a start that goes on working is forgotten.
        vm.until("dmesg | grep -q 'this system stays'", 90)
        vm.until("! test -e /var/lib/os/starts", 90, 1)
        # Nobody there: it goes on by itself.
        vm.run("echo 3 > /var/lib/os/starts; sync")
        vm.qmp("system_reset")
        vm.restarted()
        shows(vm, "Number:")
        note("a start that waited for nobody", vm.until("test -e /run/os/data", 90, 0.5))
        engine(vm)
        vm.os("off")
        vm.ended()


def test_new_engine():
    """A container engine that cannot read what it wrote about its containers, whichever system runs: the recovery menu
    starts it anew, and the volumes keep their files."""
    folder = work / "recovery"
    menu = r"(?m)^ +(\d)  Start with a new container engine"
    read = "docker run --rm -v work:/w tiny /bin/busybox cat /w/file"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        started(vm)
        engine(vm)
        container(vm)
        vm.run("docker volume create --label sandbox=box work; docker run --rm -v work:/w tiny /bin/busybox sh -c 'echo mine > /w/file'; docker create --name box tiny /bin/busybox true > /dev/null && sync", 60)
        # Docker takes connections in both and never answers one: it ends again and again itself, or waits for containerd, which does.
        known, images_of_it = "/var/lib/containerd/io.containerd.metadata.v1.bolt/meta.db", "/var/lib/containerd"
        for there, instead, away in (known, "mkdir", "rmdir"), (images_of_it, "touch", "rm"):
            vm.run(f"mv {there} {there}.kept; {instead} {there}; sync")
            vm.os("restart")
            vm.restarted()
            vm.until("test -e /var/lib/os/engine-failed", 60, 1)
            assert not vm.run("ls /run/os/works 2> /dev/null || true"), "a start without an engine counts as a good one"
            note(f"no engine, without {there}, found out after", float(vm.run("cut -d' ' -f1 /proc/uptime")))
            vm.run(f"{away} {there}; mv {there}.kept {there}; sync")
            vm.os("restart")
            vm.restarted()
            engine(vm)
            vm.until("! test -e /var/lib/os/engine-failed", 30)
        # The power goes while it starts, and what it wrote of its networks until then is of no use. It has them all again.
        networks = "/var/lib/docker/network/files"
        vm.until(f"! test -e {networks}/starting", 10)
        vm.run(f"docker network create mine; cd {networks}; cp local-kv.db before; touch starting; dd if=/dev/zero of=local-kv.db bs=4096 count=8 conv=notrunc,fsync; sync")
        vm.qmp("system_reset")
        vm.restarted()
        engine(vm)
        vm.until(f"! test -e {networks}/starting", 10)
        assert {"mine", "bridge"} <= set(vm.run("docker network ls --format '{{.Name}}'").split()), vm.run("docker network ls")
        assert vm.run("docker ps -a --format '{{.Names}}'") == "box", vm.run("docker ps -a")
        for lost in (known, f"{networks}/local-kv.db"):
            vm.run(f"dd if=/dev/zero of={lost} bs=4096 count=8 conv=notrunc,fsync")
        vm.qmp("system_reset")
        vm.restarted()
        vm.until("test -e /var/lib/os/engine-failed", 180, 1)
        assert vm.os("recovery") == "Done"
        vm.os("restart")
        vm.restarted()
        shows(vm, "Number:")
        print("    " + screen(vm).strip().replace("\n", "\n    "))
        vm.type(re.search(menu, screen(vm))[1] + "\n")
        engine(vm)
        assert not vm.run("docker ps -aq; docker images -q")
        assert "box" in vm.run("docker volume inspect work"), vm.run("docker volume inspect work")
        container(vm)
        assert vm.run(read, 60) == "mine"
        assert vm.run("ls -d /var/lib/*.aside-*").split() == ["/var/lib/containerd.aside-1", "/var/lib/docker.aside-1"]
        # Once a later start has worked without them, what is left of the old engine makes room.
        vm.os("restart")
        vm.restarted()
        engine(vm)
        assert vm.run("test -e /var/lib/docker.aside-1 && echo there") == "there"
        vm.until("! ls -d /var/lib/*.aside-* 2> /dev/null", 120, 1)
        assert vm.run(read, 60) == "mine"
        vm.os("restart")
        vm.restarted()
        shows(vm, "(?s).", 5)
        vm.until("test -d /var/lib/os", 20)
        assert not vm.run("ls /run/os/recovery 2> /dev/null || true")
        vm.os("off")
        vm.ended()


def test_slow_disk():
    """A disk that takes minutes for what it still has to write gets them: the PC goes off once all is there, though its clock would have restarted it long before."""
    folder = work / "stick"
    clock = ["-global", "ICH9-LPC.noreboot=false"]
    # NVMe and SATA disks are handed much at once, and the kernel gives each write 30 s: this slow, they would have the later
    # ones called off and lost. It waits for a virtio disk as long as that takes.
    with VM(folder, [("main", folder / "disk.img", "virtio")], args=clock) as vm:
        started(vm)
        worked(vm)
        vm.until("dmesg | grep -q 'the machine restarts itself after'", 20)
        rates = dict.fromkeys(("bps", "bps_rd", "bps_wr", "iops", "iops_rd", "iops_wr"), 0)
        vm.qmp("block_set_io_throttle", id="/machine/peripheral/dev-main/virtio-backend", **rates | {"bps_wr": 1_500_000})
        # As much as may wait for a disk before whoever writes has to wait too.
        sent = vm.run("dd if=/dev/urandom of=/var/lib/os/large bs=1M count=300 2> /dev/null; sha256sum < /var/lib/os/large")
        starts, began = vm.console.data.count(b"BdsDxe: starting"), time.time()
        vm.os("off")
        vm.console.wait(rb"the disk is slow: \d+ MB are still to be written", 60)
        picture(vm, "slow")
        while vm.process.poll() is None:
            assert vm.console.data.count(b"BdsDxe: starting") == starts, "its clock restarted it on the way"
            assert time.time() - began < 600, "it never went off"
            time.sleep(0.2)
        note("off with a slow disk", time.time() - began)
        said = vm.console.data.decode(errors="replace")
        print("    " + "\n    ".join(re.findall(r"init: (.* after \d+ ms|the disk.*)", said)))
        # QEMU's clock restarts the machine once it has run out twice.
        assert int(re.search(r"the disk closed after (\d+) ms", said)[1]) > 125_000, "too quick to show anything"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        started(vm)
        assert vm.run("sha256sum < /var/lib/os/large; rm /var/lib/os/large") == sent
        was_closed(vm)
        off(vm)


def test_full_disk():
    """A disk filled to the last block, on which the engine cannot start: the next start gives it the room kept back for that."""
    folder = work / "recovery"
    full = "cd /var/home/intentic; for size in 8G 4G 2G 1G 512M 256M 128M 64M 32M 16M 8M 4M 2M 1M 512K 128K 64K 16K 4K; do for n in 1 2 3 4; do fallocate -l $size full-$size-$n 2> /dev/null || { rm -f full-$size-$n; break; }; done; done; sync; df -m /var | tail -n 1 | awk '{print $4}'"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        started(vm)
        engine(vm)
        # What was deleted before the disk was last told of it, a week ago, is no longer on the disk once this start has worked.
        vm.run("dd if=/dev/urandom of=/var/tmp/gone bs=1M count=300 2> /dev/null; sync")
        held = gigabytes([folder / "disk.img"])
        vm.run("rm /var/tmp/gone; sync; echo 1700000000 > /var/lib/os/trimmed")
        vm.until("dmesg | grep -q 'data: told the disk what is free'", 90, 1)
        freed = held - gigabytes([folder / "disk.img"])
        assert freed > 0.25, (held, freed)
        vm.until("test -e /var/lib/os/kept-back", 90, 1)
        note("kept back", vm.run("du -m /var/lib/os/kept-back"))
        assert int(vm.run(full, 60)) < 2
        assert vm.run("mkdir /var/lib/docker/one-more 2> /dev/null || echo full") == "full"
        vm.qmp("system_reset")
        vm.restarted()
        engine(vm)
        assert "the disk was full" in say(vm), say(vm)
        assert vm.run("docker run --rm -v work:/w tiny /bin/busybox cat /w/file", 60) == "mine"
        assert not vm.run("ls /var/lib/os/engine-failed /var/lib/os/kept-back 2> /dev/null || true")
        vm.run("rm /var/home/intentic/full-*")
        vm.os("off")
        vm.ended()


@functools.cache
def served():
    """The images over HTTP, at the address a machine reaches its host by, which the images also name for updates."""
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 18780), functools.partial(Files, directory=str(images)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return "http://10.0.2.2:18780"


SPOILED_AT = 50_000_000


class Files(http.server.SimpleHTTPRequestHandler):
    """Files, parts of files, and how many bytes went out. The feed is at the root and the images beside it."""

    protocol_version = "HTTP/1.1"
    sent = 0
    # The name of a file that goes out with one byte changed.
    spoiled = ""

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
            left, at = end - start, start
            while left:
                part = f.read(min(left, 1 << 20))
                if path.name == Files.spoiled and at <= SPOILED_AT < at + len(part):
                    wrong = bytearray(part)
                    wrong[SPOILED_AT - at] ^= 1
                    part = bytes(wrong)
                at += len(part)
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
        vm.until("grep -q '\"online\":true' /run/os/network.json", 15)
        # Both signatures are valid. The processor alone disqualifies this release.
        vm.run(f"mkdir -p /var/tmp/foreign; cd /var/tmp/foreign; for f in release.json release.sig release.slh.sig; do wget -q {served()}/foreign/$f || exit 1; done")
        said = vm.os("stage", "/var/tmp/foreign", check=False)
        assert f"this machine is {ARCH}" in said["Refused"]["why"], said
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
        off(vm)


SHIM = "shimaa64" if ARM else "shimx64"
OURS = f"cd /sys/firmware/efi/efivars; for f in Boot0*; do tr -d '\\0' < $f | grep -qi 'EFI.intentic.[ab].{SHIM}.efi' && echo $f; done; true"


def capitals(vm):
    """What the firmware of some PCs does to every entry at a start: the file's name is in capitals from then on."""
    # FilePath header, the UTF-16 file name including its NUL, and the end node.
    size = 4 + 2 * (len(f"\\EFI\\intentic\\a\\{SHIM}.efi") + 1) + 4
    for entry in vm.run(OURS).split():
        vm.run(f"cd /sys/firmware/efi/efivars; n=$(($(wc -c < {entry}) - {size})); cat {entry} > /tmp/e; (head -c $n /tmp/e; tail -c +$((n + 1)) /tmp/e | tr a-z A-Z) > /tmp/E; "
               f"chattr -i {entry}; dd if=/tmp/E of={entry} bs=4096; tr -d '\\0' < {entry} | grep -q 'INTENTIC.[AB].{SHIM.upper()}.EFI'")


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
            vm.restarted(patience)
            assert version(vm) != good
        else:
            time.sleep(1)
        vm.mark = len(vm.harness.data)
        started(vm, patience)
        note(f"back from {name}", time.time() - began)
        assert version(vm) == good, version(vm)
        assert vm.os("status")["Status"]["failed"]
        if name == "dead":
            # What its kernel said last is on the disk, in the order it was said, and gone from the firmware.
            # The names there are from before that, so each is asked for.
            vm.until("ls /var/log/os/crashes/*.log && [ $(cat /sys/firmware/efi/efivars/dump-type* 2> /dev/null | wc -c) = 0 ]", 30)
            said = vm.run("cat $(ls -t /var/log/os/crashes/*.log | head -n 1)")
            parts = [int(n) for n in re.findall(r"^Panic#\d+ Part(\d+)$", said, re.M)]
            assert parts and parts == list(range(len(parts), 0, -1)) and "Kernel panic - not syncing" in said, said
        off(vm)


def owner(command):
    """A command as the owner, the way the agent on the machine runs it."""
    return f"HOME=/var/home/intentic su -s /bin/sh intentic -c '{command}'"


def test_fetched():
    """The owner's tool finds a release on the channel, downloads only what changed, and the machine starts it."""
    folder = work / "stick"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        started(vm)
        served()
        if version(vm) != "2099.12.1.0":
            assert vm.os("back") == "Done"
            vm.os("restart")
            vm.restarted()
        vm.until("grep -q '\"online\":true' /run/os/network.json", 15)
        assert vm.os("status")["Status"]["release"]["version"] == "2099.12.1.0"
        s = json.loads(vm.run(owner("ic os status --json 2> /dev/null")))
        assert s["booted"]["version"] == "2099.12.1.0" and s["staged"] is None and not s["rebootRequired"], s
        s = json.loads(vm.run(owner("ic os update --check --json 2> /dev/null")))
        assert s["available"] and s["version"] == "2099.12.2.0", s
        Files.sent = 0
        began = time.time()
        print("    " + vm.run(owner("ic os update"), 120).replace("\n", "\n    "))
        note("an update fetched and put in place", time.time() - began)
        note("downloaded", f"{Files.sent / 1e6:.1f} MB")
        s = json.loads(vm.run(owner("ic os status --json 2> /dev/null")))
        assert s["staged"]["version"] == "2099.12.2.0" and s["rebootRequired"], s
        vm.run(owner("ic os reboot") + " || true", check=False)
        vm.restarted()
        assert version(vm) == "2099.12.2.0"
        vm.until("dmesg | grep -q 'the new system stays'", 90)
        s = json.loads(vm.run(owner("ic os status --json 2> /dev/null")))
        assert s["health"]["verdict"] == "green" and s["rollback"]["version"] == "2099.12.1.0", s
        vm.run(owner("ic os rollback"))
        assert json.loads(vm.run(owner("ic os status --json 2> /dev/null")))["rollbackQueued"]
        off(vm)


def test_oldest():
    """A PC with the oldest version that is still updated takes this one by its own means, with what is on it, and can go back."""
    folder = work / "oldest"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    disk = blank(folder / "disk.img", 24)
    oldest = json.loads((images / "oldest" / "release.json").read_text())["release"]["version"]
    with VM(folder, [("~stick", images / "oldest" / "disk.img", "usb"), ("main", disk, "nvme")]) as vm:
        vm.ready()
        install(vm, "/dev/nvme0n1")
        vm.until("! test -e /run/os/installing && test -d /var/lib/os", 90)
        vm.os("off")
        vm.ended()
    kept = "cat /var/home/intentic/note; docker exec busy /bin/busybox cat /kept/note; cat /var/lib/os/timezone"

    def as_it_was(vm, runs):
        assert version(vm) == runs, version(vm)
        vm.until("docker exec busy /bin/busybox true", 60)
        assert vm.run(kept).split() == ["kept", "inside", "Europe/Warsaw"], vm.run(kept)
        assert status(vm)["guard"] == "chip" and not status(vm)["failed"], status(vm)

    with VM(folder, [("main", disk, "nvme")]) as vm:
        started(vm)
        served()
        vm.until("os services | grep -q '\"name\":\"engine\",\"state\":\"up\"'", 60)
        container(vm)
        vm.run("echo kept > /var/home/intentic/note; echo Europe/Warsaw > /var/lib/os/timezone")
        vm.run('docker run -d --name busy --restart unless-stopped -v kept:/kept tiny /bin/busybox sh -c "echo inside > /kept/note; while :; do /bin/busybox sleep 1; done"', 60)
        as_it_was(vm, oldest)
        vm.until("grep -q '\"online\":true' /run/os/network.json", 15)
        print("    " + vm.run(owner("ic os update"), 120).replace("\n", "\n    "))
        vm.run(owner("ic os reboot") + " || true", check=False)
        vm.restarted()
        started(vm)
        vm.until("dmesg | grep -q 'the new system stays'", 120)
        as_it_was(vm, "2099.12.2.0")
        s = json.loads(vm.run(owner("ic os status --json 2> /dev/null")))
        assert s["health"]["verdict"] == "green" and s["rollback"]["version"] == oldest, s
        vm.run(owner("ic os rollback"))
        vm.run(owner("ic os reboot") + " || true", check=False)
        vm.restarted()
        started(vm)
        as_it_was(vm, oldest)
        off(vm)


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
        off(vm)


def test_nvidia():
    """Without a card of NVIDIA's nothing of its driver is loaded; the driver itself fits this kernel, and a container gets
    what the engine's list says."""
    folder = work / "stick"
    with VM(folder, [("main", folder / "disk.img", "nvme")]) as vm:
        started(vm)
        vm.until("os services | grep -q '\"name\":\"engine\",\"state\":\"up\"'", 40)
        assert not vm.run("cut -d' ' -f1 /proc/modules | grep -E 'nvidia|nouveau' || true")
        assert not vm.run("ls -d /dev/nvidia* /run/cdi/* 2> /dev/null || true")
        container(vm)
        said = vm.run("docker run --rm --gpus=all tiny /bin/busybox true 2>&1", check=False)
        assert "nvidia.com/gpu" in said, said
        # Its first steps run before it looks for a card: symbols, the signature and the kernel's checks on calls are proven.
        at = vm.run("dirname $(find /usr/lib/modules -name nvidia.ko)")
        vm.run(f"insmod {at}/nvidia.ko", check=False)
        vm.until("dmesg | grep -q 'No NVIDIA GPU found'", 10)
        # A fault's warning names its CPU; "WARNING: See https://…" is the kernel on a processor's own weaknesses.
        said = vm.run("dmesg | grep -A 5 -E 'CFI failure|UBSAN|Oops|BUG:|Unknown symbol|WARNING: .*CPU#' || true")
        assert not said, said
        # What a container is to get of it is all in the image: 32-bit programs' libraries and Windows games' DLSS are of it.
        handed = [m["hostPath"] for m in json.loads(vm.run("cat /usr/lib/nvidia/container.json"))["mounts"]]
        for one in ("lib32/libGLX_nvidia.so.0", "wine/nvngx.dll", "wine/_nvngx.dll", "wine/nvngx_dlssg.dll"):
            assert f"/usr/lib/nvidia/{one}" in handed, handed
        vm.run("test -x /usr/lib/nvidia/bin/nvidia-powerd")
        said = vm.run(f"ls -d {' '.join(handed)} 2>&1 > /dev/null || true")
        assert not said, said
        # What the base writes for a card, here with files every machine has.
        lib = "/usr/lib/nvidia/lib/libcuda.so.1"
        spec = {"cdiVersion": "0.5.0", "kind": "nvidia.com/gpu",
                "devices": [{"name": "all", "containerEdits": {"deviceNodes": [{"path": "/dev/fuse"}]}}],
                "containerEdits": {"mounts": [{"hostPath": lib, "containerPath": "/usr/lib64/libcuda.so.1", "options": ["ro", "nosuid", "nodev", "bind"]}]}}
        vm.run(f"mkdir -p /run/cdi; echo '{json.dumps(spec)}' > /run/cdi/nvidia.json")
        said = vm.run("docker run --rm --gpus=all tiny /bin/busybox ls -l /dev/fuse /usr/lib64/libcuda.so.1 2>&1")
        assert "/dev/fuse" in said and "/usr/lib64/libcuda.so.1" in said and "No such" not in said, said
        off(vm)


PARTS = "/var/lib/os/nvidia-580"
CARD = "GeForce GTX 1060 6GB"


# Whether the next start has the older driver.
HERE = owner("ic os graphics status --json 2> /dev/null") + """ | grep -q '"next":"nvidia"'"""


def older(vm):
    """What the owner's tool says of an older NVIDIA card here, or nothing."""
    return json.loads(vm.run(owner("ic os graphics status --json 2> /dev/null")))["graphics"]


def loaded(vm):
    """Which drivers this start loaded for a card of NVIDIA's: the release of NVIDIA's own, and whether nouveau. The modules stay
    when they let go of a card."""
    vm.until("test -e /run/os/devices", 60)
    release = re.search(r"Module(?: for x86_64)? +([0-9.]+) ", vm.run("cat /proc/driver/nvidia/version 2> /dev/null || true"))
    return release[1] if release else "", bool(vm.run("grep -o '^nouveau ' /proc/modules || true"))


def of_image(vm, file):
    return json.loads(vm.run(f"cat /usr/lib/os/nvidia-580/{file}"))


def whole(vm):
    """The kernel found no fault in what it ran, and the rest of the machine is as it is without such a card."""
    said = vm.run("dmesg | grep -A 5 -E 'CFI failure|UBSAN|Oops|BUG:|Unknown symbol|LoadPin.*denied|WARNING: .*CPU#' || true")
    assert not said, said
    vm.until("os services | grep -q '\"name\":\"engine\",\"state\":\"up\"'", 60)


def test_older_card():
    """Each NVIDIA card gets the driver that knows its number, and the installer says what an older one will do. While that one's
    driver cannot be fetched, nouveau has it. The cards are emulated and draw nothing: which driver starts them is all there is to see."""
    folder = work / "stick"
    disk = ("main", folder / "disk.img", "nvme")
    with VM(folder, [disk]) as vm:
        started(vm)
        vm.run(f"rm -rf {PARTS}/*")
        mine = of_image(vm, "part.json")["version"]
        assert older(vm) is None
        off(vm)
    for kind, newer, nouveau, says in (
        (older_card.RTX_2060, True, False, None),
        (older_card.GTX_780, False, True, {"card": "", "id": "10de:1004", "driver": "nouveau", "next": "none"}),
        (older_card.GTX_1060, False, True, {"card": f"NVIDIA {CARD}", "id": "10de:1c03", "driver": "nouveau", "next": "missing", "version": mine}),
    ):
        # Without a network, so that nothing is fetched meanwhile.
        with VM(folder, [disk], network=False, args=older_card.Card(folder, kind).args) as vm:
            started(vm)
            release, other = loaded(vm)
            tried = "nvidia" in vm.run("cut -d' ' -f1 /proc/modules").split()
            assert (bool(release), tried, other) == (newer, newer, nouveau) and release != mine, (hex(kind[0]), release, tried, other)
            said = older(vm)
            assert (said is None) == (says is None) and (says or {}).items() <= (said or {}).items(), said
            print(f"    {hex(kind[0])}: {release or 'nouveau'}")
            whole(vm)
            off(vm)
    # The same card on a PC that still has the system it came with.
    new = work / "older"
    shutil.rmtree(new, ignore_errors=True)
    new.mkdir()
    with VM(new, [("~stick", images / "one" / "disk.img", "usb"), ("main", blank(new / "disk.img", 24), "nvme")], args=older_card.Card(new).args) as vm:
        vm.ready()
        assert loaded(vm) == ("", True), loaded(vm)
        english(vm)
        vm.type("1\n")
        reads(vm, f"Graphics card: NVIDIA {CARD}. NVIDIA's driver for it, ", "is downloaded after the install")
        picture(vm, "older-card")
    shutil.rmtree(new)


def test_older_fetched():
    """An older NVIDIA card's driver is fetched by the machine itself, refused when a byte of it is wrong, made into modules the
    kernel takes, and there without a network from then on. A card that stays dark with it is nouveau's again in the same start,
    and is tried again only when somebody asks. One that was damaged on the disk is fetched again."""
    folder = work / "stick"
    disk = ("main", folder / "disk.img", "nvme")
    with VM(folder, [disk]) as vm:
        started(vm)
        vm.run(f"rm -rf {PARTS}/*")
        if version(vm) != "2099.12.1.0":
            assert vm.os("back") == "Done"
            again(vm)
        off(vm)
    served()
    Files.spoiled, Files.sent = "nvidia-580.img", 0
    with VM(folder, [disk], args=older_card.Card(folder).args) as vm:
        started(vm)
        mine = of_image(vm, "part.json")["version"]
        vm.until("dmesg | grep -q \"graphics card's driver is damaged\"", 120)
        assert older(vm)["next"] == "missing" and not vm.run(f"ls -d {PARTS}/*/ 2> /dev/null || true"), vm.run(f"ls -R {PARTS}")
        Files.spoiled, Files.sent = "", 0
        # It asks again by itself after half a minute.
        vm.until(HERE, 120, 0.5)
        note("downloaded", f"{Files.sent / 1e6:.1f} MB")
        note("on the disk", vm.run(f"du -sm {PARTS} | cut -f1") + " MB")
        assert older(vm)["next"] == "nvidia" and older(vm)["driver"] == "nouveau", older(vm)
        off(vm)
    with VM(folder, [disk], network=False, args=older_card.Card(folder).args) as vm:
        # The kernel took the modules this machine linked, and the card then did not start.
        def tried():
            assert loaded(vm) == (mine, True), loaded(vm)
            got = vm.run("cut -d' ' -f1 /proc/modules").split()
            assert {"nvidia", "nvidia_modeset", "nvidia_drm", "nvidia_uvm"} <= set(got), got
            assert older(vm)["driver"] == "nouveau" and older(vm)["next"] == "failed", older(vm)
            # Nothing of it is left where programs look.
            assert not vm.run("grep -E 'nvidia' /proc/mounts || true"), vm.run("cat /proc/mounts")
            whole(vm)

        started(vm)
        tried()
        print("    " + say(vm).replace("\n", "\n    "))
        again(vm)
        assert loaded(vm) == ("", True) and older(vm)["next"] == "failed", older(vm)
        vm.run(owner("ic os graphics nvidia"))
        assert older(vm)["next"] == "nvidia", older(vm)
        again(vm)
        tried()
        vm.run(owner("ic os graphics nvidia"))
        vm.run(owner("ic os graphics nouveau"))
        assert older(vm)["next"] == "off", older(vm)
        again(vm)
        assert loaded(vm) == ("", True) and older(vm)["next"] == "off", older(vm)
        vm.run(owner("ic os graphics nvidia"))
        # A byte in the middle of what it linked.
        vm.run(f"f=$(ls {PARTS}/*/modules.img); dd if=/dev/urandom of=$f bs=4096 seek=5000 count=1 conv=notrunc; sync")
        again(vm)
        assert loaded(vm)[1] and "nvidia" not in vm.run("cut -d' ' -f1 /proc/modules").split()
        vm.until(f"! ls -d {PARTS}/*/ 2> /dev/null", 60)
        assert older(vm)["next"] == "missing", older(vm)
        whole(vm)
        off(vm)


def test_older_update():
    """An update brings the driver of an older NVIDIA card in it, and each of the two systems keeps its own. A new system with
    which a card that had worked does not start is left again."""
    folder = work / "stick"
    with VM(folder, [("main", folder / "disk.img", "nvme")], args=older_card.Card(folder).args) as vm:
        started(vm)
        served()
        Files.spoiled = ""
        if version(vm) != "2099.12.1.0":
            assert vm.os("back") == "Done"
            again(vm)
        vm.until("grep -q '\"online\":true' /run/os/network.json", 15)
        vm.run(f"rm -rf {PARTS}/*")
        # Which also has it fetched at once.
        vm.run(owner("ic os graphics nvidia"))
        vm.until(HERE, 120, 0.5)
        mine, first = of_image(vm, "part.json"), vm.run(f"ls {PARTS} | grep -E '^[0-9a-f]{{64}}$'").split()
        assert first == [mine["rootHash"]] and older(vm)["next"] == "nvidia", (first, older(vm))
        # Without it the new system would leave the card to nouveau.
        fetch(vm, "two")
        said = vm.os("stage", "/var/tmp/r", timeout=60, check=False)
        assert "Refused" in said, said
        print(f"    an update without the driver: {said['Refused']['why']}")
        vm.run("rm -rf /var/tmp/r")
        Files.sent = 0
        print("    " + vm.run(owner("ic os update"), 180).replace("\n", "\n    "))
        note("an update with an older card's driver", f"{Files.sent / 1e6:.1f} MB")
        both = vm.run(f"ls {PARTS} | grep -E '^[0-9a-f]{{64}}$'").split()
        assert len(both) == 2 and mine["rootHash"] in both, both
        again(vm)
        new = of_image(vm, "part.json")
        assert version(vm) == "2099.12.2.0" and new["rootHash"] != mine["rootHash"] and new["rootHash"] in both, new
        assert loaded(vm) == (new["version"], True), loaded(vm)
        vm.until("dmesg | grep -q 'the new system stays'", 90)
        assert sorted(both) == sorted(vm.run(f"ls {PARTS} | grep -E '^[0-9a-f]{{64}}$'").split())
        # Back, with no network any more: its own driver is still there.
        vm.run(owner("ic os graphics nvidia"))
        assert vm.os("back") == "Done"
        vm.qmp("set_link", name="net0", up=False)
        again(vm)
        assert version(vm) == "2099.12.1.0" and loaded(vm) == (mine["version"], True), (version(vm), loaded(vm))
        # As if this card had worked with it. Then a new system with which it does not is worse than this one.
        vm.qmp("set_link", name="net0", up=True)
        vm.until("grep -q '\"online\":true' /run/os/network.json", 30)
        vm.run(f"mv {PARTS}/failed {PARTS}/works")
        vm.run(owner("ic os update"), 180)
        worked(vm)
        vm.os("restart")
        vm.restarted()
        assert version(vm) == "2099.12.2.0", version(vm)
        vm.mark = len(vm.harness.data)
        started(vm, 200)
        assert version(vm) == "2099.12.1.0" and vm.os("status")["Status"]["failed"], status(vm)
        vm.run(f"rm -rf {PARTS}/*")
        off(vm)


def test_bad():
    """A new system whose engine does not start is left again without anybody there."""
    failing("bad", 200)


def test_dead():
    """So is one that does not start at all."""
    # 52 s as a rule, most of it the kernel waiting for a root that is on no disk. On a hosted runner one took 93 s. The machine's
    # firmware now and then rewrites its whole store before it starts anything, which took up to 261 s beside nine busy processes.
    failing("dead", 420)


# Those that run a released sandbox.
REGISTRY = {"sandbox", "organisation", "windows", "rest", "battery"}
# The folders whose disks a later test goes on with.
GOES_ON = {"stick", "desktop", "windows", "recovery"}
# What a test may still need when it begins. Without it a test fails of something else, and a hosted runner loses its log with it.
ROOM = 12


def gigabytes(files):
    return sum(file.stat().st_blocks * 512 for file in files) / 1e9


def tidy():
    """Drops the disks nobody goes on with, of a test that failed too, and says what is left."""
    disks = set(work.glob("*/*.img"))
    over = {disk for disk in disks if disk.parent.name not in GOES_ON}
    dropped = gigabytes(over)
    for disk in over:
        disk.unlink()
    kept = ", ".join(f"{disk.parent.name}/{disk.name} {gigabytes([disk]):.1f}" for disk in sorted(disks - over))
    print(f"    room: {shutil.disk_usage(work).free / 1e9:.0f} GB, {dropped:.1f} GB dropped, kept {kept or 'nothing'}", flush=True)


tests = {k[5:]: v for k, v in list(globals().items()) if k.startswith("test_")}
failed = []
for name in sys.argv[3:] or tests:
    print(name, "-", tests[name].__doc__.strip(), flush=True)
    if (room := shutil.disk_usage(work).free / 1e9) < ROOM:
        sys.exit(f"stopped before {name}: {room:.1f} GB free at {work}, and a test may need {ROOM}")
    VM.registry = name in REGISTRY
    began = time.monotonic()
    try:
        tests[name]()
        print("  ok", flush=True)
    except Exception as e:
        failed.append(name)
        # What looks at a failure can fail too, so the ones before it are said as well.
        while e:
            at = [each.lineno for each in traceback.extract_tb(e.__traceback__) if each.filename == __file__]
            print(f"  FAILED {type(e).__name__}, lines {at}: {e}", flush=True)
            e = e.__context__
        # The next machine in that folder writes over what this one said.
        for log in work.glob("*/*.log"):
            shutil.copy(log, work / f"failed-{name}-{log.parent.name}-{log.name}")
    note(f"total {name}", time.monotonic() - began)
    tidy()
(work / "numbers.json").write_text(json.dumps(numbers, indent=2))
sys.exit(f"failed: {', '.join(failed)}" if failed else 0)
