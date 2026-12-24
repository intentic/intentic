import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Services } from "../../composition.js";
import { doorDaysDocument } from "../../store/start-window.js";
import { overDailyCeiling } from "./door-admission.js";

// The day's half of a public door's limits, kept on disk: in memory, every restart gave strangers a fresh day of wakes the
// owner pays for. A call opens the file by its path, so one daemon and the next read the same count.

const NOON = Date.UTC(2026, 11, 24, 12);
const DAY = 24 * 60 * 60_000;
const daemonOn = (historyRoot: string): Pick<Services, "config"> => ({ config: { historyRoot } as Services["config"] });

test("a door's day is spent across a restart, apart from every other door's, and starts over at midnight UTC", async () => {
    const history = mkdtempSync(join(tmpdir(), "door-days-"));
    const services = daemonOn(history);
    expect(await overDailyCeiling(services, "webhook:deploy", 2, NOON)).toBe(false);
    expect(await overDailyCeiling(services, "webhook:deploy", 2, NOON)).toBe(false);

    const restarted = daemonOn(history);
    expect(await overDailyCeiling(restarted, "webhook:deploy", 2, NOON + 1)).toBe(true);
    // Another kind of door by the same name is another day.
    expect(await overDailyCeiling(restarted, "gate:deploy", 2, NOON + 1)).toBe(false);
    expect(await overDailyCeiling(restarted, "webhook:deploy", 2, NOON + DAY)).toBe(false);
    // Yesterday's counts are gone from the file, so it stays the size of a day.
    expect(JSON.parse(await readFile(join(history, doorDaysDocument.path), "utf8"))).toEqual({ day: Math.floor(NOON / DAY) + 1, counts: { "webhook:deploy": 1 } });
});

test("two calls at once cannot both take the last of the day", async () => {
    const services = daemonOn(mkdtempSync(join(tmpdir(), "door-days-")));
    const answers = await Promise.all(Array.from({ length: 5 }, async () => await overDailyCeiling(services, "listener:chat", 2, NOON)));
    expect(answers.filter((over) => !over)).toHaveLength(2);
});
