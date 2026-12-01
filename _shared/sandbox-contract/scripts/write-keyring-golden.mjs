#!/usr/bin/env bun
// Writes the `hybrid` part of golden/keyring-seal.json: post-quantum (hkem/1) keyring boxes made from fixed inputs, so
// the phone app's Kotlin (SealGoldenTest.kt) seals and opens the same bytes as policy/keyring-seal.ts. The classical
// part of the file is kept exactly as it is. Every input is derived from a label, so a run writes the same file again;
// `src/policy/keyring-seal.test.ts` checks the TypeScript side still reproduces it.
//
//   bun --conditions=@intentic/src _shared/sandbox-contract/scripts/write-keyring-golden.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { keyFingerprint, phoneFingerprint, pqPublicKey, sealHybridWith } from "../src/policy/keyring-seal.ts";

const path = join(import.meta.dirname, "..", "golden", "keyring-seal.json");
const golden = JSON.parse(readFileSync(path, "utf8"));

// `length` bytes derived from a label: SHA-256 of "<label>:<i>" for i = 0, 1, … concatenated and cut.
const derived = (label, length) => {
    const blocks = [];
    for (let index = 0; blocks.length * 32 < length; index++) {
        blocks.push(sha256(utf8ToBytes(`${label}:${index}`)));
    }
    return Buffer.from(concatBytes(...blocks).slice(0, length));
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

// The classical golden pairs, each completed with an ML-KEM seed: what a pair minted before post-quantum keys becomes.
const completed = (name, pair) => {
    const full = { publicKey: pair.publicKey, privateKey: pair.privateKey, pq: derived(`keyring-seal hybrid ${name} pq`, 64).toString("base64url") };
    return { ...full, pqPublic: pqPublicKey(full), fingerprint: keyFingerprint(full.publicKey, pqPublicKey(full)) };
};

const recipient = completed("recipient", golden.recipient);
const phone = completed("phone", golden.phone);

const vector = (name, to, plaintext, purpose) => {
    const random = {
        ephemeral: derived(`keyring-seal hybrid ${name} ephemeral`, 32).toString("base64url"),
        mlkem: derived(`keyring-seal hybrid ${name} mlkem`, 32).toString("base64url"),
        nonce: derived(`keyring-seal hybrid ${name} nonce`, 12).toString("base64url"),
    };
    const bytes = (text) => Buffer.from(text, "base64url");
    const box = sealHybridWith({ key: to.publicKey, pq: to.pqPublic }, plaintext, purpose, scripted(bytes(random.ephemeral), bytes(random.mlkem), bytes(random.nonce)));
    return { name, plaintext, purpose, random, box };
};

// A presence key's DER stands in as fixed bytes: the fingerprint is over bytes, whatever key they encode.
const presence = derived("keyring-seal hybrid presence", 91).toString("base64");

golden.hybrid = {
    about: "hkem/1 boxes (info intentic-keyring/seal/v2, context the purpose's additional data). `pq` is ML-KEM-1024's seed d ‖ z; with `privateKey` it is the 96-byte hkem/1 seed. `random` is handed out in order: ephemeral X25519 secret, ML-KEM encapsulation randomness, nonce. Written by scripts/write-keyring-golden.mjs.",
    recipient,
    phone,
    phoneFingerprint: {
        presence,
        classical: phoneFingerprint(presence, phone.publicKey),
        hybrid: phoneFingerprint(presence, phone.publicKey, phone.pqPublic),
    },
    vectors: [
        vector("capture", recipient, "hunter2-long-enough", { kind: "capture", via: "Pixel 8", at: 1700000000000 }),
        vector("phone", phone, "secret-password", { kind: "phone", device: "phone-card-1", nonce: "abcdefghijklmnopqrstuv" }),
    ],
};

writeFileSync(path, `${JSON.stringify(golden, null, 2)}\n`);
