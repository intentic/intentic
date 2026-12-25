import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { makeOwnedDir, makeRunTmp, removeRunTmp } from "./run-tmp.js";

let parent: string;
beforeEach(() => {
    parent = mkdtempSync(join(tmpdir(), "run-tmp-"));
});
afterEach(() => rmSync(parent, { recursive: true, force: true }));

// A pid that was a process a moment ago and is none now.
const gonePid = (): number => spawnSync(process.execPath, ["--version"]).pid;

// A run's directory as its owner left it, last touched `hoursAgo`; with no pid, one of that name no run made.
const leftBy = (pid: number | undefined, hoursAgo: number, prefix: string): string => {
    const dir = mkdtempSync(join(parent, prefix));
    mkdirSync(join(dir, "nested"));
    writeFileSync(join(dir, "nested", "fixture"), "x");
    if (pid !== undefined) {
        writeFileSync(join(dir, ".suites-pid"), String(pid));
    }
    const at = Date.now() / 1000 - hoursAgo * 3600;
    utimesSync(dir, at, at);
    return dir;
};

test("a run's temp directory names its process, and goes with everything in it", () => {
    const dir = makeRunTmp(parent);
    // No longer than this: what the tests show and bind under it is cut or refused past a length.
    expect(basename(dir)).toMatch(/^st\w{6}$/u);
    expect(readFileSync(join(dir, ".suites-pid"), "utf8")).toBe(String(process.pid));
    writeFileSync(join(dir, "left-by-a-test"), "x");

    expect(removeRunTmp(dir)).toBe(true);

    expect(readdirSync(parent)).toEqual([]);
});

// 2026-12-22: 14 directories stood on a sandbox's history volume, up to two months old, from tests stopped half-way.
test.each([
    ["run's", "st", "sta-longer-", () => makeRunTmp(parent)],
    ["test's own", ".turn-sandbox-", ".turn-sandbox-kept-", () => makeOwnedDir(parent, ".turn-sandbox-")],
] as const)("a %s directory left by a killed process is swept by the next of its kind, and nothing else is", (_whose, prefix, longer, make) => {
    const orphan = leftBy(gonePid(), 2, prefix);
    const kept = [
        leftBy(gonePid(), 0, prefix),
        leftBy(process.pid, 2, prefix),
        // Made by something that names no process: nothing says whose it is.
        leftBy(undefined, 2_000, prefix),
        leftBy(gonePid(), 2, longer),
        make(),
    ];
    expect(existsSync(orphan)).toBe(false);
    expect(kept.filter((dir) => !existsSync(dir))).toEqual([]);
});

test("a directory something is still mounted under is left standing, since removing it would empty the mount's source", () => {
    const dir = makeRunTmp(parent);
    const table = join(parent, "mountinfo");
    writeFileSync(table, `36 35 98:0 /work ${dir}/view rw,noatime master:1 - ext4 /dev/root rw\n`);

    expect(removeRunTmp(dir, table)).toBe(false);
    expect(existsSync(dir)).toBe(true);

    // A mount elsewhere whose path only starts the same way is not one of its own.
    writeFileSync(table, `36 35 98:0 /work ${dir}-other/view rw,noatime master:1 - ext4 /dev/root rw\n`);
    expect(removeRunTmp(dir, table)).toBe(true);
});
