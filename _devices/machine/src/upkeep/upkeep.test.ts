import { isInside, trashedAt, trashStamp } from "./trash.js";
import { loginEntryFinding } from "./login.js";
import { expiredRunLogs, RUN_LOG_KEEP_MS, RUN_LOGS_KEPT } from "./retention.js";

/* The device upkeep's DECISIONS, pure over what each entry reads: no file system, no registry, no ic. What happens on a
   real tree is upkeep.integration.test.ts. */

const NOW = Date.parse("2026-10-05T22:45:00.000Z");

test("a trash entry's age is read off the stamp its name begins with, in either of the two shapes it is written", () => {
    const stamp = trashStamp(NOW);
    expect(stamp).toBe("2026-10-05T22-45-00-000Z");
    expect(trashedAt(stamp)).toBe(NOW);
    expect(trashedAt(`${stamp}-sync`)).toBe(NOW);
    expect(trashedAt("notes.txt")).toBeUndefined();
});

test("a path is inside a folder only at a separator, so a link to a neighbour of the same prefix is not taken", () => {
    expect(isInside("/home/dev/.intentic/sync/bin/intentic-sync", "/home/dev/.intentic/sync")).toBe(true);
    expect(isInside("/home/dev/.intentic/sync", "/home/dev/.intentic/sync")).toBe(true);
    expect(isInside("/home/dev/.intentic/sync-elsewhere/bin", "/home/dev/.intentic/sync")).toBe(false);
});

// The string prefix this replaced took a path that climbs back out through `..` as inside, and refused everything under `/`.
test("a path that climbs out is not inside, a `..name` is, and a relative argument is never a place", () => {
    expect(isInside("/home/dev/.intentic/sync/../elsewhere/bin", "/home/dev/.intentic/sync")).toBe(false);
    expect(isInside("/home/dev/.intentic/sync/..cache/bin", "/home/dev/.intentic/sync")).toBe(true);
    expect(isInside("/usr/bin/node", "/")).toBe(true);
    expect(isInside("-e", process.cwd())).toBe(false);
    expect(isInside("bin/intentic-sync", process.cwd())).toBe(false);
});

// The deliberate rule of the start's repair holds here too: an entry launching another install's command is its own.
test("this agent's login entry is written again when stale or missing, left when current or another install's, and said when unreadable", () => {
    const repair = async (): Promise<void> => await Promise.resolve();
    expect(loginEntryFinding({ kind: "task", state: "stale", drift: ["arguments", "restart"] }, repair)?.what).toBe(
        'the "IntenticMachine" logon task (differs in arguments, restart)',
    );
    expect(loginEntryFinding({ kind: "systemd", state: "missing" }, repair)?.act).toBe(repair);
    expect(loginEntryFinding({ kind: "systemd", state: "foreign" }, repair)).toBeUndefined();
    expect(loginEntryFinding({ kind: "launchd", state: "current" }, repair)).toBeUndefined();
    expect(loginEntryFinding({ kind: "task", state: "unknown" }, repair)).toEqual({
        what: 'the "IntenticMachine" logon task',
        why: "it could not be read, so it is left as it is",
    });
});

test("a program's outputs are kept two weeks and the newest hundred, oldest named first, and a live run's never", () => {
    const now = 1_800_000_000_000;
    const entries = [
        { name: "stale", mtimeMs: now - RUN_LOG_KEEP_MS },
        { name: "live", mtimeMs: now - 2 * RUN_LOG_KEEP_MS },
        ...Array.from({ length: RUN_LOGS_KEPT + 1 }, (_, index) => ({ name: `r${index}`, mtimeMs: now - index * 1000 })),
    ];
    expect(expiredRunLogs(entries, new Set(["live"]), now)).toEqual(["stale", `r${RUN_LOGS_KEPT}`]);
});
