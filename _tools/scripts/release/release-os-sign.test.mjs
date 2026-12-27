// Pins what release-os-sign.mjs refuses before and while it signs. Its post-quantum half needs the crypto suites, which
// this job (node --test, no node_modules) does not have, so it is given a stand-in here; the script itself checks every
// signature it makes, and _hosts/os/test/system.py that a machine takes them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, verify, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { checkedNote, pqSignature, RSA_ENV, rsaSignature, SEED_ENV } from "./release-os-sign.mjs";

const folder = mkdtempSync(join(tmpdir(), "os-sign-"));
after(() => rmSync(folder, { recursive: true, force: true }));

const keyPair = (name) => {
    const [key, cert] = [join(folder, `${name}.pem`), join(folder, `${name}.der`)];
    const words = ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-sha256", "-days", "2", "-subj", `/CN=${name}`];
    execFileSync("openssl", [...words, "-keyout", key, "-outform", "DER", "-out", cert], { stdio: "ignore" });
    return { pem: readFileSync(key, "utf8"), cert: readFileSync(cert) };
};

test("signs only a release.json that is about the files beside it", async () => {
    const kernel = Buffer.from("a kernel");
    const note = { release: { version: "2026.12.27.130" }, rootBytes: 6, kernelSha256: createHash("sha256").update(kernel).digest("hex") };
    writeFileSync(join(folder, "kernel.efi"), kernel);
    writeFileSync(join(folder, "root.img"), "a root");
    writeFileSync(join(folder, "release.json"), JSON.stringify(note));
    assert.equal((await checkedNote(folder)).release.version, "2026.12.27.130");
    writeFileSync(join(folder, "root.img"), "another root");
    await assert.rejects(checkedNote(folder), /release\.json is about another root: it says 6 bytes, and root\.img is 12/u);
    writeFileSync(join(folder, "kernel.efi"), "another kernel");
    await assert.rejects(checkedNote(folder), /release\.json is about another kernel/u);
});

test("makes the RSA signature the kernel checks, and none with a key machines do not know", () => {
    const [ours, other] = [keyPair("ours"), keyPair("other")];
    const bytes = Buffer.from("{}\n");
    assert.equal(verify("sha256", bytes, new X509Certificate(ours.cert).publicKey, rsaSignature(bytes, ours.pem, ours.cert)), true);
    assert.throws(() => rsaSignature(bytes, other.pem, ours.cert), new RegExp(`${RSA_ENV} is not the key of`, "u"));
});

test("makes no post-quantum signature with a seed machines do not know, nor one that does not verify", () => {
    const suites = (holds) => ({
        hsigKeyPairFromSeed: (_suite, seed) => ({ public: seed }),
        hsigPublicToBytes: (key) => key,
        hsigPublicFromBytes: (_suite, bytes) => bytes,
        hsigSign: () => ({}),
        hsigVerify: () => holds,
        hsigSigToBytes: () => new Uint8Array([1, 2]),
    });
    const [seed, bytes] = [Buffer.from("seed"), Buffer.from("{}\n")];
    assert.deepEqual(pqSignature(suites(true), bytes, seed, Buffer.from("seed")), Buffer.from([1, 2]));
    assert.throws(() => pqSignature(suites(true), bytes, seed, Buffer.from("else")), new RegExp(`${SEED_ENV} is not the seed of`, "u"));
    assert.throws(() => pqSignature(suites(false), bytes, seed, Buffer.from("seed")), /does not verify/u);
});
