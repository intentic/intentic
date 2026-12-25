import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCsr } from "./csr.js";

// Hand-rolled ASN.1 fails silently by one byte; openssl is the independent oracle here (parses the DER, checks the
// self-signature, reads the SAN) since a real CA isn't available in tests.

const dir = mkdtempSync(join(tmpdir(), "csr-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const key = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;

// Dumps a CSR via openssl; `-verify` checks the signature over the request info, the part a length/tag mistake would
// break. Captures both streams: verify result on stderr, structure on stdout.
const openssl = (csr: Uint8Array, name: string): string => {
    const path = join(dir, `${name}.der`);
    writeFileSync(path, csr);
    const result = spawnSync("openssl", ["req", "-inform", "DER", "-in", path, "-noout", "-text", "-verify"], { encoding: "utf8" });
    // Non-zero exit means openssl refused the DER outright; surfaced here instead of failing on empty output.
    expect(result.status, `openssl rejected the request:\n${result.stderr}`).toBe(0);
    return `${result.stdout}\n${result.stderr}`;
};

it("produces a request openssl parses and verifies, naming every host in order", () => {
    const dump = openssl(buildCsr(key, ["a.intentic.dev", "b.intentic.dev"]), "two");
    expect(dump).toMatch(/verify OK/);
    expect(dump).toContain("DNS:a.intentic.dev, DNS:b.intentic.dev");
});

it("keeps the long-form length encoding honest past the 127-byte boundary", () => {
    // Pushes the SAN and its enclosing SEQUENCEs past 0x7f, where short-form length would truncate silently.
    const long = `local-${"a".repeat(120)}.intentic.dev`;
    expect(openssl(buildCsr(key, [long]), "long")).toContain(`DNS:${long}`);
});
