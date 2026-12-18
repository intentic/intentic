import assert from "node:assert/strict";
import { HSIG_SUITE, hsigKeyPairFromSeed, hsigPublicToBytes, hsigSign, hsigSigToBytes } from "@intentic/sandbox-contract/crypto";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { connect, createServer, type TLSSocket, type ConnectionOptions } from "node:tls";
import { beginAdmission, type Challenge, IntegrityError, presentIntegrity, tlsBinding } from "./integrity-sdk.mjs";

const audience = "games.example";
const session = "match-42/connection-8";
const issuer = hsigKeyPairFromSeed(HSIG_SUITE, randomBytes(64));
const player = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const key = player.publicKey.export({ format: "der", type: "spki" }).toString("base64url");
const channel = randomBytes(32);
const start = (verifier: Uint8Array = hsigPublicToBytes(issuer.public), binding: Uint8Array = channel) =>
    beginAdmission({ audience, session, verifier, channel: binding });

type ClaimChanges = Partial<Record<"aud" | "sid" | "nonce" | "verdict" | "policy" | "iat" | "exp" | "key" | "v" | "device", string | number>>;

function signed({ challenge }: ReturnType<typeof start>, changes: ClaimChanges = {}, suite: string = HSIG_SUITE) {
    const { aud, nonce, sid, v } = challenge;
    const iat = Math.floor(Date.now() / 1000);
    const claims = { aud, exp: iat + 60, iat, key, nonce, policy: "intentic.verified-boot.v1", sid, v, verdict: "pass", ...changes };
    const data = `${suite}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}`;
    const signature = hsigSign("intentic-os/integrity-v1", Buffer.from(data), issuer);
    return `${data}.${Buffer.from(hsigSigToBytes(signature)).toString("base64url")}`;
}

function prove(token: string, nonce: string, signer = player) {
    const bound = createHash("sha256")
        .update(`intentic-integrity-channel-v1 ${nonce} ${channel.toString("hex")}`)
        .digest("hex");
    const binding = createHash("sha256").update(`${token}.${bound}`).digest("hex");
    return sign("sha256", Buffer.from(`intentic-integrity-proof-v1 ${binding}`), signer.privateKey).toString("base64url");
}

function testAdmission() {
    const now = Math.floor(Date.now() / 1000);
    for (const change of [
        { aud: "other.example" },
        { sid: "1".repeat(64) },
        { nonce: "0".repeat(64) },
        { verdict: "failed" },
        { policy: "other-policy" },
        { iat: now + 30, exp: now + 90 },
        { iat: now - 60, exp: now },
        { exp: now + 300 },
        { key: "malformed" },
        { v: 2 },
        { device: "private identifier" },
    ]) {
        const check = start();
        assert.throws(() => check.requestProof(signed(check, change)));
        assert.throws(() => check.requestProof(signed(check)), /already_used/);
    }
    assert.throws(() => start(issuer.public.ed25519), /invalid_verifier/);
    const wrongIssuer = start(hsigPublicToBytes(hsigKeyPairFromSeed(HSIG_SUITE, randomBytes(64)).public));
    assert.throws(() => wrongIssuer.requestProof(signed(wrongIssuer)), /denied/);
    const wrongAlgorithm = start();
    assert.throws(() => wrongAlgorithm.requestProof(signed(wrongAlgorithm, {}, "none")), /denied/);
    for (const half of ["ed25519", "ml-dsa-87", "truncated"]) {
        const attempt = start();
        const [suite, claims, sig] = signed(attempt).split(".");
        assert.ok(sig);
        const bytes = Buffer.from(sig, "base64url");
        if (half !== "truncated") {
            const index = half === "ed25519" ? 0 : 64;
            bytes.writeUInt8(bytes.readUInt8(index) ^ 1, index);
        }
        const damaged = half === "truncated" ? bytes.subarray(0, 64) : bytes;
        assert.throws(() => attempt.requestProof(`${suite}.${claims}.${damaged.toString("base64url")}`), /denied/);
    }
    const check = start();
    const token = signed(check);
    const nonce = check.requestProof(token);
    const proof = prove(token, nonce);
    assert.throws(() => start().requestProof(token), /denied/);
    assert.throws(() => check.requestProof(token), /already_used/);
    assert.throws(() => start().admit(proof), IntegrityError);
    assert.equal(check.admit(proof).policy, "intentic.verified-boot.v1");
    assert.throws(() => check.admit(proof), /no_pending_proof/);
    for (const kind of ["wrong-key", "wrong-nonce", "other-token", "expired"]) {
        const next = start();
        const value = signed(next);
        const second = next.requestProof(value);
        const signer = kind === "wrong-key" ? generateKeyPairSync("ec", { namedCurve: "prime256v1" }) : player;
        const answer = prove(kind === "other-token" ? token : value, kind === "wrong-nonce" ? nonce : second, signer);
        const clock = Date.now;
        try {
            if (kind === "expired") {
                Date.now = () => clock() + 61000;
            }
            assert.throws(() => next.admit(answer), kind === "expired" ? /expired/ : /denied/);
        } finally {
            Date.now = clock;
        }
        assert.throws(() => next.admit(prove(value, second)), /no_pending_proof/);
    }
    process.stdout.write(
        "PASS SDK checks both hsig/1 signatures, recipient, session, challenge, policy, expiry, issuer, possession and single use\n",
    );
}

function sender(source: TLSSocket, destination: TLSSocket) {
    const lines = createInterface({ input: destination })[Symbol.asyncIterator]();
    return async (data: Challenge | string) => {
        source.write(`${JSON.stringify(data)}\n`);
        const line = await lines.next();
        assert.ok(!line.done, "TLS peer closed before replying");
        return JSON.parse(line.value);
    };
}

async function testGuest(socketPath: string, publicPath: string, backend: TLSSocket, client: TLSSocket, other: TLSSocket) {
    const serverChannel = tlsBinding(backend);
    const clientChannel = tlsBinding(client);
    const toClient = sender(backend, client);
    const toBackend = sender(client, backend);
    const verifier = readFileSync(publicPath);
    const wrong = beginAdmission({ audience: "other.example", session, verifier, channel: serverChannel });
    await assert.rejects(presentIntegrity({ socketPath, channel: clientChannel, ...wrong }), /invalid_request/);
    const keys = new Set();
    for (let i = 0; i < 2; i++) {
        const check = start(verifier, serverChannel);
        const before = performance.now();
        const proof = await presentIntegrity({
            socketPath,
            channel: clientChannel,
            challenge: await toClient(check.challenge),
            async requestProof(token) {
                const second = check.requestProof(await toBackend(token));
                const data = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
                assert.deepEqual(Object.keys(data), ["aud", "exp", "iat", "key", "nonce", "policy", "sid", "v", "verdict"]);
                keys.add(data.key);
                assert.throws(() => start(verifier).requestProof(token), /denied/);
                return toClient(second);
            },
        });
        assert.equal(check.admit(await toBackend(proof)).policy, "intentic.verified-boot.v1");
        assert.throws(() => check.admit(proof), /no_pending_proof/);
        process.stdout.write(`PASS session admission in ${(performance.now() - before).toFixed(1)} ms\n`);
    }
    assert.equal(keys.size, 2);
    const swapped = start(verifier, serverChannel);
    const relayed = await presentIntegrity({ socketPath, channel: tlsBinding(other), ...swapped });
    assert.throws(() => swapped.admit(relayed), /denied/);
    // The test relay corrupts each of these exchanges in turn.
    for (const failure of ["stale quote", "substituted key", "forged proof", "withdrawn approval"]) {
        await assert.rejects(presentIntegrity({ socketPath, channel: clientChannel, ...start(verifier, serverChannel) }), /denied/, failure);
    }
    process.stdout.write("PASS new keys, mismatched channels, replayed quote, substituted key, forged proof and withdrawn approval checks\n");
}

testAdmission();
await assert.rejects(presentIntegrity({ socketPath: "/dev/null/unavailable", channel, ...start() }), /unavailable/);
if (process.argv[2]) {
    const [, , socketPath, publicPath, certPath, keyPath] = process.argv;
    assert.ok(socketPath && publicPath && certPath && keyPath);
    const cert = readFileSync(certPath);
    const server = createServer({ cert, key: readFileSync(keyPath), minVersion: "TLSv1.3" });
    const path = `${socketPath}.tls`;
    server.listen(path);
    await once(server, "listening");
    const peer = once(server, "secureConnection");
    const options: ConnectionOptions = { path, ca: cert, servername: "localhost", minVersion: "TLSv1.3" };
    const client = connect(options);
    let other;
    try {
        await once(client, "secureConnect");
        const [backend] = await peer;
        other = connect(options);
        await once(other, "secureConnect");
        assert.deepEqual(tlsBinding(backend), tlsBinding(client));
        await testGuest(socketPath, publicPath, backend, client, other);
    } finally {
        other?.destroy();
        client.destroy();
        server.close();
    }
}
