import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeRestartIntent } from "./boot-marker.js";
import {
    type EndedRun,
    INTENT_STANDS_MS,
    previousRunOf,
    type ReadIntent,
    readRestartIntent,
    RESTART_INTENT_FILE,
    standingIntent,
} from "./restart-record.js";

/* How a boot reads the run before it: the marker it left, and the intent whoever stopped it wrote first. */

const STARTED = 1_790_000_000_000;
const NOW = STARTED + 4 * 3_600_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const run = (fields: Partial<EndedRun> = {}): EndedRun => ({ state: "exited", pid: 55, startedAt: STARTED, ...fields });
const intent = (at: number, fields: Partial<ReadIntent> = {}): ReadIntent => ({ at: iso(at), by: "ic", action: "update", reason: "a newer image", ...fields });

test("each way a run can end is told apart", () => {
    const ended = (marker: EndedRun | undefined, fatalReports: string[] = []): string => previousRunOf({ marker, intent: undefined, now: NOW, fatalReports }).ended;
    expect(ended(run({ exitCode: 0, graceful: false }))).toBe("exited");
    expect(ended(run({ exitCode: 1, graceful: false }))).toBe("crashed");
    // A marker from before `graceful` existed: exit 0 came through the stop, anything else did not.
    expect(ended(run({ exitCode: 0 }))).toBe("stopped");
    expect(ended(run({ exitCode: 75 }))).toBe("crashed");
    expect(ended(run({ state: "running" }))).toBe("killed");
    expect(ended(run({ state: "running" }), ["report.1.55.0.json"])).toBe("crashed");
    expect(ended(undefined)).toBe("unknown");
});

test("an intent explains the stop only when written during that run and recently", () => {
    expect(standingIntent(intent(NOW - 60_000), STARTED, NOW)).toMatchObject({ by: "ic" });
    // Written before the run began: it was about an earlier stop.
    expect(standingIntent(intent(STARTED - 1), STARTED, NOW)).toBeUndefined();
    expect(standingIntent(intent(NOW - INTENT_STANDS_MS - 1), undefined, NOW)).toBeUndefined();
    expect(standingIntent(intent(NOW + 1), STARTED, NOW)).toBeUndefined();
    // With no marker to date the run, a recent intent still says who stopped it.
    expect(standingIntent(intent(NOW - 60_000), undefined, NOW)).toMatchObject({ by: "ic" });
});

test("an intent on disk is read leniently but must carry a real time", () => {
    const dir = mkdtempSync(join(tmpdir(), "restart-intent-"));
    writeFileSync(join(dir, RESTART_INTENT_FILE), JSON.stringify({ at: iso(NOW), by: "netd", action: "kill", reason: "stuck", extra: 1 }));
    expect(readRestartIntent(dir)).toEqual({ at: iso(NOW), by: "netd", action: "kill", reason: "stuck" });
    writeFileSync(join(dir, RESTART_INTENT_FILE), JSON.stringify({ at: "yesterday", by: "ic", action: "update", reason: "x" }));
    expect(readRestartIntent(dir)).toBeUndefined();
    writeFileSync(join(dir, RESTART_INTENT_FILE), "{torn");
    expect(readRestartIntent(dir)).toBeUndefined();
});

// The daemon writes it through the contract's RestartIntentSchema (the same one ic's and the keeper's writers are held to,
// golden/host-files.json), so what it leaves is always a file the next boot reads back to the field.
test("an intent the daemon writes is the contract's, and reads back; a word the contract lacks is refused before anything is written", () => {
    const dir = mkdtempSync(join(tmpdir(), "restart-intent-"));
    writeRestartIntent(dir, { by: "daemon", action: "stop", reason: "idle-stop: nobody connected", at: iso(NOW) });
    expect(readRestartIntent(dir)).toEqual({ at: iso(NOW), by: "daemon", action: "stop", reason: "idle-stop: nobody connected" });
    // SAFETY: the casts are the point: a caller the compiler would stop, held by the contract's schema at runtime too.
    expect(() => writeRestartIntent(dir, { by: "netd", action: "kill", reason: "stuck", at: iso(NOW) } as never)).toThrow();
    expect(() => writeRestartIntent(dir, { by: "owner", action: "restart", reason: "x", at: "yesterday" })).toThrow();
    // The refused writes left the earlier file as it was.
    expect(readRestartIntent(dir)).toMatchObject({ by: "daemon", action: "stop" });
});

