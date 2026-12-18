#!/usr/bin/env python3
"""Issue short-lived boot verdicts for one enrolled serial device over a local Unix socket."""
import argparse
import base64
import json
import os
from pathlib import Path
import re
import secrets
import signal
import socketserver
import subprocess
import sys
import termios
import time

from cryptography.exceptions import InvalidSignature, UnsupportedAlgorithm
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, ed25519, mldsa

from verify import build_measurement, digest, exchange, require, response, validate

AUDIENCE = re.compile(r"[a-z0-9][a-z0-9._-]{0,127}")
HEX = re.compile(r"[0-9a-f]{64}")
LIFETIME = 60
POLICY = "intentic.verified-boot.v1"


def encode(value):
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def compact(data):
    return json.dumps(data, separators=(",", ":"), sort_keys=True).encode("ascii")


def issuer(seed):
    require(len(seed) == 64, "hsig/1 requires a 64-byte seed")
    return ed25519.Ed25519PrivateKey.from_private_bytes(seed[:32]), mldsa.MLDSA87PrivateKey.from_seed_bytes(seed[32:])


def sign(keys, claims):
    # The hsig/1 byte layout and domain prefix are shared with @intentic/sandbox-contract/crypto.
    body = "hsig/1." + encode(compact(claims))
    message = b"intentic-sig/1 intentic-os/integrity-v1\n" + body.encode("ascii")
    return body + "." + encode(b"".join(key.sign(message) for key in keys))


def enrollment(config):
    pin = json.loads(config.pin.read_bytes())
    require(isinstance(pin, dict) and isinstance(pin.get("boot"), dict)
            and pin["boot"].get("11") == build_measurement(config.measurements).hex(),
            "enrollment does not match approved build")
    return pin


def session_quote(config, pin, request, deadline):
    # A caller can repeat its challenge. The verifier still requires a new quote each time.
    seed = digest(secrets.token_bytes(32) + compact(request)).hex()
    line = exchange(config.serial, "SESSION " + seed, b"ATTESTED ", deadline)
    label, encoded, evidence = line.split(b" ", 2)
    require(label == b"ATTESTED" and len(encoded) < 256, "invalid response")
    public = base64.b64decode(encoded, validate=True)
    nonce = b"\x01" + digest(b"intentic-integrity-quote-v1 " + seed.encode("ascii") + b" " + public)
    validate(evidence, nonce, pin)
    key = serialization.load_der_public_key(public)
    require(isinstance(key, ec.EllipticCurvePublicKey) and isinstance(key.curve, ec.SECP256R1)
            and key.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo) == public,
            "invalid session key")
    return key, encode(public)


def distinct(pairs):
    data = dict(pairs)
    require(len(data) == len(pairs), "duplicate field")
    return data


def receive(sock, deadline):
    line = response(sock.fileno(), deadline, limit=1024)
    data = json.loads(line.decode("ascii"), object_pairs_hook=distinct)
    require(isinstance(data, dict), "expected object")
    return data


def send(sock, data):
    sock.sendall(compact(data) + b"\n")


def check_deadline(deadline, issued):
    require(time.monotonic() < deadline and issued <= time.time() < issued + LIFETIME, "expired")


class Handler(socketserver.BaseRequestHandler):
    def handle(self):
        self.request.settimeout(2)
        self.failure = "invalid_request"
        try:
            self.attest()
            return
        except (ValueError, KeyError, TypeError, RecursionError, InvalidSignature, UnsupportedAlgorithm):
            error = self.failure
        except (OSError, termios.error, subprocess.SubprocessError):
            error = "unavailable"
        # Do not forward TPM output, file paths or serial data to the application.
        try:
            send(self.request, {"error": error})
        except OSError:
            pass

    def attest(self):
        config = self.server.config
        request = receive(self.request, time.monotonic() + 5)
        require(request.keys() == {"v", "aud", "nonce", "sid"} and type(request["v"]) is int and request["v"] == 1
                and request["aud"] == config.audience and HEX.fullmatch(request["nonce"]) and HEX.fullmatch(request["sid"]),
                "invalid challenge")
        self.failure = "denied"
        issued = int(time.time())
        deadline = time.monotonic() + LIFETIME
        pin = enrollment(config)
        key, public = session_quote(config, pin, request, deadline)
        check_deadline(deadline, issued)
        token = sign(self.server.key, {**request, "iat": issued, "exp": issued + LIFETIME, "key": public,
                                       "policy": POLICY, "verdict": "pass"})
        send(self.request, {"token": token})

        self.failure = "invalid_request"
        message = receive(self.request, deadline)
        require(message.keys() == {"prove"} and HEX.fullmatch(message["prove"]), "invalid proof request")
        self.failure = "denied"
        binding = digest((token + "." + message["prove"]).encode("ascii")).hex()
        line = exchange(config.serial, "PROVE " + binding, b"PROOF ", deadline)
        signature = base64.b64decode(line.strip()[6:], validate=True)
        key.verify(signature, b"intentic-integrity-proof-v1 " + binding.encode("ascii"), ec.ECDSA(hashes.SHA256()))
        require(enrollment(config) == pin, "policy changed")
        check_deadline(deadline, issued)
        send(self.request, {"proof": encode(signature)})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    generate = actions.add_parser("keygen", help="create a private hsig/1 seed and write the raw public key to stdout")
    generate.add_argument("key", type=Path)
    serve = actions.add_parser("serve")
    for name in ("pin", "measurements", "key", "serial", "socket"):
        serve.add_argument("--" + name, type=Path, required=True)
    serve.add_argument("--audience", required=True)
    args = parser.parse_args()
    if args.action == "keygen":
        seed = secrets.token_bytes(64)
        pair = issuer(seed)
        with os.fdopen(os.open(args.key, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb") as output:
            output.write(seed)
        sys.stdout.buffer.write(b"".join(key.public_key().public_bytes_raw() for key in pair))
        return
    require(AUDIENCE.fullmatch(args.audience), "invalid audience")
    enrollment(args)
    require(args.key.stat().st_mode & 0o077 == 0, "protect the signing key with chmod 600")
    key = issuer(args.key.read_bytes())
    parent = args.socket.parent.stat()
    require(parent.st_uid == os.geteuid() and parent.st_mode & 0o022 == 0, "socket directory must be private to the verifier")
    os.umask(0o117)  # 0660. Only the verifier and its designated client group can connect.
    # One connection owns the serial port and the guest's pending key until it completes or expires.
    with socketserver.UnixStreamServer(str(args.socket), Handler) as server:
        server.config = args
        server.key = key
        try:
            signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
            print("Integrity verifier ready", flush=True)
            server.serve_forever()
        finally:
            args.socket.unlink(missing_ok=True)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, TypeError, OSError, UnsupportedAlgorithm) as error:
        sys.exit(f"Cannot start verifier ({error})")
