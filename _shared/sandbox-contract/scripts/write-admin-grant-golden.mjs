#!/usr/bin/env bun
// Writes golden/admin-grant.json: an administrator grant (policy/admin/admin-grant.ts) signed both ways by a fixed
// signing pair, so intentic-remoted's service (_devices/remoted/src/service/admin.blood) is tested against the bytes this
// signer makes, its hsig/1 `sigPq` included. The post-quantum half is signed deterministically, which only a fixed vector
// wants; every input is fixed or derived from a label, so a run writes the same file again.
// `src/policy/tests/admin-grant.test.ts` checks the TypeScript side still reproduces it.
//
//   bun --conditions=@intentic/src _shared/sandbox-contract/scripts/write-admin-grant-golden.mjs
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { ADMIN_GRANT_PQ_DOMAIN, signAdminGrant } from "../src/policy/admin/admin-grant.ts";
import { signPqPublicKey } from "../src/policy/keyring-seal.ts";
import { hsigKeyPairFromSeed, hsigSign, hsigSigToBytes } from "../src/protocol/crypto/hsig.ts";

// The classical vector the service's tests always had (the same key and command), its pair completed with an hsig/1 seed:
// Ed25519's seed, the pair's own private key, then ML-DSA-87's, derived from a label.
const privateKey = "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc";
const pair = {
    publicKey: "6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0iw",
    privateKey,
    pq: Buffer.concat([Buffer.from(privateKey, "base64url"), Buffer.from(sha256(utf8ToBytes("admin-grant hybrid ml-dsa seed")))]).toString("base64url"),
};
const command = "Get-Service Spooler | Format-List *";
const nonce = "AAECAwQFBgcICQoLDA0ODw";
const issuedAt = 1_795_400_000_000;

const hedged = signAdminGrant(pair, command, nonce, issuedAt);
const payload = Buffer.from(hedged.payload, "base64url");
const sigPq = Buffer.from(hsigSigToBytes(hsigSign(ADMIN_GRANT_PQ_DOMAIN, payload, hsigKeyPairFromSeed("hsig/1", Buffer.from(pair.pq, "base64url")), true))).toString("base64url");

const golden = {
    about: "An administrator grant signed by a fixed pair: `sig` is Ed25519 over \"intentic-admin-run/grant/v1\\0\" ‖ payload, `sigPq` hsig/1 (Ed25519 and ML-DSA-87, signed deterministically) over \"intentic-sig/1 admin-run-grant\\n\" ‖ payload. `pq` is the pair's whole hsig/1 seed, its first 32 bytes the pair's own `privateKey`; `publicKeyPq` is what GET /keyring/keys publishes as `signPq`. Written by scripts/write-admin-grant-golden.mjs.",
    ...pair,
    publicKeyPq: signPqPublicKey(pair),
    command,
    nonce,
    issuedAt,
    signed: { payload: hedged.payload, sig: hedged.sig, sigPq },
};

writeFileSync(join(import.meta.dirname, "..", "golden", "admin-grant.json"), `${JSON.stringify(golden, null, 2)}\n`);
