import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { ENTRY_MAX_BYTES } from "../../boot/restarts/carried-scratch.js";
import { heldScratch, IDLE_SCRATCH_MS, idleScratchRelief, PRESSED_IDLE_MS, sweepIdleScratch } from "./idle-scratch.js";

// Files are planted now and the clock moved on, since nothing can set a change time back.
const logger = { info: () => {}, warn: () => {} };
const never = async (): Promise<boolean> => false;
const remove = async (path: string): Promise<void> => rmSync(path, { recursive: true });

let root: string;

const plant = (rel: string, bytes = ENTRY_MAX_BYTES + 1): string => {
    const path = join(root, rel);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, Buffer.alloc(bytes, 1));
    return path;
};

const sweep = async (idleMs: number, aheadMs: number, over: { held?: readonly string[]; enough?: () => Promise<boolean> } = {}): Promise<string[]> => {
    const deps = { root, remove, logger, now: () => Date.now() + aheadMs, held: async () => new Set(over.held ?? []) };
    return (await sweepIdleScratch(deps, idleMs, over.enough ?? never)).map(({ path }) => basename(path));
};

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "idle-scratch-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("big scratch left alone long enough goes, biggest first; what is small, held, or the daemon's and a runtime's own stays", async () => {
    plant("glove/cache/unit.o");
    plant("frames.raw", 2 * ENTRY_MAX_BYTES);
    plant("notes/plan.md", 1000);
    plant("server/data.db");
    plant("claude-0/tasks/1.output");
    plant("intentic-run-1/pane.log");
    plant(".X11-unix/lock");
    const aged = IDLE_SCRATCH_MS + 60_000;
    expect(await sweep(IDLE_SCRATCH_MS, aged, { held: ["server"] })).toEqual(["frames.raw", "glove"]);
    for (const kept of ["notes/plan.md", "server/data.db", "claude-0/tasks/1.output", "intentic-run-1/pane.log", ".X11-unix/lock"]) {
        expect(existsSync(join(root, kept))).toBe(true);
    }
});

test("one file written lately anywhere in it keeps the whole entry", async () => {
    plant("tree/target/lib.rlib");
    expect(await sweep(PRESSED_IDLE_MS, PRESSED_IDLE_MS - 60_000)).toEqual([]);
    expect(await sweep(PRESSED_IDLE_MS, PRESSED_IDLE_MS + 60_000)).toEqual(["tree"]);
});

test("a short disk stops giving scratch up once it has room", async () => {
    plant("a.bin", 3 * ENTRY_MAX_BYTES);
    plant("b.bin", 2 * ENTRY_MAX_BYTES);
    let asked = 0;
    expect(await sweep(PRESSED_IDLE_MS, PRESSED_IDLE_MS + 60_000, { enough: async () => (asked += 1) > 1 })).toEqual(["a.bin"]);
});

test("the relief takes nothing where /tmp is on another disk than the history volume", async () => {
    plant("a.bin");
    const deps = { root, remove, logger, now: () => Date.now() + 2 * PRESSED_IDLE_MS, held: async () => new Set<string>() };
    expect(await idleScratchRelief({ ...deps, historyRoot: "/proc" }).free(never)).toBe(0);
    expect(await idleScratchRelief({ ...deps, historyRoot: root }).free(never)).toBe(1);
});

test("a process holds what it stands in, has open or names in its environment", async () => {
    for (const name of ["stands", "open", "named", "free"]) {
        mkdirSync(join(root, name));
    }
    plant("open/log", 1);
    const child = spawn("bash", ["-c", `exec 7<"$1/open/log"; echo ready; read -r _`, "bash", root], {
        cwd: join(root, "stands"),
        env: { ...process.env, CARGO_TARGET_DIR: join(root, "named") },
        stdio: ["pipe", "pipe", "ignore"],
    });
    try {
        await new Promise((resolve) => child.stdout.once("data", resolve));
        expect([...(await heldScratch(root, ["stands", "open", "named", "free"]))].toSorted()).toEqual(["named", "open", "stands"]);
    } finally {
        child.kill();
    }
});
