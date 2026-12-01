import { generateKeyPairSync } from "node:crypto";
import { newSealKeyPair } from "@intentic/sandbox-contract/keyring-seal";
import { fakeDpapi } from "./dpapi.testing.js";
import { fakeHello, helloV1Wrap, TEST_SCRYPT } from "./testing.js";
import {
    type Hello2Wrap,
    helloChallenge,
    type HelloEnrolment,
    newVaultKey,
    openDocument,
    sealDocument,
    unwrapHello,
    unwrapPassphrase,
    type VaultDocument,
    VaultFileSchema,
    wrapWithHello,
    wrapWithPassphrase,
} from "./vault.js";

const emptyDoc = (): VaultDocument => ({ v: 1, revision: 0, entries: {}, inbox: newSealKeyPair(), sync: newSealKeyPair(), peers: [], backends: [], pins: {} });

describe("the vault", () => {
    test("opens with its key and with nothing else", () => {
        const key = newVaultKey();
        const sealed = sealDocument(key, emptyDoc());
        expect(openDocument(key, sealed).v).toBe(1);
        expect(() => openDocument(newVaultKey(), sealed)).toThrow();
    });

    test("the passphrase unwraps the key, a wrong one unwraps nothing", async () => {
        const key = newVaultKey();
        const wrap = await wrapWithPassphrase(key, "correct horse battery staple", TEST_SCRYPT);
        expect((await unwrapPassphrase([wrap], "correct horse battery staple"))?.equals(key)).toBe(true);
        expect(await unwrapPassphrase([wrap], "wrong horse battery staple")).toBeUndefined();
    });
});

describe("the Windows Hello wrap", () => {
    const hello = fakeHello();
    // Another credential's: a Hello reset, or a key someone else made.
    // allow(crypto-primitives): Windows Hello signs with RSA-2048 PKCS#1 v1.5, outside our control (cryptography.md rule 7)
    const other = fakeHello(generateKeyPairSync("rsa", { modulusLength: 2048 }));
    const enrolment = (challenge = helloChallenge()): HelloEnrolment => ({ credential: "intentic-keyring-test", challenge, signature: hello.signatureOver(challenge), publicKey: hello.publicKey });
    const wrapped = async (key: Buffer, dpapi: ReturnType<typeof fakeDpapi> | undefined, made = enrolment()): Promise<Hello2Wrap> => {
        const result = await wrapWithHello(key, made, dpapi);
        if (!result.ok) {
            throw new Error(result.reason);
        }
        return result.wrap;
    };

    test("opens with the pinned key's signature and the DPAPI secret, and with nothing less", async () => {
        const key = newVaultKey();
        const dpapi = fakeDpapi();
        const wrap = await wrapped(key, dpapi);
        // A copy: Bun 1.4.5's toMatchObject writes its asymmetric matchers into the object it was handed.
        expect({ ...wrap }).toMatchObject({ method: "hello2", credential: "intentic-keyring-test", publicKey: hello.publicKey, dpapi: expect.any(String) });
        const opened = await unwrapHello(wrap, hello.signatureOver(wrap.challenge), dpapi);
        expect(opened.kind === "opened" && opened.key.equals(key)).toBe(true);
        // Another computer's DPAPI (or this one's, its key lost) gives the secret back to nobody.
        expect(await unwrapHello(wrap, hello.signatureOver(wrap.challenge), fakeDpapi())).toEqual({ kind: "no-secret", reason: "DPAPI: the data is invalid" });
        expect(await unwrapHello(wrap, hello.signatureOver(wrap.challenge), undefined)).toEqual({ kind: "no-secret", reason: "DPAPI is not available here" });
        // The secret is not optional once there: a wrap stripped of it does not open with the signature alone.
        const { dpapi: _stripped, ...bare } = wrap;
        expect(await unwrapHello(bare, hello.signatureOver(wrap.challenge), dpapi)).toEqual({ kind: "closed" });
    });

    test("a signature that is not the pinned key's over the challenge is refused before anything else", async () => {
        const dpapi = fakeDpapi();
        const wrap = await wrapped(newVaultKey(), dpapi);
        dpapi.calls.unprotect = 0;
        expect(await unwrapHello(wrap, other.signatureOver(wrap.challenge), dpapi)).toEqual({ kind: "not-pinned" });
        expect(await unwrapHello(wrap, hello.signatureOver(helloChallenge()), dpapi)).toEqual({ kind: "not-pinned" });
        expect(await unwrapHello(wrap, Buffer.alloc(256, 7), dpapi)).toEqual({ kind: "not-pinned" });
        expect(dpapi.calls.unprotect).toBe(0);
        // Nor is a wrap made for a signature its key does not verify.
        const challenge = helloChallenge();
        expect(await wrapWithHello(newVaultKey(), { ...enrolment(challenge), signature: other.signatureOver(challenge) }, dpapi)).toEqual({
            ok: false,
            reason: "the Windows Hello signature does not verify under the key it came with",
        });
    });

    test("its credential and pinned key are bound to it: swapping either leaves it shut", async () => {
        const dpapi = fakeDpapi();
        const wrap = await wrapped(newVaultKey(), dpapi);
        expect(await unwrapHello({ ...wrap, credential: "intentic-keyring-other" }, hello.signatureOver(wrap.challenge), dpapi)).toEqual({ kind: "closed" });
        // A key swapped in with a signature of its own passes the pin check it brought, and still opens nothing.
        expect(await unwrapHello({ ...wrap, publicKey: other.publicKey }, other.signatureOver(wrap.challenge), dpapi)).toEqual({ kind: "closed" });
    });

    test("where DPAPI is missing or fails, it is the signature's alone, pin check and binding kept, and says why", async () => {
        const key = newVaultKey();
        const off = fakeDpapi();
        off.available = false;
        for (const [dpapi, why] of [
            [undefined, "DPAPI is not available here"],
            [off, "DPAPI: the fake is switched off"],
        ] as const) {
            const result = await wrapWithHello(key, enrolment(), dpapi);
            expect(result).toMatchObject({ ok: true, withoutDpapi: why });
            const wrap = result.ok ? result.wrap : undefined;
            expect(wrap === undefined ? "missing" : "dpapi" in wrap).toBe(false);
            if (wrap !== undefined) {
                const opened = await unwrapHello(wrap, hello.signatureOver(wrap.challenge), undefined);
                expect(opened.kind === "opened" && opened.key.equals(key)).toBe(true);
                expect(await unwrapHello(wrap, other.signatureOver(wrap.challenge), undefined)).toEqual({ kind: "not-pinned" });
                expect(await unwrapHello({ ...wrap, credential: "intentic-keyring-other" }, hello.signatureOver(wrap.challenge), undefined)).toEqual({ kind: "closed" });
            }
        }
    });

    test("a wrap from before still opens, now only for its pinned key's signature", async () => {
        const key = newVaultKey();
        const made = enrolment();
        const pinned = helloV1Wrap(key, made);
        const opened = await unwrapHello(pinned, made.signature, undefined);
        expect(opened.kind === "opened" && opened.key.equals(key)).toBe(true);
        expect(await unwrapHello(pinned, other.signatureOver(made.challenge), undefined)).toEqual({ kind: "not-pinned" });
        // One from before keys were pinned has nothing to check against: it opens for the signature it was made with.
        const { publicKey: _unpinned, ...unpinned } = helloV1Wrap(key, made);
        expect((await unwrapHello(unpinned, made.signature, undefined)).kind).toBe("opened");
        expect(await unwrapHello(unpinned, Buffer.alloc(256, 8), undefined)).toEqual({ kind: "closed" });
    });

    test("a vault file holding either wrap parses, and the `dpapi` method nothing ever wrote is gone", async () => {
        const key = newVaultKey();
        const made = enrolment();
        const file = { v: 1, wraps: [await wrapWithPassphrase(key, "correct horse battery staple", TEST_SCRYPT), helloV1Wrap(key, made), await wrapped(key, fakeDpapi(), made)], sealed: sealDocument(key, emptyDoc()), open: { entries: [], backends: [], peers: [], revision: 0, copies: {}, pendingInbox: [], pendingSync: [] } };
        expect(VaultFileSchema.safeParse(file).success).toBe(true);
        expect(VaultFileSchema.safeParse({ ...file, wraps: [{ method: "dpapi", blob: "AAAA" }] }).success).toBe(false);
    });
});
