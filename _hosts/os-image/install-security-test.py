"""Additional KVM checks for the image installer, always on an isolated raw file with no TPM."""
from contextlib import contextmanager
import json
import mmap
from pathlib import Path
import secrets
import shutil
import struct
import subprocess
import sys
import tempfile
import time

OVMF = Path("/usr/share/edk2/ovmf")


@contextmanager
def boot(work, iso=None):
    log = work / "serial"
    log.write_bytes(b"")
    cmd = ["qemu-system-x86_64", "-enable-kvm", "-cpu", "host", "-m", "3072", "-smp", "2",
           "-machine", "q35,smm=on", "-global", "driver=cfi.pflash01,property=secure,value=on",
           "-drive", f"if=pflash,format=raw,unit=0,file={OVMF}/OVMF_CODE.secboot.fd,readonly=on",
           "-drive", "if=pflash,format=raw,unit=1,file=vars.fd",
           "-drive", "file=disk.raw,if=virtio,format=raw", "-nic", "none", "-display", "none",
           "-serial", "file:serial", "-monitor", "stdio", "-no-reboot"]
    if iso:
        cmd.extend(["-cdrom", str(iso), "-boot", "d"])
    with subprocess.Popen(cmd, cwd=work, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL) as vm:
        def wait_for(marker, count=1, timeout=180):
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                output = log.read_bytes()
                if output.count(marker) >= count:
                    return
                if vm.poll() is not None or b"Intentic OS was not installed" in output:
                    break
                time.sleep(.25)
            raise RuntimeError(f"boot did not reach {marker!r}")

        def type_line(line):
            for key in [*line, "ret"]:
                vm.stdin.write(f"sendkey {key} 40\n".encode())
                vm.stdin.flush()
                time.sleep(.1)
        try:
            yield vm, wait_for, type_line
        finally:
            if vm.poll() is None:
                vm.terminate()
                vm.wait(timeout=15)


def exercise(work, iso):
    raw = work / "disk.raw"
    with raw.open("xb") as disk:
        disk.truncate(40 << 30)
    bad = work / "damaged.iso"
    shutil.copyfile(iso, bad)
    with bad.open("r+b") as output, mmap.mmap(output.fileno(), 0) as data:
        offset = data.find(b"hsqs")
        while offset >= 0 and (offset % 2048 or data[offset+28:offset+32] != b"\x04\x00\x00\x00"):
            offset = data.find(b"hsqs", offset + 1)
        if offset < 0:
            raise RuntimeError("no aligned SquashFS superblock in installer")
        data[offset + 4096] ^= 1
    shutil.copyfile(OVMF / "OVMF_VARS.secboot.fd", work / "vars.fd")
    with boot(work, bad) as (_, wait_for, _):
        wait_for(b"installer verification failed. The target disk is untouched.")
    if raw.stat().st_blocks:
        raise RuntimeError("installer wrote to the target before rejecting corrupt media")
    print("PASS  changed payload refused before the first disk write", flush=True)
    bad.unlink()

    phrase = secrets.token_hex(10)
    shutil.copyfile(OVMF / "OVMF_VARS.secboot.fd", work / "vars.fd")
    with boot(work, iso) as (vm, wait_for, type_line):
        prompt = b"Disk passphrase (hidden)"
        wait_for(prompt)
        type_line("abc")
        wait_for(prompt, 2)
        type_line(phrase)
        wait_for(b"Repeat the passphrase")
        type_line(phrase)
        wait_for(b"Intentic OS is installed", timeout=600)
        vm.wait(timeout=30)
    if phrase.encode() in (work / "serial").read_bytes():
        raise RuntimeError("installer leaked the passphrase to serial")
    with raw.open("rb") as disk:
        disk.seek(512)
        lba, count, size = struct.unpack_from("<QII", disk.read(92), 72)
        disk.seek(lba * 512)
        parts = [struct.unpack_from("<QQ", disk.read(size), 32) for _ in range(count)]
        disk.seek(max(parts, key=lambda pair: pair[1] - pair[0])[0] * 512)
        header = disk.read(4096)
        if header[:8] != b"LUKS\xba\xbe\x00\x02":
            raise RuntimeError("no LUKS2 header")
        meta = json.loads(disk.read(struct.unpack_from(">Q", header, 8)[0] - 4096).rstrip(b"\0"))
        if meta["tokens"] or [s["kdf"]["type"] for s in meta["keyslots"].values()] != ["argon2id"]:
            raise RuntimeError("unexpected unlock method")
    print("PASS  no TPM, one Argon2id slot and no passphrase in the installer log", flush=True)
    with boot(work) as (_, wait_for, type_line):
        wait_for(b"passphrase")
        type_line(phrase)
        wait_for(b"login:")
    print("PASS  passphrase unlock on first boot", flush=True)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(dir=".") as scratch:
        exercise(Path(scratch), Path(sys.argv[1]).resolve())
