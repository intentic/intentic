"""Simulate tty1 and the caller's pipes. No privileges, device access or real credentials required."""
import os
from pathlib import Path
import pty
import select
import subprocess
import tempfile

HELPER = Path(__file__).parent / "rootfs/usr/libexec/intentic-os/recovery-console"


def exercise(work):
    master, terminal = pty.openpty()
    script = work / "console"
    try:
        # Keep the actual tty identity comparison and I/O redirects. Substitute only fixtures and system commands.
        source = HELPER.read_text().replace("/dev/tty1", os.ttyname(terminal)).replace("$EUID", "0")
        source = source.replace("/var/lib/intentic-os/", "./").replace("/usr/lib/systemd/system/", "./")
        source = source.replace("/usr/bin/ic", "./ic").replace("| setpriv ", "| ./setpriv ")
        script.write_text(source)
        (work / "ic").write_text("""#!/bin/bash
case "$*" in
    "os recovery show") echo fixture-secret ;;
    "os recovery acknowledge") touch saved ;;
    *) exit 2 ;;
esac
""")
        (work / "setpriv").write_text("""#!/bin/bash
[[ "$*" == "--reuid=intentic --regid=intentic --clear-groups ./ic os lock check" && $(cat) == 2468 ]]
""")
        for tool in ("ic", "setpriv"):
            (work / tool).chmod(0o755)
        (work / "intentic-pair.service.d").mkdir()
        (work / "intentic-pair.service.d/50-console.conf").touch()
        (work / "intentic-recovery-notice.service").touch()
        (work / "screen-lock").mkdir()
        (work / "screen-lock/pin").touch()

        def run(*args, replies=(), stdin=terminal, success=False, reveal=False):
            with subprocess.Popen(["bash", script, *args], cwd=work, stdin=stdin,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE) as process:
                seen = b""
                try:
                    for marker, reply in replies:
                        while marker not in seen:
                            if not select.select([master], [], [], 5)[0]:
                                raise RuntimeError(f"missing console prompt {marker!r}")
                            seen += os.read(master, 4096)
                        os.write(master, reply + b"\n")
                    out, err = process.communicate(timeout=5)
                    while select.select([master], [], [], 0)[0]:
                        seen += os.read(master, 4096)
                    assert (process.returncode == 0) == success
                    assert not out and not err
                    assert (b"fixture-secret" in seen) == reveal
                    assert b"2468" not in seen
                    if reveal:
                        assert b"\033[3J" in seen
                finally:
                    if process.poll() is None:
                        process.kill()

        show = (b"Type show", b"show")
        run(stdin=subprocess.DEVNULL)
        run("--unknown")
        run(replies=[(b"Type show", b"")], success=True)
        run(replies=[show, (b"Press Enter", b"")], success=True, reveal=True)
        (work / "paired").touch()
        run()
        run("--desktop", replies=[show, (b"screen PIN", b"1111")])
        assert not (work / "saved").exists()
        run("--desktop", replies=[show, (b"screen PIN", b"2468"), (b"Press Enter", b"saved")],
            success=True, reveal=True)
        assert (work / "saved").exists()
        print("PASS local console, caller pipes, pairing, PIN and recovery acknowledgement")
    finally:
        os.close(terminal)
        os.close(master)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder))
