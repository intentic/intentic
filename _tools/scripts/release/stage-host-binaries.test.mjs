import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

const HERE = import.meta.dirname;
const PLATFORMS = ["linux-amd64", "linux-arm64", "darwin-amd64", "darwin-arm64", "windows-amd64.exe"];
const AGENTS = ["machine", "keyring"].flatMap((agent) => PLATFORMS.map((platform) => `intentic-${agent}-${platform}`));

const staged = (t, without = "") => {
    const root = mkdtempSync(join(tmpdir(), "stage-host-binaries-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const put = (path, text = "x") => {
        if (!path.endsWith(`/${without}`)) {
            mkdirSync(dirname(join(root, path)), { recursive: true });
            writeFileSync(join(root, path), text);
        }
    };
    put("pnpm-workspace.yaml");
    for (const script of ["release/stage-host-binaries.sh", "lib/repo-root.sh"]) {
        put(`_tools/scripts/${script}`, readFileSync(join(HERE, "..", script), "utf8"));
    }
    put("_tools/scripts/build/sign-windows.sh", `echo "$1" >> signed\n`);
    put("_hosts/ic/engine/daemon/build.sh", `[ "$1" = name ] && echo engined-9\n`);
    for (const name of ["engined-9", ...PLATFORMS.map((platform) => `ic-${platform}`)]) {
        put(`_hosts/ic/dist-bin/${name}`);
    }
    for (const name of AGENTS) {
        put(`agent-binaries/${name}`);
    }
    const run = spawnSync("bash", ["_tools/scripts/release/stage-host-binaries.sh", "agent-binaries"], { cwd: root, encoding: "utf8" });
    return { root, status: run.status, said: `${run.stdout}${run.stderr}` };
};

test("each agent lands in its own package's dist-bin, executable, and the two Windows ones are signed there", (t) => {
    const { root, status, said } = staged(t);
    assert.equal(status, 0, said);
    for (const agent of ["machine", "keyring"]) {
        const out = join(root, `_devices/${agent}/dist-bin`);
        assert.deepEqual(readdirSync(out).toSorted(), PLATFORMS.map((platform) => `intentic-${agent}-${platform}`).toSorted());
        assert.notEqual(statSync(join(out, `intentic-${agent}-linux-amd64`)).mode & 0o111, 0);
    }
    assert.deepEqual(readFileSync(join(root, "signed"), "utf8").trim().split("\n"), [
        "_devices/machine/dist-bin/intentic-machine-windows-amd64.exe",
        "_devices/keyring/dist-bin/intentic-keyring-windows-amd64.exe",
    ]);
});

for (const name of ["intentic-keyring-darwin-arm64", "ic-linux-arm64", "engined-9"]) {
    test(`a release without ${name} stops, naming it, before anything is signed`, (t) => {
        const { root, status, said } = staged(t, name);
        assert.equal(status, 1);
        assert.match(said, new RegExp(`::error::\\S*/${name} is missing`, "u"));
        assert.equal(readdirSync(root).includes("signed"), false);
    });
}
