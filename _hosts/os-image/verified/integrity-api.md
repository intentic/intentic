# Intentic OS integrity API and TypeScript SDK

Lets an application backend check, before one protected action, that a separate verifier accepted a fresh boot quote from an enrolled machine.

This is a [lab pilot](README.md). The check does not say which application runs, or that the kernel is still sound.

## Try it

With Node.js 22.18+ and workspace dependencies installed, from this folder:

```bash
bash build-sdk.sh /tmp/intentic-sdk
node /tmp/intentic-sdk/integrity.test.mjs
```

## Start the verifier

Needs `tpm2-tools` and Python `cryptography` with ML-DSA-87. [Enroll the machine](README.md#check-a-machine-from-a-separate-verifier) first, keeping `pc.json` and `measurements.json` in a private `$state` folder.

```bash
python3 integrity.py keygen "$state/issuer.key" > "$state/issuer.pub"
python3 integrity.py serve --serial /dev/ttyUSB0 --audience games.example \
    --socket "$state/integrity.sock" --key "$state/issuer.key" \
    --pin "$state/pc.json" --measurements "$state/measurements.json"
```

Give the backend `issuer.pub` over a trusted channel.

## Connect an application

Use one TLS 1.3 connection for the whole exchange. A proxy that ends TLS breaks the check.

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

The backend has 60 seconds to accept one proof. Any failure or timeout leaves the action unavailable.

The protocol is defined in [integrity.py](integrity.py) and [integrity-sdk.mts](integrity-sdk.mts).
