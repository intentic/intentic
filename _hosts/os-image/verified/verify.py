#!/usr/bin/env python3
"""One-shot verifier for the PC pilot. Enrollment requires a trusted local ceremony."""
import argparse
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import secrets
import select
import subprocess
import sys
import tempfile
import termios
import time
import tty

PCRS = (0, 2, 4, 7, 10, 11, 12)
ZERO = bytes(32)
LIMIT = 2 * 1024 * 1024


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def digest(data):
    return hashlib.sha256(data).digest()


class Log(io.BytesIO):
    def take(self, n):
        value = self.read(n)
        require(len(value) == n, "truncated event log")
        return value

    def number(self, size=4):
        return int.from_bytes(self.take(size), "little")

    def field(self):
        return self.take(self.number())


def firmware(data):
    # TCG PC Client EFI log, Spec ID Event03 followed by crypto-agile events.
    log = Log(data)
    require(log.number() == 0 and log.number() == 3, "missing Spec ID")
    log.take(20)
    spec = Log(log.field())
    require(spec.take(16) == b"Spec ID Event03\0", "unsupported firmware log")
    spec.take(8)
    sizes = {}
    count = spec.number()
    require(1 <= count <= 16, "invalid algorithm list")
    for _ in range(count):
        alg = spec.number(2)
        sizes[alg] = spec.number(2)
    require(sizes.get(11) == 32, "missing SHA-256 bank")
    pcrs = dict.fromkeys(set(PCRS) - {10}, ZERO)
    while log.tell() < len(data):
        index, kind, count = log.number(), log.number(), log.number()
        require(0 < count <= len(sizes), "invalid digest count")
        hashes = {}
        for _ in range(count):
            alg = log.number(2)
            require(alg in sizes and alg not in hashes, "invalid digest algorithm")
            hashes[alg] = log.take(sizes[alg])
        event = log.field()
        if kind == 3:  # EV_NO_ACTION. StartupLocality seeds the last byte of PCR 0.
            if index == 0 and event.startswith(b"StartupLocality\0"):
                require(len(event) == 17 and pcrs[0] == ZERO, "unexpected TPM locality")
                pcrs[0] = ZERO[:-1] + event[-1:]
        elif index in pcrs:
            require(11 in hashes, "event missing SHA-256")
            pcrs[index] = digest(pcrs[index] + hashes[11])
    # systemd extends the signed initrd phases after the last EFI log entry.
    for phase in (b"enter-initrd", b"leave-initrd"):
        pcrs[11] = digest(pcrs[11] + digest(phase))
    return pcrs


def modules(data):
    # Linux binary_runtime_measurements, little-endian ima-ng. Replay in load order,
    # then compare the complete measured set independently of concurrent driver probing.
    log = Log(data)
    pcr = ZERO
    records = []
    while log.tell() < len(data):
        require(log.number() == 10, "unexpected IMA register")
        header_hash = log.take(20)
        require(log.field() == b"ima-ng", "unsupported IMA template")
        body = log.field()
        require(hashlib.sha1(body, usedforsecurity=False).digest() == header_hash, "invalid IMA event")
        fields = Log(body)
        measured = fields.field()
        path = fields.field()
        require(len(measured) == 40 and measured.startswith(b"sha256:\0"), "unsupported IMA digest")
        require(path.endswith(b"\0") and not fields.read(), "invalid IMA path")
        if not records:
            require(path == b"boot_aggregate\0", "missing boot aggregate")
        h = digest(body)
        records.append(h.hex())
        pcr = digest(pcr + h)
    require(len(records) > 1, "no module measurements")
    return pcr, sorted(records)


def build_measurement(path):
    report = json.loads(path.read_text())
    bank = report.get("sha256") if isinstance(report, dict) else None
    require(isinstance(bank, list), "missing SHA-256 build measurements")
    matches = [entry.get("hash") for entry in bank if isinstance(entry, dict)
               and entry.get("pcr") == 11 and entry.get("phase") == "enter-initrd:leave-initrd"]
    require(len(matches) == 1 and isinstance(matches[0], str) and len(matches[0]) == 64,
            "expected one PCR 11 measurement after the initrd")
    value = bytes.fromhex(matches[0])
    require(len(value) == 32 and value != ZERO, "invalid build measurement")
    return value


def validate(line, nonce, pin, *, expected=None):
    require((pin is None) != (expected is None), "provide either a trusted build or a saved enrollment")
    require(len(line) <= LIMIT and (len(nonce) == 32 or (len(nonce) == 33 and nonce[0] == 1)), "invalid input size")
    fields = line.strip().split()
    require(len(fields) == 7 and fields[0] == b"EVIDENCE", "invalid response")
    public, values, quote, signature, boot, ima = [base64.b64decode(v, validate=True) for v in fields[1:]]
    require(len(public) < 1024 and len(signature) <= 128 and len(values) == 32 * len(PCRS), "malformed quote")
    if pin is not None:
        require(public.hex() == pin["key"], "unknown attestation key")
    # TPMS_ATTEST, SHA-256 qualified signer, length-prefixed extraData, clockInfo, firmwareVersion,
    # one exact SHA-256 PCR selection, and the digest of the selected PCR values.
    require(quote[:10] == bytes.fromhex("ff54434780180022000b"), "wrong TPM quote type")
    end = 44 + len(nonce)
    require(quote[42:end] == len(nonce).to_bytes(2, "big") + nonce, "stale or unrelated response")
    mask = sum(1 << p for p in PCRS).to_bytes(3, "little")
    require(quote[end + 25:] == bytes.fromhex("00000001000b03") + mask + b"\x00\x20" + digest(values),
            "wrong PCR selection or values")
    with tempfile.TemporaryDirectory() as folder:
        for name, value in (("public", public), ("message", quote), ("signature", signature), ("values", values)):
            (Path(folder) / name).write_bytes(value)
        result = subprocess.run(["tpm2_checkquote", "-u", "public", "-m", "message", "-s", "signature",
                        "-g", "sha256", "-q", nonce.hex(), "-f", "values",
                        "-l", "sha256:" + ",".join(map(str, PCRS))],
                       cwd=folder, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=10)
        if result.returncode:
            if b"Verify signature failed" in result.stderr:
                raise ValueError("invalid quote signature")
            raise ValueError(f"quote verification failed ({result.stderr[:256]!r})")
    pcr = {index: values[i*32:(i+1)*32] for i, index in enumerate(PCRS)}
    if expected is not None:
        require(pcr[11] == expected, "boot does not match the trusted build")
    for index in (0, 4, 7, 11):
        require(pcr[index] != ZERO, f"missing PCR {index} measurement")
    for index, value in firmware(boot).items():
        require(value == pcr[index], f"firmware log mismatch at PCR {index}")
    aggregate, records = modules(ima)
    require(aggregate == pcr[10], "IMA log mismatch")
    observed = {"key": public.hex(), "boot": {str(i): pcr[i].hex() for i in PCRS if i != 10}, "ima": records}
    require(pin is None or pin == observed, "unapproved boot or module set")
    return observed


def response(fd, deadline, serial=False, *, prefix=b"EVIDENCE ", limit=LIMIT):
    # A partial line must never keep the challenge alive. Bound console noise as well.
    pending = bytearray()
    remaining = limit
    while remaining:
        timeout = deadline - time.monotonic()
        require(timeout > 0 and select.select([fd], [], [], timeout)[0], "expired challenge")
        block = os.read(fd, min(65536, remaining))
        require(block, "incomplete response")
        remaining -= len(block)
        pending.extend(block)
        while b"\n" in pending:
            line, _, pending = pending.partition(b"\n")
            if not serial or line.startswith(prefix):
                require(time.monotonic() < deadline, "expired challenge")
                return bytes(line)
    raise ValueError("oversized response")


def challenge(nonce, serial):
    deadline = time.monotonic() + 120
    if serial is None:
        print(nonce.hex(), flush=True)
        return response(sys.stdin.fileno(), deadline)
    return exchange(serial, nonce.hex(), b"EVIDENCE ", deadline)


def exchange(serial, command, prefix, deadline):
    # A quote with its logs exceeds the canonical tty line limit. Use a raw 115200 8N1 link.
    fd = os.open(serial, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
    try:
        previous = termios.tcgetattr(fd)
        try:
            tty.setraw(fd, termios.TCSANOW)
            settings = termios.tcgetattr(fd)
            settings[2] &= ~(termios.CSTOPB | termios.CRTSCTS)
            settings[4] = settings[5] = termios.B115200
            termios.tcsetattr(fd, termios.TCSAFLUSH, settings)
            packet = command.encode("ascii") + b"\n"
            require(os.write(fd, packet) == len(packet), "incomplete challenge")
            return response(fd, deadline, serial=True, prefix=prefix)
        finally:
            termios.tcsetattr(fd, termios.TCSANOW, previous)
    finally:
        os.close(fd)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["enroll-local", "check"])
    parser.add_argument("pin", type=Path)
    parser.add_argument("--serial", type=Path, help="talk to an already booted console at 115200 8N1")
    parser.add_argument("--measurements", type=Path, help="trusted ukify measurements.json required for enrollment")
    args = parser.parse_args()
    enroll = args.action == "enroll-local"
    if enroll and args.measurements is None:
        parser.error("enroll-local requires --measurements from the trusted build")
    if not enroll and args.measurements is not None:
        parser.error("check uses the saved enrollment and takes no --measurements")
    expected = build_measurement(args.measurements) if enroll else None
    pin = None if enroll else json.loads(args.pin.read_text())
    require(enroll or isinstance(pin, dict), "missing trusted enrollment")
    nonce = secrets.token_bytes(32)
    result = validate(challenge(nonce, args.serial), nonce, pin, expected=expected)
    if enroll:
        with os.fdopen(os.open(args.pin, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as output:
            json.dump(result, output, indent=2)
        print("Saved local baseline")
    else:
        print("Verified enrolled boot and module measurements")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, termios.error, subprocess.SubprocessError) as error:
        sys.exit(f"Rejected ({error})")
