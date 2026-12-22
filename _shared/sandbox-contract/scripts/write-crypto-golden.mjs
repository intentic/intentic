#!/usr/bin/env bun
// Writes golden/crypto-suites.json: fixed inputs and the bytes hkem/1, hsig/1 and hsig-root/1 make from them, so the
// Rust (`_shared/pq-suite`) and Kotlin ports can be held to the TypeScript suites byte for byte. Every input is derived
// from a label, so a run writes the same file again; `src/protocol/crypto/golden.test.ts` checks the TypeScript side
// still reproduces it. Each SLH-DSA signature takes a few seconds.
//
//   bun --conditions=@intentic/src _shared/sandbox-contract/scripts/write-crypto-golden.mjs
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { ml_kem1024 } from "@noble/post-quantum/ml-kem.js";
import { x25519 } from "@noble/curves/ed25519.js";
import {
    hkemDecapsulate,
    hkemEncToBytes,
    hkemKeyPairFromSeed,
    hkemPublicToBytes,
    hkemSeal,
    hsigKeyPairFromSeed,
    hsigPublicToBytes,
    hsigSeedBytes,
    hsigSign,
    hsigSigToBytes,
} from "../src/protocol/crypto/index.ts";

// `length` bytes derived from a label: SHA-256 of "<label>:<i>" for i = 0, 1, … concatenated and cut.
const derived = (label, length) => {
    const blocks = [];
    for (let index = 0; blocks.length * 32 < length; index++) {
        blocks.push(sha256(utf8ToBytes(`${label}:${index}`)));
    }
    return concatBytes(...blocks).slice(0, length);
};

// A random source that hands out the given byte strings in order, and refuses a request of another length.
const scripted = (...chunks) => {
    const queue = [...chunks];
    return (length) => {
        const next = queue.shift();
        if (next?.length !== length) {
            throw new Error(`scripted randomness: asked for ${length} bytes, had ${next?.length}`);
        }
        return next;
    };
};

const hex = bytesToHex;

const hkemVector = (name, info, contextText, plaintextText) => {
    const seed = derived(`hkem/1 ${name} recipient`, 96);
    const keys = hkemKeyPairFromSeed(seed);
    const ephemeral = derived(`hkem/1 ${name} ephemeral`, 32);
    const mlkemRandom = derived(`hkem/1 ${name} mlkem`, 32);
    const nonce = derived(`hkem/1 ${name} nonce`, 12);
    const context = utf8ToBytes(contextText);
    const plaintext = utf8ToBytes(plaintextText);
    const sealed = hkemSeal(keys.public, plaintext, context, info, scripted(ephemeral, mlkemRandom, nonce));
    const key = hkemDecapsulate(sealed.enc, keys, context, info);
    const ssMlkem = ml_kem1024.decapsulate(sealed.enc.mlkem1024, keys.mlkem1024);
    const ssX25519 = x25519.getSharedSecret(ephemeral, keys.public.x25519);
    return {
        name,
        info,
        recipientSeed: hex(seed),
        recipientPublic: hex(hkemPublicToBytes(keys.public)),
        recipientMlkemSecret: hex(keys.mlkem1024),
        ephemeralSecret: hex(ephemeral),
        mlkemRandom: hex(mlkemRandom),
        context: hex(context),
        enc: hex(hkemEncToBytes(sealed.enc)),
        ssMlkem: hex(ssMlkem),
        ssX25519: hex(ssX25519),
        key: hex(key),
        nonce: hex(nonce),
        plaintext: hex(plaintext),
        ciphertext: hex(sealed.ciphertext),
    };
};

const sigVector = (suite, name, domain, messageText) => {
    const seed = derived(`${suite} ${name} signer`, hsigSeedBytes(suite));
    const keys = hsigKeyPairFromSeed(suite, seed);
    const message = utf8ToBytes(messageText);
    return {
        suite,
        name,
        domain,
        seed: hex(seed),
        public: hex(hsigPublicToBytes(keys.public)),
        message: hex(message),
        // Deterministic (no fresh randomness), so this file is reproducible; real signatures are hedged.
        signature: hex(hsigSigToBytes(hsigSign(domain, message, keys, true))),
    };
};

// A release's signed sums as _devices/machine's release-verify.integration.test.ts makes them (its SUMS and version): that
// suite also runs compiled ahead of time, where making this signature takes minutes on a busy machine.
const releaseSums = [
    ["intentic-machine-linux-amd64", "the agent's bytes"],
    ["ic-linux-amd64", "ic's bytes"],
    ["Intentic-1.340.0-x64-setup.exe", "installer"],
].map(([file, bytes]) => `${hex(sha256(utf8ToBytes(bytes)))}  ./${file}\n`);

const golden = {
    about:
        "Fixed inputs and outputs for the crypto suites (docs/architecture/cryptography.md). All bytes hex. Written by scripts/write-crypto-golden.mjs; do not edit by hand.",
    hkem: [
        hkemVector("short", "intentic-golden/v1", "golden context", "attack at dawn"),
        hkemVector("empty-context", "intentic-golden/v1 empty", "", "a password long enough to matter"),
    ],
    hsig: [sigVector("hsig/1", "token", "golden-token", "the bytes that matter")],
    hsigRoot: [
        sigVector("hsig-root/1", "release", "golden-release", "SHA256SUMS of a release"),
        sigVector("hsig-root/1", "release-sums", "intentic-release-sums", `1.400.0\n${releaseSums.join("")}`),
    ],
};

writeFileSync(join(import.meta.dirname, "..", "golden", "crypto-suites.json"), `${JSON.stringify(golden, null, 2)}\n`);
