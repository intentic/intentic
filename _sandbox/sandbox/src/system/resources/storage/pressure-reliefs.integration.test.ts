import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { statePath } from "../../../state-paths.js";
import { expireLeftovers, leftoversRelief, LEFTOVERS_KEEP_MS } from "./pressure-reliefs.js";
import { SHELF_BYTES } from "./storage-catalog.js";

let base: string;
let work: string;
let history: string;

const put = (path: string, ageMs = 0): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "x");
    if (ageMs > 0) {
        const then = (Date.now() - ageMs) / 1000;
        utimesSync(path, then, then);
    }
};

beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "pressure-reliefs-"));
    work = join(base, "work");
    history = join(base, "history");
    mkdirSync(history, { recursive: true });
    mkdirSync(work, { recursive: true });
    execFileSync("git", ["-C", work, "init", "-q"]);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("week-old leftovers", () => {
    const artifacts = (): string => statePath(work, ".intentic/records/artifacts/");
    const relief = () =>
        leftoversRelief({ roots: async () => ({ workspace: work, history }), historyRoot: history, programs: async () => [], now: Date.now });

    test("browser captures and artifacts untouched for a week go, oldest first; newer ones and conversations' attachments stay", async () => {
        put(join(artifacts(), "browser/page-old.png"), LEFTOVERS_KEEP_MS + 60_000);
        put(join(artifacts(), "capture-old/side/0001.png"), LEFTOVERS_KEEP_MS + 120_000);
        put(join(artifacts(), "capture-new/side/0001.png"), 60_000);
        put(join(artifacts(), "attachments/49480a06/photo.png"), LEFTOVERS_KEEP_MS * 3);
        expect(await relief().free(async () => false)).toBe(2);
        expect(existsSync(join(artifacts(), "browser/page-old.png"))).toBe(false);
        expect(existsSync(join(artifacts(), "capture-old"))).toBe(false);
        expect(existsSync(join(artifacts(), "capture-new"))).toBe(true);
        expect(existsSync(join(artifacts(), "attachments/49480a06/photo.png"))).toBe(true);
    });

    // A capture run added every day kept 78 GB of older ones on the disk (2026-12-22).
    test("a big folder new runs keep landing in gives up its week-old runs; its new ones, its loose files and a small folder like it stay", async () => {
        const old = LEFTOVERS_KEEP_MS + 60_000;
        put(join(artifacts(), "motion/capture-old/0001.png"), old);
        put(join(artifacts(), "motion/capture-new/0001.png"), 60_000);
        put(join(artifacts(), "motion/index.html"), old);
        // Sparse, so a gigabyte costs the test nothing.
        truncateSync(join(artifacts(), "motion/capture-old/0001.png"), SHELF_BYTES);
        utimesSync(join(artifacts(), "motion/capture-old/0001.png"), (Date.now() - old) / 1000, (Date.now() - old) / 1000);
        put(join(artifacts(), "report/img/chart.png"), old);
        put(join(artifacts(), "report/index.html"), 60_000);
        put(join(artifacts(), "subagents/sub-old/shot.png"), old);
        put(join(artifacts(), "subagents/sub-new/shot.png"), 60_000);
        put(join(artifacts(), "pages/fair-sage-ey2r/1.html"), old);
        expect(await relief().free(async () => false)).toBe(2);
        expect(readdirSync(join(artifacts(), "motion")).toSorted()).toEqual(["capture-new", "index.html"]);
        expect(existsSync(join(artifacts(), "report/img/chart.png"))).toBe(true);
        expect(readdirSync(join(artifacts(), "subagents"))).toEqual(["sub-new"]);
        expect(existsSync(join(artifacts(), "pages/fair-sage-ey2r/1.html"))).toBe(true);
    });

    test("none goes once the disk has room", async () => {
        put(join(artifacts(), "capture-old/side/0001.png"), LEFTOVERS_KEEP_MS + 60_000);
        expect(await relief().free(async () => true)).toBe(0);
        expect(existsSync(join(artifacts(), "capture-old"))).toBe(true);
    });
});

// A runner's idle reclaim (runners/reclaim/runner-reclaim.ts) takes its turns' files by its own window: they went home to
// the parent as each turn ended.
test("a runner's leftovers go by its idle window, and what was made within it stays", async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const artifacts = statePath(work, ".intentic/records/artifacts/");
    put(join(artifacts, "frames-old/0001.png"), 2 * DAY);
    put(join(artifacts, "frames-new/0001.png"), DAY / 2);
    const removed = await expireLeftovers({ roots: async () => ({ workspace: work, history }), programs: async () => [], now: Date.now }, DAY, async () => false);
    expect(removed).toBe(1);
    expect(existsSync(join(artifacts, "frames-old"))).toBe(false);
    expect(existsSync(join(artifacts, "frames-new"))).toBe(true);
});
