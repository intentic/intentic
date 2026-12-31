// Pins what crypto-primitives reads as a raw public-key use in each language (a line marked with ← is one), and which
// files it reads.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rules } from "./doors.rules.mjs";
import { findSites } from "./lib/file-rules.mjs";

const rule = rules.find((each) => each.id === `crypto-primitives`);
const MARK = / *←$/u;

const SAMPLES = {
    "src/node.ts": `
import { createHash, sign as edSign, verify as verifyWithKey } from "node:crypto";
import crypto from "crypto";
const a = generateKeyPairSync("x25519"); ←
const b = generateKeyPairSync(\`ec\`, { namedCurve: \`P-256\` }); ←
const c = await makePair("rsa");
generateKeyPair('rsa-pss', options, done); ←
const shared = diffieHellman({ privateKey, publicKey }); ←
const ecdh = createECDH("prime256v1"); ←
const s = createSign("RSA-SHA256").update(input).sign(key); ←
const box = publicEncrypt(key, data); ←
const signature = edSign(null, payload, key); ←
const good = verifyWithKey("sha256", signed, key, signature); ←
const other = crypto.sign(undefined, payload, key); ←
const digest = createHash("sha256").update(payload).digest();
const ok = jwt.verify(token, secret);
// never generateKeyPairSync("x25519") here: hkem/1 makes the pair
/* diffieHellman({ privateKey, publicKey }) */
val pair = X25519Agreement()`,
    "src/not-nodes.ts": `
import { sign } from "./tokens.js";
import type { KeyObject } from "node:crypto";
const token = sign(null, claims);
const good = hsig.verify(sig, message);`,
    "src/web.ts": `
const k = await subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]); ←
const p = await crypto.subtle.generateKey( ←
    { name: "X25519" },
    true,
    ["deriveBits"],
);
const bits = subtle.deriveBits({ name: "ECDH", public: key }, mine, 256); ←
const aes = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt"]);
const h = await crypto.subtle.digest("SHA-256", bytes);`,
    "src/libraries.ts": `
import { x25519 } from "@noble/curves/ed25519.js"; ←
import { ←
    ml_kem1024,
} from '@noble/post-quantum/ml-kem.js';
import webpush from "web-push"; ←
const nacl = await import("tweetnacl"); ←
const sodium = require("libsodium-wrappers"); ←
export { schnorr } from "@noble/curves/secp256k1.js"; ←
import type { CurveFn } from "@noble/curves/abstract/edwards.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { gcm } from "@noble/ciphers/aes.js";`,
    "src/grant.rs": `
use aws_lc_rs::signature::{ED25519, UnparsedPublicKey}; ←
use ring::{agreement, rand}; ←
use aws_lc_rs::{digest, rand::SecureRandom, kem}; ←
let key = x25519_dalek::StaticSecret::random(); ←
use ml_kem::KemCore; ←
use aws_lc_rs::unstable::signature::ML_DSA_87_SIGNING; ←
use aws_lc_rs::digest::{SHA256, digest};
use aws_lc_rs::hkdf::{Salt, HKDF_SHA256};
// use ed25519_dalek::Signer;
/// ring::signature::Ed25519KeyPair is what this replaced
const shared = diffieHellman({ privateKey, publicKey });`,
    "src/grant.blood": `
if awslc.ed25519_verify(public, signed, sig) { return true } ←
awslc.x25519_agree_into(secret, public, mut shared)? ←
awslc.mlkem1024_decapsulate_into(secret, wire, mut shared)? ←
if !awslc.mldsa87_verify(public, signed, sig) { fail .Unsigned } ←
if sig.len() != awslc.ED25519_SIG_BYTES { fail .Short }
let digest = awslc.sha256(bytes)
if !awslc.hmac_sha256_verify(key, payload, tag) { fail .Unsigned }
pq_suite.hsig.verify(DOMAIN, payload, signature, key)
// awslc.ed25519_sign(secret, bytes) is what this replaced`,
    "app/src/main/kotlin/Seal.kt": `
import org.bouncycastle.crypto.agreement.X25519Agreement ←
val gen = MLKEMGenerator(random) ←
val seed = ByteArray(Hkem.MLKEM_SEED_BYTES)
val g = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, ANDROID_KEYSTORE) ←
val s = Signature.getInstance("SHA256withECDSA") ←
val rsa = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding") ←
val aes = Cipher.getInstance("AES/GCM/NoPadding")
val digest = MessageDigest.getInstance("SHA-256")`,
};

for (const [path, sample] of Object.entries(SAMPLES)) {
    test(`${path}: a classical or one-sided public-key use is found, and nothing else is`, () => {
        const marked = sample.trim().split(`\n`);
        const text = marked.map((line) => line.replace(MARK, ``)).join(`\n`);
        assert.deepEqual(
            findSites(rule, path, text).sites.map(({ line }) => marked[line - 1]),
            marked.filter((line) => MARK.test(line)),
        );
    });
}

test("the suites' homes, tests and the golden writer are not read; everything else in the four languages is", () => {
    for (const [path, read] of [
        [`_shared/sandbox-contract/src/protocol/crypto/hkem.ts`, false],
        [`_shared/pq-suite/src/hsig_root.rs`, false],
        [`_shared/awslc/src/awslc.blood`, false],
        [`_devices/android/device/src/main/kotlin/dev/intentic/device/passwords/Hkem.kt`, false],
        [`_shared/sandbox-contract/scripts/write-crypto-golden.mjs`, false],
        [`_devices/keyring/src/service/hello-verify.test.ts`, false],
        [`_platform/api/src/testing.ts`, false],
        [`_platform/ingress/src/rules/grant_tests.blood`, false],
        [`_editor/mobile-core/src/conversation/tests.rs`, false],
        [`_devices/android/device/src/test/kotlin/dev/intentic/device/passwords/SealGoldenTest.kt`, false],
        [`docs/guide/security.md`, false],
        [`_shared/sandbox-contract/src/protocol/s2s/kem.ts`, true],
        [`_devices/android/device/src/main/kotlin/dev/intentic/device/passwords/Seal.kt`, true],
        [`_platform/ingress/src/rules/grant.blood`, true],
        [`_editor/web/src/features/Thing.vue`, true],
    ]) {
        assert.equal(rule.subjects(path), read, path);
    }
});
