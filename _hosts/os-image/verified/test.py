"""KVM integration test. Only disposable firmware, TPM state and copies of the pilot disk are changed."""
import base64
import json
import mmap
import os
from pathlib import Path
import pty
import select
import signal
import socket
import subprocess
import sys
import tempfile
import time

from verify import LIMIT, require, response, validate

HERE = Path(__file__).resolve().parent


def boot(folder, cert, disk, nonce, rejection=(), extra=(), *, on_ready=None):
    vm = subprocess.Popen([HERE / "boot-test.sh", cert, disk, *extra], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, cwd=folder, start_new_session=True)
    log = b""
    try:
        deadline = time.monotonic() + 120
        sent = False
        while time.monotonic() < deadline:
            if not select.select([vm.stdout], [], [], 2)[0]:
                continue
            block = os.read(vm.stdout.fileno(), 65536)
            if not block:
                break
            log += block
            require(len(log) <= 2 * LIMIT, "oversized serial response")
            if rejection:
                require(b"Intentic verified boot ready" not in log, "unsafe boot reached the quote console")
            if any(marker in log.lower() for marker in rejection):
                return
            if not sent and b"Intentic verified boot ready" in log:
                if on_ready:
                    return on_ready(vm)
                vm.stdin.write(nonce.hex().encode() + b"\n")
                vm.stdin.flush()
                sent = True
            if sent and b"EVIDENCE " in log:
                line, newline, _ = log[log.index(b"EVIDENCE "):].partition(b"\n")
                if newline:
                    return line
            if b"Policy check failed" in log and b"\n" in log.split(b"Policy check failed", 1)[1]:
                break
        # On failure systemd prints a shutdown sequence after the actual refusal.
        lines = [line for line in log.splitlines() if b"failed" in line.lower() or b"error" in line.lower()]
        raise RuntimeError(f"Boot did not reach expected state. Errors {lines[-8:]!r}. Last serial output {log[-1500:]!r}")
    finally:
        if vm.poll() is None:
            os.killpg(vm.pid, signal.SIGTERM)
        vm.wait(timeout=10)


def reject(line, nonce, pin, reason, *, expected=None):
    try:
        validate(line, nonce, pin, expected=expected)
    except ValueError as error:
        require(str(error) == reason, f"expected {reason}, got {error}")
        return
    raise RuntimeError("accepted invalid evidence")


def tamper(folder, cert, disk):
    copy = folder / "test.raw"
    subprocess.run(["cp", "--reflink=auto", "--sparse=always", disk, copy], check=True)
    with copy.open("r+b") as output, mmap.mmap(output.fileno(), 0) as data:
        offset = data.find(b"root=/dev/mapper/root rootfstype=erofs ro roothash=", 0, 257 << 20)
        require(offset > 0, "could not find signed command line")
        data[offset] ^= 1
        data.flush()
        boot(folder, cert, copy, None, (b"access denied", b"security violation"))
        print("PASS firmware refused modified UKI", flush=True)
        data[offset] ^= 1
        data[257 << 20] ^= 1
        data.flush()
        boot(folder, cert, copy, None, (b"verity: data block 0 is corrupted", b"dm-verity device corrupted"))
        print("PASS dm-verity rejected changed root", flush=True)


def request(folder, cert, disk, action, measurements=None):
    # Exercise both CLI transports against real guest evidence. A pseudo-terminal stands in for a serial cable.
    pin = folder / "baseline.json"
    serial = action == "check"
    command = [sys.executable, HERE / "verify.py", action, pin]
    if serial:
        master, slave = pty.openpty()
        command.extend(["--serial", os.ttyname(slave)])
    else:
        command.extend(["--measurements", measurements])
    try:
        with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as verifier:
            try:
                fd = master if serial else verifier.stdout.fileno()
                prompt = response(fd, time.monotonic() + 10)
                nonce = bytes.fromhex(prompt.decode())
                evidence = boot(folder, cert, disk, nonce)
                if serial:
                    os.close(slave)
                    slave = None
                    # The serial port echoes the nonce before returning the quote.
                    os.write(master, prompt + b"\r\n" + evidence + b"\n")
                output, _ = verifier.communicate(None if serial else evidence + b"\n", timeout=15)
                require(verifier.returncode == 0, f"{action} failed: {output!r}")
                return nonce, evidence
            finally:
                if verifier.poll() is None:
                    verifier.kill()
    finally:
        if serial:
            os.close(master)
            if slave is not None:
                os.close(slave)


def sessions(vm, folder, measurements):
    key, public, endpoint = folder / "test.key", folder / "test.pub", folder / "api.sock"
    with public.open("xb") as output:
        subprocess.run([sys.executable, HERE / "integrity.py", "keygen", key], stdout=output, check=True)
    require(public.stat().st_size == 2624 and key.stat().st_mode & 0o777 == 0o600, "invalid issuer credentials")
    cert, tls_key = folder / "tls.crt", folder / "tls.key"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
                    "-nodes", "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
                    "-keyout", tls_key, "-out", cert], check=True)
    master, slave = pty.openpty()
    try:
        command = [sys.executable, HERE / "integrity.py", "serve", "--socket", endpoint, "--key", key, "--serial", os.ttyname(slave),
                   "--audience", "games.example", "--pin", folder / "baseline.json", "--measurements", measurements]
        with subprocess.Popen(command, stdout=subprocess.PIPE) as verifier:
            try:
                require(response(verifier.stdout.fileno(), time.monotonic() + 10) == b"Integrity verifier ready", "API startup")
                require(endpoint.stat().st_mode & 0o777 == 0o660, "socket permissions")
                for invalid in (b'{"v":1,"v":1}', b"x" * 1024, b'{"prove":"no session"}'):
                    with socket.socket(socket.AF_UNIX) as client:
                        client.connect(str(endpoint))
                        client.sendall(invalid + b"\n")
                        error = response(client.fileno(), time.monotonic() + 5)
                        require(json.loads(error) == {"error": "invalid_request"}, "unexpected API error")
                with subprocess.Popen(["node", HERE / "sdk/integrity.test.mjs", endpoint, public, cert, tls_key]) as app:
                    try:
                        relay(master, vm, folder / "baseline.json")
                        require(app.wait(timeout=10) == 0, "SDK failed")
                    finally:
                        if app.poll() is None:
                            app.kill()
            finally:
                verifier.terminate()
    finally:
        os.close(master)
        os.close(slave)


def relay(master, vm, pin):
    # The verifier sees a serial cable. Relay both rounds and tamper only with the last four sessions.
    saved = None
    for attempt in ("first", "renew", "channel", "replay", "key", "proof", "revoke"):
        for command, prefix in ((b"SESSION ", b"ATTESTED "), (b"PROVE ", b"PROOF ")):
            deadline = time.monotonic() + 15
            prompt = response(master, deadline)
            require(prompt.startswith(command), f"unexpected command during {attempt}")
            vm.stdin.write(prompt + b"\n")
            vm.stdin.flush()
            line = response(vm.stdout.fileno(), deadline, serial=True, prefix=prefix).strip()
            if attempt == "first" and command == b"SESSION ":
                saved = line
            if attempt == "replay":
                line = saved
            if attempt == "key":
                line = line.replace(line.split()[1], saved.split()[1], 1)
            if attempt == "proof" and command == b"PROVE ":
                line = b"PROOF " + base64.b64encode(b"forged")
            if attempt == "revoke" and command == b"PROVE ":
                pin.write_text("{}")
            os.write(master, prompt + b"\r\n" + line + b"\n")
            if attempt in ("replay", "key"):
                break


def exercise(folder, cert, disk, measurements):
    start = time.monotonic()
    first, original = request(folder, cert, disk, "enroll-local", measurements)
    reject(original, first, None, "boot does not match the trusted build", expected=b"\xff" * 32)
    reject(original, first, None, "provide either a trusted build or a saved enrollment")
    print("PASS first boot required the trusted build measurement", flush=True)
    pin = folder / "baseline.json"
    require(pin.stat().st_mode & 0o777 == 0o600, "enrollment is not private")
    baseline = json.loads(pin.read_text())
    print(f"PASS enrolled local TPM and measured boot in {time.monotonic() - start:.1f} s", flush=True)
    second, line = request(folder, cert, disk, "check")
    print("PASS serial verification against the saved enrollment", flush=True)
    start = time.monotonic()
    validate(line, second, baseline)
    print(f"Verification took {(time.monotonic() - start) * 1000:.1f} ms for {len(line)} bytes", flush=True)
    reject(line, first, baseline, "stale or unrelated response")
    reject(line, second, dict(baseline, key="00"), "unknown attestation key")
    reject(line, second, dict(baseline, ima=[]), "unapproved boot or module set")
    reject(line, second, dict(baseline, boot={}), "unapproved boot or module set")
    reasons = ("unknown attestation key", "wrong PCR selection or values", "wrong PCR selection or values",
               "invalid quote signature", "firmware log mismatch at PCR 0", "invalid IMA event")
    for i, reason in enumerate(reasons, 1):
        tokens = line.split()
        raw = bytearray(base64.b64decode(tokens[i]))
        # Change a digest in the first crypto-agile EFI event. Its free-form text is not trusted.
        raw[120 if i == 5 else -1] ^= 1
        tokens[i] = base64.b64encode(raw)
        reject(b" ".join(tokens), second, baseline, reason)
    print("PASS second boot, replay, key, policy, PCR, signature and log checks", flush=True)
    boot(folder, cert, disk, None, on_ready=lambda vm: sessions(vm, folder, measurements))
    tamper(folder, cert, disk)
    boot(folder, cert, disk, None, (b"policy check failed: no storage iommu",), ("--without-iommu",))
    print("PASS refused a boot with no storage IOMMU", flush=True)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as work:
        exercise(Path(work), *(Path(arg).resolve() for arg in sys.argv[1:]))
