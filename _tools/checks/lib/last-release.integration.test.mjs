// Pins how lastRelease finds the release in a shallow clone with no tags, CI's checkout: it fetches the newest one origin
// lists, and when another check's fetch holds the clone's shallow.lock (contract-shrink, stored-history and
// ingress-shrink ask at once) it waits that fetch out rather than reading the release as missing.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { lastRelease, RELEASE_REF_ENV } from "./last-release.mjs";

const dir = mkdtempSync(join(tmpdir(), "last-release-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.email=checks@example.invalid", "-c", "user.name=checks", ...args], { cwd, encoding: "utf8" });

const origin = join(dir, "origin");
git(dir, "init", "-q", origin);
writeFileSync(join(origin, "a.txt"), "one\n");
git(origin, "add", "a.txt");
git(origin, "commit", "-qm", "one");
git(origin, "tag", "v1.2.0");
writeFileSync(join(origin, "a.txt"), "two\n");
git(origin, "commit", "-qam", "two");
const clone = join(dir, "clone");
git(dir, "clone", "-q", "--depth=1", `file://${origin}`, clone);

test("a shallow clone with no tags fetches the newest release origin lists, waiting out another fetch's lock", async () => {
    const named = process.env[RELEASE_REF_ENV];
    delete process.env[RELEASE_REF_ENV];
    const lock = join(clone, ".git", "shallow.lock");
    writeFileSync(lock, "");
    // Another process lets go of the lock a second on, as a concurrent check's fetch would on finishing.
    const holder = spawn(process.execPath, ["-e", `setTimeout(() => require("node:fs").rmSync(${JSON.stringify(lock)}, { force: true }), 1000)`]);
    const released = new Promise((resolve) => holder.on("exit", resolve));
    try {
        assert.equal(git(clone, "tag", "--list"), "");
        assert.equal(lastRelease(clone), "v1.2.0");
        assert.equal(git(clone, "tag", "--list").trim(), "v1.2.0");
    } finally {
        await released;
        if (named !== undefined) {
            process.env[RELEASE_REF_ENV] = named;
        }
    }
});
