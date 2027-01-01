"""Run ic os check as the owner. Pass a fresh work folder and make-images.sh's images (desktop)."""
import base64
import json
from pathlib import Path
import sys
from vm import VM, blank

work, images = [Path(p).resolve() for p in sys.argv[1:]]
work.mkdir(parents=True, exist_ok=True)
disk = work / "disk.img"
board = ["-audiodev", "none,id=board", "-device", "ich9-intel-hda", "-device", "hda-micro,audiodev=board"]
# Populate only the two public DMI fields, and a canary where a serial number would be.
board += ["-smbios", "type=1,manufacturer=ASUSTeK COMPUTER INC.,product=ROG Strix G731GV_G731GV,serial=DO-NOT-SEND"]
if not disk.exists():
    with VM(work, [("~stick", images / "desktop/disk.img", "usb"), ("main", blank(disk, 24), "nvme")], args=board) as vm:
        vm.ready()
        vm.until("test -e /run/os/devices", 60)
        assert "Installed" in vm.os("install", "/dev/nvme0n1", "--erase", timeout=120)
        vm.until("! test -e /run/os/installing", 300)
        vm.run("test ! -e /run/os/install-failed && sync")
        vm.os("off")
        vm.ended()

with VM(work, [("main", disk, "nvme")], args=board, sleeps=True) as vm:
    vm.ready()

    def owner(command):
        return ("HOME=/var/home/intentic su -s /bin/sh intentic -c 'export INTENTIC_NO_PROMPT=1 "
                "PATH=/usr/bin:/usr/lib/os/programs/bin XDG_RUNTIME_DIR=/run/user/1000 "
                f"SWAYSOCK=/run/user/1000/sway.sock WAYLAND_DISPLAY=wayland-1; {command}'")

    def tool(name):
        data = base64.b64encode((images / "tools" / name).read_bytes()).decode()
        for i in range(0, len(data), 32000):
            vm.run(f"echo {data[i:i+32000]} | base64 -d >> /tmp/{name}")
        vm.run(f"chmod +x /tmp/{name}")

    vm.until("test -S /run/os/owner.sock", 30)
    vm.until(owner("ic os sound outputs --json | grep -q outputs"), 100, 1)
    print(vm.run(owner("ic os check </dev/null")))
    raw = vm.run(owner("ic os check --json"))
    print(raw)
    report = json.loads(raw)
    assert "DO-NOT-SEND" not in raw and report["told"]["devices"] and report["told"]["tpm"]
    assert report["share"]["model"] == "ROG Strix G731GV"
    assert set(report["share"]) == {"maker", "model", "version", "devices", "answers"}
    assert report["share"]["answers"] == {}
    assert all(set(device) == {"bus", "id", "driver"} for device in report["share"]["devices"])
    assert any(device["bus"] == "hda" for device in report["told"]["devices"])
    assert "camera" not in report["questions"] and "wake" not in report["questions"]
    assert "sound" in report["questions"] and "microphone" in report["questions"]
    for key in ["camera", "sound", "microphone"]:
        result = json.loads(vm.run(owner(f"ic os check --json --probe {key}")))
        print(key, result)
        assert (result["detail"] is None) == (key == "camera")
    # Give the owner a controlling terminal. Play the tone, skip both answers
    # and press Enter at the sharing prompt. The VM never types the share word.
    terminal = vm.run(owner(
        r'unset INTENTIC_NO_PROMPT; (sleep 1; printf "yes\nskip\nskip\n\n"; sleep 4) | script -q -c "ic os check" /dev/null'
    ))
    assert "Do you hear this?" in terminal and "Did the microphone hear you?" not in terminal
    assert terminal.index('{"answers"') < terminal.index("Type share") < terminal.index("This was not sent.")
    print("interactive check kept local")
    # A guest-only USB tree with a long product name, an escape, and two interfaces.
    vm.run(r"cd /tmp; mkdir -p usb/1-2 usb/1-2:1.0 usb/1-2:1.1; echo cafe >usb/1-2/idVendor; "
           r"echo abcd >usb/1-2/idProduct; echo PrivateNetwork >usb/1-2/product; "
           r"ln -s /drivers/usbhid usb/1-2:1.0/driver; mount --bind /tmp/usb /sys/bus/usb/devices")
    try:
        plugged = json.loads(vm.run(owner("ic os check --json")))
        assert any(d["name"] == "PrivateNetwork" for d in plugged["told"]["devices"])
        assert "PrivateNetwork" not in json.dumps(plugged["share"])
        assert {d["driver"] for d in plugged["share"]["devices"] if d["id"] == "cafe:abcd"} == {"", "usbhid"}
        vm.run("echo a" + "é" * 40 + " >/tmp/usb/1-2/product")
        assert "a" + "é" * 23 in vm.run(owner("ic os check"))
        vm.run(r"printf 'fake\033[31m' >/tmp/usb/1-2/product")
        assert "fake" not in vm.run(owner("ic os check"))
    finally:
        vm.run("umount /sys/bus/usb/devices")
    print("USB interfaces and untrusted product names checked")

    tool("call")
    vm.run("mkfifo /tmp/camera-in; (sleep 100 >/tmp/camera-in &); (/tmp/call camera </tmp/camera-in >/tmp/camera 2>&1 &)")
    vm.until('test -c "$(cat /tmp/camera)"')
    vm.until(owner('test -w "$(cat /tmp/camera)"'))
    picture = json.loads(vm.run(owner("ic os check --json --probe camera")))["detail"]
    assert picture and len(picture.splitlines()) == 24 and all(len(row) == 64 for row in picture.splitlines())
    assert len(set(picture.strip())) >= 3
    print("local camera preview", len(picture.splitlines()), "rows")
    vm.run("echo q > /tmp/camera-in")
    vm.until('! test -e "$(cat /tmp/camera)"')

    # A headless Sway output has no DRM connector. Supply only the two connected bits.
    vm.until("test -S /run/user/1000/sway.sock", 100, 1)
    vm.run("mkdir -p /tmp/drm/test-1 /tmp/drm/test-2; echo connected >/tmp/drm/test-1/status; "
           "echo connected >/tmp/drm/test-2/status; mount --bind /tmp/drm /sys/class/drm")
    try:
        assert json.loads(vm.run(owner("ic os check --json --probe secondScreen")))["detail"] is None
        vm.run(owner("swaymsg create_output; swaymsg output HEADLESS-1 enable"))
        assert json.loads(vm.run(owner("ic os check --json --probe secondScreen")))["detail"] == ""
        print("second display tested with one and two active outputs")
    finally:
        vm.run("umount /sys/class/drm")

    tool("pad")
    vm.run("mkfifo /tmp/hand; (sleep 100 > /tmp/hand &); (/tmp/pad </tmp/hand >/dev/null 2>&1 &)")
    vm.until("test -c /dev/input/js0")
    result = vm.run("(sleep 2; echo A > /tmp/hand) >/dev/null 2>&1 & " + owner("ic os check --json --probe controller"))
    print(result)
    assert "Button pressed" in result

    # Only a completed sleep makes the question available. An answer to an
    # unavailable test and an arbitrary key must never be copied into a report.
    print(vm.os("sleep", "15", timeout=90))
    after = json.loads(vm.run(owner("ic os check --json --answer wake=yes --answer camera=no --answer serial=private")))
    assert 0 < after["told"]["lastSleep"] <= after["told"]["lastWake"]
    assert "wake" in after["questions"]
    assert after["share"]["answers"] == {"wake": "yes"}
    print("last sleep and wake", after["told"]["lastSleep"], after["told"]["lastWake"])
    vm.os("off")
    vm.ended(60)
