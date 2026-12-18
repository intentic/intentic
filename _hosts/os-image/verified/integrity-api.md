# Intentic OS integrity API and TypeScript SDK

Use the [SDK](integrity-sdk.mts) to check one protected action, such as joining a match. The
application backend decides whether to admit the session. A successful check means the independent
verifier accepted a fresh boot and module quote from the enrolled machine, and the guest answered a
second challenge with the temporary key bound to that quote.

This is a lab profile. The [verified guest](README.md) runs only the quote service. The application
client runs beside the verifier on a separate Linux computer. The check cannot establish which game
or application is running, whether the kernel is still trustworthy, or whether someone is cheating.

## Try it

Use Node.js 22.18+ or 24. In a checkout with the workspace dependencies installed, run the
following from this directory. The build bundles the repository's `hsig/1` implementation with
the SDK. The standalone ZIP already contains the two JavaScript files under `sdk/`.

```bash
bash build-sdk.sh /tmp/intentic-sdk
node /tmp/intentic-sdk/integrity.test.mjs
```

Copy `integrity-sdk.mjs`, `integrity-sdk.d.mts` and the license files into your application.
The test imports the bundled SDK and uses disposable keys. For a full exchange, run the
[VM test](README.md#run-the-test). It starts an
isolated guest with a software TPM, enrolls it and runs the API and [application example](integrity.test.mts)
with temporary certificates. It uses TLS 1.3 over a Unix socket. Nothing listens on TCP.

## Start the verifier

Use a dedicated verifier account with access to the serial port, Python 3, `tpm2-tools`
and a build of Python `cryptography` with ML-DSA-87 support. The VM test uses Fedora 44
with `python3-cryptography` 50 and OpenSSL 3.5. Store the
[enrollment and trusted build measurements](README.md#check-a-machine-from-a-separate-verifier)
outside the checkout. Use a new directory for the following one-time setup.

```bash
state="$HOME/intentic-verifier"
mkdir -m 700 "$state"
umask 077
cp /trusted/build/measurements.json "$state/measurements.json"
python3 verify.py enroll-local "$state/pc.json" --measurements "$state/measurements.json" --serial /dev/ttyUSB0
python3 integrity.py keygen "$state/issuer.key" > "$state/issuer.pub"
```

Pin the 2,624 raw bytes of `issuer.pub` on the backend through a trusted channel. Keep the signing key, enrollment,
serial port and verifier code out of the application's control. For a test with one trusted account,
run the following after rebooting the guest.

```bash
python3 integrity.py serve --serial /dev/ttyUSB0 --audience games.example \
    --socket "$state/integrity.sock" --key "$state/issuer.key" \
    --pin "$state/pc.json" --measurements "$state/measurements.json"
```

To separate accounts, put the socket in a directory owned by the verifier with mode 0710 and a
dedicated client group. Run the verifier with that effective group. Only the socket (0660) belongs
in the shared directory. Anyone with socket access can request checks for the configured audience
and occupy the serial link. Each verifier serves one device, one audience and one exchange at a time.

The verifier checks the approved PCR 11 measurement against the enrollment at startup, before each
quote and before returning the final proof. Withdrawing either file blocks new admissions through the
service. Stop the service and remove the public key from backend trust to revoke the issuer. A result
already accepted by an application needs its own expiry or termination policy.

## Connect an application

Run the check off the render thread. Tell the user which application will receive the verdict and
what it covers before requesting it. Use one authenticated TLS 1.3 connection throughout. Each side
derives its own binding from its local TLS socket. A reverse proxy that terminates TLS changes that
binding. Keep the clocks synchronized. The server rejects future timestamps and accepts no grace
period after expiry.

The examples use the application's existing `send` and `receive` functions for framed messages.
Keep the admission object on the backend, scoped to this connection and action. Use a random session
handle that the server associates with the authenticated user and match or transaction.

```ts
// Backend
import { readFileSync } from "node:fs";
import { beginAdmission, tlsBinding } from "./integrity-sdk.mjs";

const check = beginAdmission({
    verifier: readFileSync("/etc/example/issuer.pub"),
    audience: "games.example",
    session: matchSessionHandle,
    channel: tlsBinding(serverSocket),
});
await send(check.challenge);
const token = await receive();
await send(check.requestProof(token));
const result = check.admit(await receive());
// Only here may the backend admit this action. result.expiresAt is in Unix seconds.
```

```ts
// Client on the verifier computer
import { presentIntegrity, tlsBinding } from "./integrity-sdk.mjs";

const proof = await presentIntegrity({
    socketPath: "/run/example/integrity.sock",
    channel: tlsBinding(clientSocket),
    challenge: await receive(),
    async requestProof(token) {
        await send(token);
        return await receive();
    },
});
await send(proof);
```

Set transport deadlines and discard pending state on disconnect or error. The backend has 60 seconds
from challenge creation to accept one proof. A failed attempt consumes that step. To retry or renew,
start with a new `beginAdmission`. A timeout, outage or policy mismatch should leave the protected
action unavailable. For a game, offer a retry or unranked play. A failed check alone is insufficient
evidence for a ban.

## Protocol v1

The local socket accepts one exchange of newline-delimited ASCII JSON. Each request including the
newline must fit in 1,024 bytes. Wait for each reply. The first request must arrive within five
seconds. Duplicate or extra fields fail. Errors return a single `error` field with `invalid_request`,
`denied` or `unavailable`. Treat a closed socket as failure.

| Step | Client sends to verifier | Verifier returns |
| --- | --- | --- |
| Quote | `{"v":1,"aud":"games.example","nonce":"…","sid":"…"}` | `{"token":"…"}` |
| Possession | `{"prove":"…"}` | `{"proof":"…"}` |

The audience matches `[a-z0-9][a-z0-9._-]{0,127}` in full. All hashes and random challenges below
are SHA-256 digests or 32 random bytes encoded as lowercase hex. Use ASCII for the hash inputs except
where UTF-8 is specified. Base64url values omit padding.

1. The backend chooses a fresh `nonce`. The SDK computes `sid` as the hash of UTF-8
   `JSON.stringify([nonce, session])`. Keep personal data out of the handle. Short predictable
   values can be guessed from this hash.
2. The verifier mixes a fresh random salt with the challenge. The guest creates a P-256 signing
   key in the TPM's null hierarchy. Its quote binds the resulting challenge and the public key.
   The 33-byte quote input distinguishes this operation from the 32-byte enrollment command.
   The verifier checks the enrolled key, measurements and both logs before signing.
3. The token is `hsig/1.<payload>.<signature>` (up to 8,192 ASCII bytes). Base64url-encode
   the JSON payload with sorted keys and no whitespace. The only fields are `aud`, `exp`,
   `iat`, `key`, `nonce`, `policy`, `sid`, `v`, `verdict`. Expect the original challenge values,
   `intentic.verified-boot.v1`, `pass`, integer Unix seconds and `exp = iat + 60`. The key is
   base64url DER SubjectPublicKeyInfo. The verifier signs the ASCII string `hsig/1.<payload>`
   with `hsig/1` under the domain `intentic-os/integrity-v1`. Both algorithms sign the same bytes,
   prefixed with `intentic-sig/1 intentic-os/integrity-v1` and one LF. Require both signatures.
   The public key concatenates the raw Ed25519 and ML-DSA-87 keys (32 and 2,592 bytes).
   The signature field encodes the two raw signatures in that order (64 and 4,627 bytes together
   in one base64url string). ML-DSA uses pure mode with an empty context.
4. After verifying the token, the backend sends another random challenge. Both peers derive 32
   bytes with the [TLS exporter](https://www.rfc-editor.org/rfc/rfc8446#section-7.5), label
   `EXPORTER-Intentic-Integrity-v1` and empty context. Hex-encode those bytes locally. Set `prove`
   to the hash of `intentic-integrity-channel-v1 <second-challenge> <exporter-hex>`, substituting the
   values without brackets. The client sends only this hash to the verifier.
5. The guest signs `intentic-integrity-proof-v1 <binding>`, where `binding` is the hash of the
   compact token, a literal dot and `prove`. Use one space and no trailing newline. The verifier
   and backend each check the base64url DER ECDSA signature with SHA-256 and the session public key.
   The guest discards its pending key context after signing, on replacement or on timeout.

## Trust and privacy

The application receives the signed fields and the proof. Raw logs, paths and the stable TPM key
stay on the guest and verifier. The verifier retains the enrollment and discards request evidence
after processing. Avoid logging tokens. An issuer dedicated to one machine can still identify it.

The hybrid issuer signature covers the verdict. The TPM uses P-256 for its quote and proof.
The verifier trusts local enrollment and the measured guest service to generate and use the session
key as specified. It does not certify the key's hardware origin independently. The SDK rejects a
proof from a different TLS channel. A compromised client with access to the local API can still relay
a live exchange for another machine. The guest has no trusted path to the game's network stack.
Physical hardware qualification, anti-rollback enforcement and game-specific checks remain separate.
