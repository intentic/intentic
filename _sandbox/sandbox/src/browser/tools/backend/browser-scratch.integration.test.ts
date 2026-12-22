import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { sweepBrowserScratch, sweepLeftovers } from "./browser-scratch.js";

// What browsers leave under /tmp, in a /tmp of the test's own.

const HOUR_MS = 3_600_000;

let tmp = "";
beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "browser-scratch-test-"));
});
afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
});

const configsOf = (suffix: string, ageMs: number): string => {
    const dir = join(tmp, `intentic-browser-mcp-${suffix}`);
    mkdirSync(dir);
    const file = join(dir, "web-1.json");
    writeFileSync(file, "{}");
    const at = new Date(Date.now() - ageMs);
    utimesSync(file, at, at);
    utimesSync(dir, at, at);
    return dir;
};

// A profile as Chromium keeps one: its lock names the machine and the process that has it.
const profileOf = (suffix: string, lock: string | undefined): string => {
    const dir = join(tmp, `playwright_chromiumdev_profile-${suffix}`);
    mkdirSync(dir);
    if (lock !== undefined) {
        symlinkSync(lock, join(dir, "SingletonLock"));
    }
    return dir;
};

// A process that ran and has been reaped.
const endedPid = (): number => {
    const { pid } = spawnSync(process.execPath, ["--version"]);
    return pid;
};

test("a dead daemon's configs go once nothing in them is fresh, and this daemon's own stay whatever their age", async () => {
    const stale = configsOf("stale", 7 * HOUR_MS);
    const fresh = configsOf("fresh", HOUR_MS);
    const own = configsOf("own", 7 * HOUR_MS);
    await sweepLeftovers(Date.now(), tmp, own);
    expect([stale, fresh, own].map(existsSync)).toEqual([false, true, true]);
});

test("a killed Chromium's profile goes; one still running, on another machine or naming nobody stays", async () => {
    const pid = endedPid();
    const dead = profileOf("dead", `${hostname()}-${pid}`);
    const running = profileOf("running", `${hostname()}-${process.pid}`);
    const elsewhere = profileOf("elsewhere", `another-host-${pid}`);
    const unnamed = profileOf("unnamed", undefined);
    await sweepLeftovers(Date.now(), tmp, undefined);
    expect([dead, running, elsewhere, unnamed].map(existsSync)).toEqual([false, true, true, true]);
});

test("what others left is looked for once an hour, however many turns begin", async () => {
    const swept: number[] = [];
    const leftovers = async (now: number): Promise<void> => {
        swept.push(now);
    };
    const start = Date.now() + 1_000 * HOUR_MS;
    for (const minutes of [0, 1, 30, 59, 60, 61]) {
        await sweepBrowserScratch(start + minutes * 60_000, leftovers);
    }
    expect(swept).toEqual([start, start + HOUR_MS]);
});

test("importing the browser tools leaves nothing in /tmp", async () => {
    const script = `await import(${JSON.stringify(new URL("../browser-tools.js", import.meta.url).href.replace(/\.js$/, ".ts"))});`;
    const ran = spawnSync(process.execPath, ["--conditions=@intentic/src", "-e", script], { env: { ...process.env, TMPDIR: tmp }, encoding: "utf8" });
    expect(ran.status).toBe(0);
    expect(readdirSync(tmp).filter((name) => name.startsWith("intentic-browser-mcp-"))).toEqual([]);
});
