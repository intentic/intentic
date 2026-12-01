import { readFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { hkemDecapsulate, hkemEncFromBytes, hkemEncToBytes, hkemKeyPairFromSeed, hkemOpen, hkemPublicToBytes, hkemSeal } from "./hkem.js";
import { hsigKeyPairFromSeed, hsigPublicFromBytes, hsigPublicToBytes, hsigSigFromBytes, hsigSign, hsigSigToBytes, hsigVerify, type SigSuite } from "./hsig.js";

// golden/crypto-suites.json is what the Rust and Kotlin ports are held to; this holds the TypeScript suites to it, so a
// change to either side's bytes shows here first. scripts/write-crypto-golden.mjs writes it.

interface HkemVector {
    readonly name: string;
    readonly info: string;
    readonly recipientSeed: string;
    readonly recipientPublic: string;
    readonly recipientMlkemSecret: string;
    readonly ephemeralSecret: string;
    readonly mlkemRandom: string;
    readonly context: string;
    readonly enc: string;
    readonly key: string;
    readonly nonce: string;
    readonly plaintext: string;
    readonly ciphertext: string;
}

interface SigVector {
    readonly suite: SigSuite;
    readonly name: string;
    readonly domain: string;
    readonly seed: string;
    readonly public: string;
    readonly message: string;
    readonly signature: string;
}

// SAFETY: the file is written only by scripts/write-crypto-golden.mjs, in this shape; a field it lacks fails a test below.
const golden = JSON.parse(readFileSync(join(packageRoot(import.meta.url), "golden", "crypto-suites.json"), "utf8")) as {
    hkem: readonly HkemVector[];
    hsig: readonly SigVector[];
    hsigRoot: readonly SigVector[];
};

const scripted = (...chunks: Uint8Array[]): ((length: number) => Uint8Array) => {
    const queue = [...chunks];
    return (length) => {
        const next = queue.shift();
        if (next?.length !== length) {
            throw new Error(`scripted randomness: asked for ${length} bytes`);
        }
        return next;
    };
};

describe.each(golden.hkem)("the hkem/1 golden vector $name", (vector) => {
    const keys = hkemKeyPairFromSeed(hexToBytes(vector.recipientSeed));
    const context = hexToBytes(vector.context);

    it("derives the recorded key pair from its seed", () => {
        expect(bytesToHex(hkemPublicToBytes(keys.public))).toBe(vector.recipientPublic);
        expect(bytesToHex(keys.mlkem1024)).toBe(vector.recipientMlkemSecret);
    });

    it("seals to the recorded bytes from the recorded randomness", () => {
        const random = scripted(hexToBytes(vector.ephemeralSecret), hexToBytes(vector.mlkemRandom), hexToBytes(vector.nonce));
        const sealed = hkemSeal(keys.public, hexToBytes(vector.plaintext), context, vector.info, random);
        expect(bytesToHex(hkemEncToBytes(sealed.enc))).toBe(vector.enc);
        expect(bytesToHex(sealed.ciphertext)).toBe(vector.ciphertext);
    });

    it("derives the recorded key and opens the recorded box", () => {
        const enc = hkemEncFromBytes(hexToBytes(vector.enc));
        if (enc === undefined) {
            throw new Error("the vector's encapsulation is the wrong length");
        }
        expect(bytesToHex(hkemDecapsulate(enc, keys, context, vector.info) ?? new Uint8Array())).toBe(vector.key);
        const opened = hkemOpen({ enc, nonce: hexToBytes(vector.nonce), ciphertext: hexToBytes(vector.ciphertext) }, keys, context, vector.info);
        expect(bytesToHex(opened ?? new Uint8Array())).toBe(vector.plaintext);
    });
});

describe.each([...golden.hsig, ...golden.hsigRoot])("the $suite golden vector $name", (vector) => {
    const keys = hsigKeyPairFromSeed(vector.suite, hexToBytes(vector.seed));
    const message = hexToBytes(vector.message);

    it("derives the recorded public key from its seed", () => {
        expect(bytesToHex(hsigPublicToBytes(keys.public))).toBe(vector.public);
    });

    it("verifies the recorded signature, and not a changed one", () => {
        const sig = hsigSigFromBytes(vector.suite, hexToBytes(vector.signature));
        const key = hsigPublicFromBytes(vector.suite, hexToBytes(vector.public));
        if (sig === undefined || key === undefined) {
            throw new Error("the vector's signature or key is the wrong length");
        }
        expect(hsigVerify(vector.suite, vector.domain, message, sig, key)).toBe(true);
        expect(hsigVerify(vector.suite, `${vector.domain}-other`, message, sig, key)).toBe(false);
    });

    // SLH-DSA takes seconds to sign; hsig/1's deterministic signature is cheap to make again and pins ML-DSA's bytes.
    it.skipIf(vector.suite !== "hsig/1")("makes the recorded signature again in deterministic mode", () => {
        expect(bytesToHex(hsigSigToBytes(hsigSign(vector.domain, message, keys, true)))).toBe(vector.signature);
    });
});
