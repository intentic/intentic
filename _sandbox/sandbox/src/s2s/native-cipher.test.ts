import { randomBytes } from "node:crypto";
import { generateKeySet, openEnvelope, sealEnvelope } from "@intentic/sandbox-contract/s2s";
import type { S2sPayload } from "@intentic/sandbox-contract/schemas/s2s";
import { nativeAead } from "./native-cipher.js";

// Node's own cipher in the envelope's place for one: what either seals the other opens, and it refuses what was changed.

const NOW = 1_800_000_000_000;
const PAYLOAD: S2sPayload = { kind: "message", text: "zażółć", attachments: [{ name: "a.bin", data: randomBytes(5000).toString("base64") }] };

const sealed = (aead: typeof nativeAead | undefined) => {
    const sender = generateKeySet();
    const me = generateKeySet();
    const envelope = sealEnvelope({
        addressing: { from: "far.example", to: "here.example", kind: "message", hops: 0, sentAt: NOW },
        payload: PAYLOAD,
        sender,
        recipient: me.public,
        ...(aead === undefined ? {} : { aead }),
    });
    return { envelope, keys: { sender: sender.public, keys: [me] } };
};

test("an envelope sealed by either cipher opens under the other", () => {
    const native = sealed(nativeAead);
    const contract = sealed(undefined);
    for (const answer of [openEnvelope(native.envelope, native.keys), openEnvelope(contract.envelope, { ...contract.keys, aead: nativeAead })]) {
        expect(answer).toMatchObject({ ok: true, payload: PAYLOAD });
    }
});

test("a body, a key or a header that was changed is refused", () => {
    const key = randomBytes(32);
    const nonce = randomBytes(12);
    const aad = Buffer.from("the header");
    const body = nativeAead(key, nonce, aad).encrypt(Buffer.from("said"));
    expect(Buffer.from(nativeAead(key, nonce, aad).decrypt(body)).toString()).toBe("said");

    const changed = Uint8Array.from(body);
    changed[0] = (changed[0] ?? 0) ^ 1;
    expect(() => nativeAead(key, nonce, aad).decrypt(changed)).toThrow();
    expect(() => nativeAead(randomBytes(32), nonce, aad).decrypt(body)).toThrow();
    expect(() => nativeAead(key, nonce, Buffer.from("another header")).decrypt(body)).toThrow();
    // Too short to hold its tag, which a shorter one would otherwise be read from.
    expect(() => nativeAead(key, nonce, aad).decrypt(body.subarray(0, 9))).toThrow();
});
