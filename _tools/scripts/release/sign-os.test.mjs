// Pins how _hosts/os/image/sign.sh is called by the release's own job (.github/workflows/os-release.yml): from the
// repository's root, with the image's folder and the certificate named from there. The tests of the OS name both in full, so
// the first release that got as far as signing stopped there (run 52934645051). OpenSSL is the real one; the programs
// that need a real kernel and a real disk are stood in for, the disk by a folder.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../../_hosts/os/image/sign.sh", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "sign-os-"));
after(() => rmSync(root, { recursive: true, force: true }));

// `::/a/b` is the file `a_b` of the folder that stands for the disk.
const MCOPY = `#!/usr/bin/env bash
at() { case $1 in ::/*) p=\${1#::/}; echo "$DISK/\${p//\\//_}" ;; *) echo "$1" ;; esac; }
cp "$(at "\${*: -2:1}")" "$(at "\${*: -1}")"
`;
const SBVERIFY = `#!/usr/bin/env bash
grep -q "BEGIN CERTIFICATE" "$2" && grep -q "^signed" "$3"
`;
const SBSIGN = `#!/usr/bin/env bash
grep -q "PRIVATE KEY" "$2" && { printf 'signed '; cat "$7"; } > "$6"
`;

const certificate = (at, name) => {
    const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${name}`, "-keyout", join(at, `${name}.key`), "-outform", "DER", "-out", join(at, `${name}.bin`)], { encoding: "utf8" });
    assert.equal(made.status, 0, made.stderr);
};

const place = (name, arch = "amd64") => {
    const at = join(root, name);
    for (const folder of ["bin", "disk", "keys", "os-image"]) {
        mkdirSync(join(at, folder), { recursive: true });
    }
    for (const [program, text] of Object.entries({ mcopy: MCOPY, sbverify: SBVERIFY, sbsign: SBSIGN })) {
        writeFileSync(join(at, "bin", program), text);
        chmodSync(join(at, "bin", program), 0o755);
    }
    certificate(join(at, "keys"), "ours");
    writeFileSync(join(at, "disk", "intentic-key.cer"), readFileSync(join(at, "keys", "ours.bin")));
    writeFileSync(join(at, "os-image", "kernel.efi"), "kernel");
    writeFileSync(join(at, "os-image", "stick.efi"), "stick");
    writeFileSync(join(at, "os-image", "release.json"), JSON.stringify({ release: { name: "Intentic OS", arch }, kernelSha256: "0".repeat(64) }));
    const sign = (...args) => {
        const env = { ...process.env, PATH: `${join(at, "bin")}:${process.env["PATH"]}`, DISK: join(at, "disk") };
        const ran = spawnSync("bash", [script, ...args], { encoding: "utf8", cwd: at, env });
        return { code: ran.status, said: `${ran.stdout}${ran.stderr}` };
    };
    return { at, sign, read: (...path) => readFileSync(join(at, ...path), "utf8") };
};

test("signs with a key and a certificate named from where the caller stands", () => {
    const { sign, read } = place("relative");
    const ran = sign("os-image", "keys/ours.key", "keys/ours.bin");
    assert.equal(ran.code, 0, ran.said);
    assert.equal(read("os-image", "kernel.efi"), "signed kernel");
    assert.equal(read("disk", "EFI_intentic_disk.efi"), "signed kernel");
    assert.equal(read("disk", "EFI_BOOT_grubx64.efi"), "signed stick");
    assert.equal(JSON.parse(read("os-image", "release.json")).kernelSha256, createHash("sha256").update("signed kernel").digest("hex"));
});

test("signs with both named in full, and a second time changes nothing", () => {
    const { at, sign, read } = place("full");
    for (let round = 0; round < 2; round++) {
        const ran = sign("os-image", join(at, "keys", "ours.key"), join(at, "keys", "ours.bin"));
        assert.equal(ran.code, 0, ran.said);
    }
    assert.equal(read("os-image", "kernel.efi"), "signed kernel");
});

test("signs nothing for an image that carries another certificate", () => {
    const { at, sign, read } = place("other");
    certificate(join(at, "keys"), "theirs");
    const ran = sign("os-image", "keys/theirs.key", "keys/theirs.bin");
    assert.equal(ran.code, 1, ran.said);
    assert.match(ran.said, /made for another certificate/u);
    assert.equal(read("os-image", "kernel.efi"), "kernel");
});

test("puts an arm64 image's menu where that processor's firmware looks, and signs for no processor it does not know", () => {
    const arm = place("arm", "arm64");
    const ran = arm.sign("os-image", "keys/ours.key", "keys/ours.bin");
    assert.equal(ran.code, 0, ran.said);
    assert.equal(arm.read("disk", "EFI_BOOT_grubaa64.efi"), "signed stick");
    const unknown = place("unknown", "riscv64").sign("os-image", "keys/ours.key", "keys/ours.bin");
    assert.equal(unknown.code, 1, unknown.said);
    assert.match(unknown.said, /unknown image processor/u);
});
