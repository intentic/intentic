#!/usr/bin/env bun
// Writes the `ig2` cases of src/protocol/ingress-contract.fixture.json (`publicKeyPq`, `grantsPq`): grants signed with
// hsig/1 that the edge (`_platform/ingress/src/rules/grant.blood`) and the contract (`ingress-contract.test.ts`) must answer
// alike. The key comes from a label and the signatures are deterministic, so a run writes the same file again; every
// other section of the fixture is written back as it was.
//
//   bun --conditions=@intentic/src _shared/sandbox-contract/scripts/write-grant-vectors.mjs
import { createPrivateKey, sign as edSign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { HSIG_SEED_BYTES, hsigKeyPairFromSeed, hsigSign, hsigSigToBytes } from "../src/protocol/crypto/index.ts";
import { HYBRID_TOKEN_DOMAINS, hybridPublicKeyText } from "../src/policy/platform-tokens/hybrid-token.ts";

const FIXTURE = new URL("../src/protocol/ingress-contract.fixture.json", import.meta.url);

// `length` bytes derived from a label: SHA-256 of "<label>:<i>" for i = 0, 1, … concatenated and cut.
const derived = (label, length) => {
    const blocks = [];
    for (let index = 0; blocks.length * 32 < length; index++) {
        blocks.push(sha256(utf8ToBytes(`${label}:${index}`)));
    }
    return concatBytes(...blocks).slice(0, length);
};

const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
const keys = hsigKeyPairFromSeed("hsig/1", derived("intentic ingress-contract fixture ig2", HSIG_SEED_BYTES));
const stranger = hsigKeyPairFromSeed("hsig/1", derived("intentic ingress-contract fixture ig2 stranger", HSIG_SEED_BYTES));
const json = (claim) => utf8ToBytes(JSON.stringify(claim));
const hybrid = (payload, signer = keys, domain = HYBRID_TOKEN_DOMAINS.ig2) => b64(hsigSigToBytes(hsigSign(domain, payload, signer, true)));
const token = (prefix, payload, signature) => `${prefix}.${b64(payload)}.${signature}`;

const first = json({ sub: "abcdef012345", iat: 1700000000 });
const second = json({ sub: "0123456789ab", iat: 1757000000 });
// An Ed25519 key of the hybrid seed's own, PKCS8 DER around its 32-byte seed (RFC 8410), for a classical signature.
const edKey = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), keys.ed25519]), format: "der", type: "pkcs8" });

const grantsPq = [
    { token: token("ig2", first, hybrid(first)), claim: { sandboxId: "abcdef012345", issuedAt: 1700000000 } },
    { token: token("ig2", second, hybrid(second)), claim: { sandboxId: "0123456789ab", issuedAt: 1757000000 } },
    // A forged payload under a real signature.
    { token: token("ig2", json({ sub: "000000000000", iat: 1 }), hybrid(first)), claim: null },
    // The right key under another kind's domain: an owner ticket's signature is never a grant's.
    { token: token("ig2", first, hybrid(first, keys, HYBRID_TOKEN_DOMAINS.ot2)), claim: null },
    { token: token("ig2", first, hybrid(first, stranger)), claim: null },
    // The hybrid signature under the classical prefix, and a classical signature under the hybrid one.
    { token: token("ig1", first, hybrid(first)), claim: null },
    // allow(crypto-primitives): a negative vector: a classical signature under the hybrid prefix, which every verifier must refuse
    { token: token("ig2", first, b64(edSign(null, first, edKey))), claim: null },
    // Three bytes short, and a fourth part.
    { token: token("ig2", first, hybrid(first).slice(0, -4)), claim: null },
    { token: `${token("ig2", first, hybrid(first))}.x`, claim: null },
    // Signed, but no claim: no `iat`, and an id that is not 12 lowercase hex.
    { token: token("ig2", json({ sub: "abcdef012345" }), hybrid(json({ sub: "abcdef012345" }))), claim: null },
    { token: token("ig2", json({ sub: "ABCDEF012345", iat: 1 }), hybrid(json({ sub: "ABCDEF012345", iat: 1 }))), claim: null },
    { token: "ig2", claim: null },
    { token: "ig2..", claim: null },
];

// The fixture's own layout: one case per line, a top-level object's keys spaced, a nested one's tight. Its values are
// JSON.parse's, so an object among them is a plain one.
const isRecord = (value) => value?.constructor === Object;
const inline = (value) =>
    isRecord(value)
        ? `{${Object.entries(value)
              .map(([key, inner]) => `${JSON.stringify(key)}: ${inline(inner)}`)
              .join(", ")}}`
        : JSON.stringify(value);
const line = (value) =>
    isRecord(value)
        ? `{ ${Object.entries(value)
              .map(([key, inner]) => `${JSON.stringify(key)}: ${inline(inner)}`)
              .join(", ")} }`
        : JSON.stringify(value);
const layout = (fixture) =>
    `{\n${Object.entries(fixture)
        .map(([key, value]) =>
            Array.isArray(value) ? `    ${JSON.stringify(key)}: [\n${value.map((item) => `        ${line(item)}`).join(",\n")}\n    ]` : `    ${JSON.stringify(key)}: ${JSON.stringify(value)}`,
        )
        .join(",\n")}\n}\n`;

const { publicKey, grants, publicKeyPq: _key, grantsPq: _grants, ...rest } = JSON.parse(readFileSync(FIXTURE, "utf8"));
writeFileSync(FIXTURE, layout({ publicKey, grants, publicKeyPq: hybridPublicKeyText(keys.public), grantsPq, ...rest }));
