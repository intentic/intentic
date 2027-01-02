import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { grantWith } from "./device-testing.js";
import { fenceOf } from "./policy.js";

test("resolving protected places memoizes shared parent directories and skips absent platform subtrees", async () => {
    const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "machine-policy-places-")));
    const home = join(base, "home");
    const externalKeys = join(base, "vault-ssh");
    const oldHome = process.env["HOME"];
    const oldUserProfile = process.env["USERPROFILE"];
    const oldXdg = process.env["XDG_CONFIG_HOME"];
    const oldAppData = process.env["APPDATA"];
    const oldLocalAppData = process.env["LOCALAPPDATA"];

    fs.mkdirSync(join(home, ".config", "gcloud"), { recursive: true });
    fs.mkdirSync(join(home, ".intentic", "machine"), { recursive: true });
    fs.mkdirSync(join(home, "projects", "app"), { recursive: true });
    fs.mkdirSync(externalKeys, { recursive: true });
    fs.symlinkSync(externalKeys, join(home, ".ssh"));

    process.env["HOME"] = home;
    process.env["USERPROFILE"] = home;
    delete process.env["XDG_CONFIG_HOME"];
    delete process.env["APPDATA"];
    delete process.env["LOCALAPPDATA"];

    const realpathSpy = jest.spyOn(fsp, "realpath");
    try {
        // Allow `base` (holding both `home` and `externalKeys`) without naming `externalKeys` itself, so the symlinked
        // target of ~/.ssh stays protected inside the allowed tree.
        const fence = await fenceOf(grantWith([], { roots: base }));
        const calls = realpathSpy.mock.calls.length;

        // Protected paths, their symlinked targets, and ordinary paths must all be judged identically.
        const allowedApp = fence.allows(join(home, "projects", "app", "index.ts"));
        const blockedSsh = fence.allows(join(home, ".ssh", "id_ed25519"));
        const blockedLinkedSsh = fence.allows(join(externalKeys, "id_ed25519"));
        const blockedGcloud = fence.allows(join(home, ".config", "gcloud", "credentials.db"));
        const blockedIntentic = fence.allows(join(home, ".intentic", "machine", "device.json"));
        const blockedOutside = fence.allows("/etc/passwd");

        expect(allowedApp).toBe(true);
        expect(blockedSsh).toBe(false);
        expect(blockedLinkedSsh).toBe(false);
        expect(blockedGcloud).toBe(false);
        expect(blockedIntentic).toBe(false);
        expect(blockedOutside).toBe(false);

        const result = `${allowedApp},${blockedSsh},${blockedLinkedSsh},${blockedGcloud},${blockedIntentic},${blockedOutside}`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF machine-policy-places ${calls} ${result}\n`);
        } else {
            expect(calls).toBeLessThanOrEqual(33);
        }
    } finally {
        realpathSpy.mockRestore();
        if (oldHome === undefined) {
            delete process.env["HOME"];
        } else {
            process.env["HOME"] = oldHome;
        }
        if (oldUserProfile === undefined) {
            delete process.env["USERPROFILE"];
        } else {
            process.env["USERPROFILE"] = oldUserProfile;
        }
        if (oldXdg === undefined) {
            delete process.env["XDG_CONFIG_HOME"];
        } else {
            process.env["XDG_CONFIG_HOME"] = oldXdg;
        }
        if (oldAppData === undefined) {
            delete process.env["APPDATA"];
        } else {
            process.env["APPDATA"] = oldAppData;
        }
        if (oldLocalAppData === undefined) {
            delete process.env["LOCALAPPDATA"];
        } else {
            process.env["LOCALAPPDATA"] = oldLocalAppData;
        }
        fs.rmSync(base, { force: true, recursive: true });
    }
});
