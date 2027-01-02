// Pins what publish-os.sh does with GitHub, against a `gh` that keeps releases in a folder: what goes up and in which
// order, and what it refuses. Signing is left out here (release-os-sign.test.mjs): a `pnpm` that only writes the two files.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("publish-os.sh", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "publish-os-"));
after(() => rmSync(root, { recursive: true, force: true }));

const GH = `#!/usr/bin/env bash
set -euo pipefail
echo "$*" | head -1 >> "$HUB.log"
what=$2 name=$3; shift 3
at=$HUB/$name
case $what in
  view) [ -d "$at" ] || exit 1; case "$*" in *isDraft*) if [ -e "$at.draft" ]; then echo true; else echo false; fi ;; esac ;;
  create)
    [ ! -d "$at" ] || exit 1; mkdir "$at"
    while [ $# -gt 0 ]; do case $1 in --draft) touch "$at.draft" ;; --title | --notes | --target) shift ;; --*) ;; *) cp "$1" "$at/" ;; esac; shift; done ;;
  upload) for f; do [ "$f" = --clobber ] || cp "$f" "$at/"; done ;;
  edit) rm -f "$at.draft" ;;
  delete) rm -r "$at" "$at.draft" ;;
  download) [ -d "$at" ] || exit 1; case "$*" in *--output*) cat "$at/release.json" ;; *) cp "$at"/release.* . ;; esac ;;
esac
`;
// Only the push of the tag, in the same log as what `gh` is asked.
const GIT = `#!/usr/bin/env bash
[ -z "\${NO_TAG:-}" ] || { echo "refused" >&2; exit 1; }
echo "git \${*:3}" >> "$HUB.log"
`;
const PNPM = `#!/usr/bin/env bash
[ -z "\${NO_KEYS:-}" ] || { echo "no keys" >&2; exit 1; }
folder=\${*: -1}
echo rsa > "$folder/release.sig"; echo pq > "$folder/release.slh.sig"
`;

// One that goes by the first word of the file, and reads the certificate as the real one does.
const SBVERIFY = `#!/usr/bin/env bash
grep -q "BEGIN CERTIFICATE" "$2" && grep -q "^signed" "$3"
`;

const place = (name) => {
    const at = join(root, name);
    mkdirSync(join(at, "bin"), { recursive: true });
    mkdirSync(join(at, "hub"));
    for (const [program, text] of Object.entries({ gh: GH, git: GIT, pnpm: PNPM, sbverify: SBVERIFY })) {
        writeFileSync(join(at, "bin", program), text);
        chmodSync(join(at, "bin", program), 0o755);
    }
    const hub = join(at, "hub");
    const image = (version, channel = "beta", edition = "desktop", arch = "amd64") => {
        const folder = join(at, `image-${version}`);
        mkdirSync(folder, { recursive: true });
        const parts = arch === "arm64" ? ["shimaa64.efi"] : ["shimx64.efi", "nvidia-580.img"];
        const files = ["kernel.efi", "stick.efi", ...parts, "root.img", "disk.img", "SOURCES.txt", "linux-7.3.10.tar.xz"];
        for (const file of files) {
            writeFileSync(join(folder, file), `signed ${file} of ${version}`);
        }
        const olderCard = arch === "arm64" ? undefined : { bytes: `signed nvidia-580.img of ${version}`.length };
        writeFileSync(join(folder, "release.json"), JSON.stringify({ release: { version, channel, edition, arch }, olderCard }));
        return folder;
    };
    const publish = (folder, more = {}) => {
        const env = { ...process.env, PATH: `${join(at, "bin")}:${process.env["PATH"]}`, HUB: hub, GITHUB_SHA: "abc", ...more };
        const ran = spawnSync("bash", [script, folder], { encoding: "utf8", env });
        return { code: ran.status, said: `${ran.stdout}${ran.stderr}` };
    };
    return { hub, image, publish, log: () => readFileSync(`${hub}.log`, "utf8").trim().split("\n") };
};
const versionOn = (hub, channel) => JSON.parse(readFileSync(join(hub, `os-${channel}`, "release.json"), "utf8")).release.version;

test("puts a release up whole, and only then on its channel, release.json last", () => {
    const { hub, image, publish, log } = place("first");
    const ran = publish(image("2026.12.27.130"));
    assert.equal(ran.code, 0, ran.said);
    const files = ["Intentic-OS-2026.12.27.130.img", "SHA256SUMS", "SOURCES.txt", "kernel.efi", "linux-7.3.10.tar.xz"];
    assert.deepEqual(
        readdirSync(join(hub, "os-2026.12.27.130")).sort(),
        [...files, "nvidia-580.img", "release.json", "release.sig", "release.slh.sig", "root.img", "shimx64.efi"].sort(),
    );
    assert.equal(existsSync(join(hub, "os-2026.12.27.130.draft")), false);
    assert.equal(versionOn(hub, "beta"), "2026.12.27.130");
    const does = log().filter((line) => /^release (?:edit|upload)/u.test(line));
    assert.deepEqual(does, [
        "release edit os-2026.12.27.130 --draft=false --prerelease --latest=false",
        "release upload os-beta release.sig release.slh.sig --clobber",
        "release upload os-beta release.json --clobber",
    ]);
    assert.ok(
        log()
            .filter((line) => line.startsWith("release create"))
            .every((line) => line.includes("--prerelease --latest=false")),
    );
});

test("pushes the tag with git before the release is made on it, and makes no release without it", () => {
    const { hub, image, publish, log } = place("tagged");
    const folder = image("2026.12.27.130");
    assert.notEqual(publish(folder, { NO_TAG: "1" }).code, 0);
    assert.equal(existsSync(join(hub, "os-2026.12.27.130")), false);
    assert.equal(publish(folder).code, 0);
    const does = log().filter((line) => /^(?:git|release create)/u.test(line));
    assert.equal(does[0], "git push --quiet origin abc:refs/tags/os-2026.12.27.130");
    assert.match(does[1], /^release create os-2026\.12\.27\.130 /u);
    assert.ok(does.every((line) => !line.includes("--target")));
});

test("goes on where an earlier run broke off, and leaves a published release as it is", () => {
    const { hub, image, publish, log } = place("again");
    const folder = image("2026.12.27.130");
    mkdirSync(join(hub, "os-2026.12.27.130"));
    writeFileSync(join(hub, "os-2026.12.27.130.draft"), "");
    assert.equal(publish(folder).code, 0);
    assert.ok(log().includes("release delete os-2026.12.27.130 --yes"));
    rmSync(join(hub, "os-beta"), { recursive: true });
    assert.equal(publish(folder, { NO_KEYS: "1" }).code, 0);
    assert.equal(log().filter((line) => line.startsWith("release delete")).length, 1);
    assert.equal(versionOn(hub, "beta"), "2026.12.27.130");
});

test("puts nothing up unsigned, with a kernel Secure Boot refuses, older than its channel, for tests, with a kernel that can be traced, without an older card's driver, of another edition or on another channel", () => {
    const { hub, image, publish } = place("refused");
    assert.notEqual(publish(image("2026.12.27.130"), { NO_KEYS: "1" }).code, 0);
    assert.match(publish(image("2026.12.27.131", "beta", "server")).said, /this is the server one/u);
    assert.match(publish(image("2026.12.27.132", "nightly")).said, /nightly is no channel/u);
    const forTests = image("2026.12.27.133");
    appendFileSync(join(forTests, "root.img"), "\0on-a-pc.sh\0");
    assert.match(publish(forTests).said, /one for tests/u);
    const traced = image("2026.12.27.134");
    appendFileSync(join(traced, "root.img"), "\0tracing-kernel\0");
    assert.match(publish(traced).said, /a kernel that can be traced/u);
    const without = image("2026.12.27.136");
    writeFileSync(join(without, "nvidia-580.img"), "half of it");
    assert.match(publish(without).said, /nvidia-580\.img is not the one release\.json names/u);
    for (const kernel of ["kernel.efi", "stick.efi"]) {
        const unsigned = image("2026.12.27.135");
        writeFileSync(join(unsigned, kernel), "a kernel");
        assert.match(publish(unsigned).said, new RegExp(`${kernel} is not signed for Secure Boot`, "u"));
    }
    assert.deepEqual(readdirSync(hub), []);
    assert.equal(publish(image("2026.12.27.1000")).code, 0);
    assert.match(publish(image("2026.12.27.959")).said, /beta already has 2026\.12\.27\.1000/u);
    assert.equal(versionOn(hub, "beta"), "2026.12.27.1000");
});

test("an ARM server release shares neither a tag nor a channel with the desktop and carries no older driver", () => {
    const { hub, image, publish } = place("arm");
    assert.equal(publish(image("2027.1.2.3")).code, 0);
    const arm = image("2027.1.1.4", "beta", "server", "arm64");
    const result = publish(arm);
    assert.equal(result.code, 0, result.said);
    assert.equal(versionOn(hub, "beta"), "2027.1.2.3");
    assert.equal(versionOn(hub, "arm64-beta"), "2027.1.1.4");
    const files = readdirSync(join(hub, "os-arm64-2027.1.1.4"));
    assert.ok(files.includes("shimaa64.efi") && !files.includes("nvidia-580.img") && !files.includes("shimx64.efi"));
    assert.notEqual(publish(image("2027.1.2.4", "beta", "desktop", "arm64")).code, 0);
    assert.notEqual(publish(image("2027.1.2.5", "beta", "server", "arm")).code, 0);
    writeFileSync(join(arm, "nvidia-580.img"), "unwanted");
    assert.notEqual(publish(arm).code, 0);
});
