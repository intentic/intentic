#!/usr/bin/env bun
// OS_RELEASE_SIGNING_KEY=… OS_RELEASE_PQ_SIGNING_SEED=… \
//   pnpm exec bun --conditions=@intentic/src _tools/scripts/release/release-os-sign.mjs <image folder>
//
// SIGNS A RELEASE OF INTENTIC OS, twice, over its release.json byte for byte: release.sig with the RSA key, which the
// kernel checks (PKCS #1, SHA-256), and release.slh.sig with the post-quantum one, `hsig-root/1`. A machine takes a release
// only with both (_hosts/os/base/install.blood), against the public halves its image was built with, _hosts/os/keys.
// release.json holds the hash of the kernel and the kernel holds the root's, so nothing else has to be signed. The kernel has a
// signature of its own by then, which is for a PC's firmware and not for a machine that updates (_hosts/os/image/sign.sh).
//
// Refuses keys that are not those in _hosts/os/keys, since no machine would take what they sign, and a folder whose files
// are not the ones release.json names. Bun, for release-pq-sign.mjs's reason.
import { createHash, createPrivateKey, createPublicKey, sign, verify, X509Certificate } from "node:crypto";
import { createReadStream, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { repoRoot } from "../../constants/src/node.mjs";
import { parseSeed } from "./release-pq-sign.mjs";

export const RSA_ENV = "OS_RELEASE_SIGNING_KEY";
export const SEED_ENV = "OS_RELEASE_PQ_SIGNING_SEED";
const SUITE = "hsig-root/1";
const DOMAIN = "intentic-os-release";
const KEYS = "_hosts/os/keys";
const CRYPTO = "_shared/sandbox-contract/src/protocol/crypto/index.ts";

const sha256Of = async (path) => {
    const hash = createHash("sha256");
    for await (const part of createReadStream(path)) {
        hash.update(part);
    }
    return hash.digest("hex");
};

/** What release.json says, once it is known to be about the files beside it. */
export const checkedNote = async (folder) => {
    const bytes = readFileSync(join(folder, "release.json"));
    const note = JSON.parse(bytes.toString("utf8"));
    const kernel = await sha256Of(join(folder, "kernel.efi"));
    if (note.kernelSha256 !== kernel) {
        throw new Error(`release.json is about another kernel: it says ${note.kernelSha256}, and kernel.efi is ${kernel}`);
    }
    const size = statSync(join(folder, "root.img")).size;
    if (note.rootBytes !== size) {
        throw new Error(`release.json is about another root: it says ${note.rootBytes} bytes, and root.img is ${size}`);
    }
    return { bytes, release: note.release };
};

/** The RSA signature, by the key the certificate is of. */
export const rsaSignature = (bytes, pem, certificate) => {
    const key = createPrivateKey(pem);
    const theirs = new X509Certificate(certificate).publicKey;
    if (!createPublicKey(key).equals(theirs)) {
        throw new Error(`${RSA_ENV} is not the key of ${KEYS}/release.x509.bin: no machine would take what it signs`);
    }
    // allow(crypto-primitives): the kernel checks a release itself, and RSA is what its keyring takes; hsig-root/1 signs the same bytes beside it
    const signature = sign("sha256", bytes, key);
    // allow(crypto-primitives): the same signature, checked as the kernel will
    if (!verify("sha256", bytes, theirs, signature)) {
        throw new Error("the RSA signature just made does not verify");
    }
    return signature;
};

/** The post-quantum signature, Ed25519's half first, by the key whose public half is `published`. */
export const pqSignature = (crypto, bytes, seed, published) => {
    const keys = crypto.hsigKeyPairFromSeed(SUITE, seed);
    if (!Buffer.from(crypto.hsigPublicToBytes(keys.public)).equals(published)) {
        throw new Error(`${SEED_ENV} is not the seed of ${KEYS}/release.slh.pub.bin: no machine would take what it signs`);
    }
    const made = crypto.hsigSign(DOMAIN, bytes, keys);
    if (!crypto.hsigVerify(SUITE, DOMAIN, bytes, made, crypto.hsigPublicFromBytes(SUITE, published))) {
        throw new Error("the post-quantum signature just made does not verify");
    }
    return Buffer.from(crypto.hsigSigToBytes(made));
};

const secret = (name) => {
    const value = process.env[name] ?? "";
    if (value.trim() === "") {
        throw new Error(`${name} is not set: a release has two signatures or none`);
    }
    return value;
};

const main = async () => {
    const [folder] = process.argv.slice(2);
    if (!folder) {
        console.error("usage: release-os-sign.mjs <image folder>");
        process.exit(2);
    }
    const root = repoRoot(import.meta.url);
    const { bytes, release } = await checkedNote(folder);
    const crypto = await import(pathToFileURL(join(root, CRYPTO)).href);
    const made = {
        "release.sig": rsaSignature(bytes, secret(RSA_ENV), readFileSync(join(root, KEYS, "release.x509.bin"))),
        "release.slh.sig": pqSignature(crypto, bytes, parseSeed(secret(SEED_ENV), SEED_ENV), readFileSync(join(root, KEYS, "release.slh.pub.bin"))),
    };
    for (const [name, signature] of Object.entries(made)) {
        writeFileSync(join(folder, `${name}.tmp`), signature);
        renameSync(join(folder, `${name}.tmp`), join(folder, name));
    }
    console.log(`==> Intentic OS ${release.version} (${release.edition}, ${release.channel}): signed twice, and both signatures verified`);
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    await main();
}
