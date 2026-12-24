// Pins what crypto-primitives reads as a raw public-key use: node:crypto's curves, RSA and one-shot signatures under any
// name they were imported by, WebCrypto asked for a classical key, a public-key library imported, and the Rust and
// Kotlin primitives by path or class; never a comment quoting one, a type-only import, the suites' own homes, a test,
// or a site that says why.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rules } from "./doors.rules.mjs";
import { findSites } from "./lib/file-rules.mjs";

const rule = rules.find((each) => each.id === `crypto-primitives`);
const cryptoCalls = (text, path = `src/a.ts`) => findSites(rule, path, text).sites;
const lines = (text, path) => cryptoCalls(text, path).map(({ line }) => line);

test("node:crypto making a classical key pair, agreeing a key, signing by stream or encrypting with RSA is judged", () => {
    assert.deepEqual(
        lines(
            [
                `const a = generateKeyPairSync("x25519");`,
                "const b = generateKeyPairSync(`ec`, { namedCurve: `P-256` });",
                `const c = await makePair("rsa");`,
                `generateKeyPair('rsa-pss', options, done);`,
                `const shared = diffieHellman({ privateKey, publicKey });`,
                `const ecdh = createECDH("prime256v1");`,
                `const s = createSign("RSA-SHA256").update(input).sign(key);`,
                `const box = publicEncrypt(key, data);`,
            ].join(`\n`),
        ),
        [1, 2, 4, 5, 6, 7, 8],
    );
    assert.match(cryptoCalls(`generateKeyPairSync("ed25519")`)[0].why, /classical ed25519 key pair alone/);
    assert.match(cryptoCalls(`diffieHellman({ privateKey, publicKey })`)[0].why, /hkem\/1 agrees one with ML-KEM-1024/);
});

test("node:crypto's one-shot sign and verify are judged under whatever name or namespace imported them", () => {
    const code = [
        `import { createHash, sign as edSign, verify as verifyWithKey } from "node:crypto";`,
        `import crypto from "crypto";`,
        `const signature = edSign(null, payload, key);`,
        `const good = verifyWithKey("sha256", signed, key, signature);`,
        `const other = crypto.sign(undefined, payload, key);`,
        `const digest = createHash("sha256").update(payload).digest();`,
    ].join(`\n`);
    assert.deepEqual(lines(code), [3, 4, 5]);
    assert.match(cryptoCalls(code)[0].why, /node:crypto's sign is a classical signature alone/);
});

test("a sign or verify node:crypto did not hand over, a type import and a method of the same name are not uses", () => {
    assert.deepEqual(lines(`import { sign } from "./tokens.js";\nconst token = sign(null, claims);`), []);
    assert.deepEqual(lines(`import type { KeyObject } from "node:crypto";\nconst ok = hsig.verify(sig, message);`), []);
    assert.deepEqual(lines(`import { verify } from "node:crypto";\nconst ok = jwt.verify(token, secret);\nconst also = reverify(token);`), []);
});

test("WebCrypto is judged when asked for a classical key, not for a symmetric one", () => {
    assert.deepEqual(
        lines(
            [
                `const k = await subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);`,
                `const p = await crypto.subtle.generateKey(`,
                `    { name: "X25519" },`,
                `    true,`,
                `    ["deriveBits"],`,
                `);`,
                `const aes = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt"]);`,
                `const h = await crypto.subtle.digest("SHA-256", bytes);`,
            ].join(`\n`),
        ),
        [1, 2],
    );
    assert.match(cryptoCalls(`subtle.deriveBits({ name: "ECDH", public: key }, mine, 256)`)[0].why, /WebCrypto's ECDH is classical alone/);
});

test("a value import of a public-key library is judged however it is written; a type-only one is not", () => {
    assert.deepEqual(
        lines(
            [
                `import { x25519 } from "@noble/curves/ed25519.js";`,
                `import {`,
                `    ml_kem1024,`,
                `} from '@noble/post-quantum/ml-kem.js';`,
                `import webpush from "web-push";`,
                `const nacl = await import("tweetnacl");`,
                `const sodium = require("libsodium-wrappers");`,
                `export { schnorr } from "@noble/curves/secp256k1.js";`,
                `import type { CurveFn } from "@noble/curves/abstract/edwards.js";`,
                `import { sha256 } from "@noble/hashes/sha2.js";`,
                `import { gcm } from "@noble/ciphers/aes.js";`,
            ].join(`\n`),
        ),
        [1, 2, 5, 6, 7, 8],
    );
    assert.match(cryptoCalls(`import { ed25519 } from "@noble/curves/ed25519.js";`)[0].why, /^@noble\/curves is public-key cryptography by hand/);
});

test("Rust's ring and aws-lc-rs public-key modules and the curve and post-quantum crates are judged by path", () => {
    assert.deepEqual(
        lines(
            [
                `use aws_lc_rs::signature::{ED25519, UnparsedPublicKey};`,
                `use ring::{agreement, rand};`,
                `use aws_lc_rs::{digest, rand::SecureRandom, kem};`,
                `let key = x25519_dalek::StaticSecret::random();`,
                `use ml_kem::KemCore;`,
                `use aws_lc_rs::unstable::signature::ML_DSA_87_SIGNING;`,
                `use aws_lc_rs::digest::{SHA256, digest};`,
                `use aws_lc_rs::hkdf::{Salt, HKDF_SHA256};`,
                `// use ed25519_dalek::Signer;`,
            ].join(`\n`),
            `src/grant.rs`,
        ),
        [1, 2, 3, 4, 5, 6],
    );
    assert.match(cryptoCalls(`use ed25519_dalek::Signer;`, `src/a.rs`)[0].why, /the ed25519_dalek crate is one half of a suite at most/);
});

test("Blood's awslc functions for one key's half of a suite are judged; its hashes, ciphers and the suites are not", () => {
    assert.deepEqual(
        lines(
            [
                `if awslc.ed25519_verify(public, signed, sig) { return true }`,
                `awslc.x25519_agree_into(secret, public, mut shared)?`,
                `awslc.mlkem1024_decapsulate_into(secret, wire, mut shared)?`,
                `if !awslc.mldsa87_verify(public, signed, sig) { fail .Unsigned }`,
                `if sig.len() != awslc.ED25519_SIG_BYTES { fail .Short }`,
                `let digest = awslc.sha256(bytes)`,
                `if !awslc.hmac_sha256_verify(key, payload, tag) { fail .Unsigned }`,
                `pq_suite.hsig.verify(DOMAIN, payload, signature, key)`,
                `// awslc.ed25519_sign(secret, bytes) is what this replaced`,
            ].join(`\n`),
            `src/grant.blood`,
        ),
        [1, 2, 3, 4],
    );
});

test("Kotlin's BouncyCastle classes and JCA's public-key engines are judged; a constant and a symmetric cipher are not", () => {
    assert.deepEqual(
        lines(
            [
                `import org.bouncycastle.crypto.agreement.X25519Agreement`,
                `val gen = MLKEMGenerator(random)`,
                `val seed = ByteArray(Hkem.MLKEM_SEED_BYTES)`,
                `val g = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, ANDROID_KEYSTORE)`,
                `val s = Signature.getInstance("SHA256withECDSA")`,
                `val rsa = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding")`,
                `val aes = Cipher.getInstance("AES/GCM/NoPadding")`,
                `val digest = MessageDigest.getInstance("SHA-256")`,
            ].join(`\n`),
            `app/src/main/kotlin/Seal.kt`,
        ),
        [1, 2, 4, 5, 6],
    );
});

test("each language's shapes are read only in that language's files", () => {
    assert.deepEqual(lines(`use ring::signature;`, `src/a.ts`), []);
    assert.deepEqual(lines(`const shared = diffieHellman({ privateKey, publicKey });`, `src/a.rs`), []);
    assert.deepEqual(lines(`val a = X25519Agreement()`, `src/a.rs`), []);
});

test("prose quoting a primitive is not a use", () => {
    assert.deepEqual(lines(`// never generateKeyPairSync("x25519") here: hkem/1 makes the pair\n/* diffieHellman({ privateKey, publicKey }) */`), []);
    assert.deepEqual(lines(`/// ring::signature::Ed25519KeyPair is what this replaced`, `src/a.rs`), []);
});

test("a site that says why is excused, on its line or in the comment block above it, and only with a reason", () => {
    assert.deepEqual(lines(`const pair = generateKeyPairSync("ed25519"); // allow(crypto-primitives): an SSH user key, which ssh fixes`), []);
    assert.deepEqual(lines(`// allow(crypto-primitives): an SSH user key, which ssh fixes\nconst pair = generateKeyPairSync("ed25519");`), []);
    assert.deepEqual(lines(`// allow(crypto-primitives):\nconst pair = generateKeyPairSync("ed25519");`), [2]);
    assert.deepEqual(lines(`// allow(crypto-primitives): s2s/1 key sets are still read\nuse ed25519_dalek::Signer;`, `src/a.rs`), []);
    assert.deepEqual(findSites(rule, `src/a.ts`, `// allow(crypto-primitives): nothing here\nconst digest = createHash("sha256");`).idle, [1]);
});

test("the suites' homes, the golden writer, tests and fixtures are not read; everything else in the four languages is", () => {
    for (const home of [
        `_shared/sandbox-contract/src/protocol/crypto/hkem.ts`,
        `_shared/pq-suite/src/hsig.rs`,
        `_shared/awslc/src/awslc.blood`,
        `_devices/android/device/src/main/kotlin/dev/intentic/device/passwords/Hkem.kt`,
        `_shared/sandbox-contract/scripts/write-crypto-golden.mjs`,
        `_devices/keyring/src/service/hello-verify.test.ts`,
        `_shared/sandbox-contract/src/protocol/s2s/passkey-cosign.testing.ts`,
        `_platform/api/src/testing.ts`,
        `_platform/ingress/src/rules/grant_tests.blood`,
        `_hosts/ic/src/sandbox/device_move/tests.rs`,
        `_devices/android/device/src/test/kotlin/dev/intentic/device/passwords/SealGoldenTest.kt`,
        `_editor/web/src/env.d.ts`,
    ]) {
        assert.equal(rule.subjects(home), false, home);
    }
    for (const subject of [
        `_shared/sandbox-contract/src/policy/keyring-seal.ts`,
        `_shared/sandbox-contract/src/protocol/s2s/kem.ts`,
        `_devices/android/device/src/main/kotlin/dev/intentic/device/passwords/Seal.kt`,
        `_platform/ingress/src/rules/grant.blood`,
        `_editor/web/src/features/Thing.vue`,
        `_shared/sandbox-contract/scripts/write-grant-vectors.mjs`,
    ]) {
        assert.equal(rule.subjects(subject), true, subject);
    }
    assert.equal(rule.subjects(`docs/guide/security.md`), false);
});
