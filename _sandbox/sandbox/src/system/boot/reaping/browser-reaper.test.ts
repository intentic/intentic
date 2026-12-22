import { unstubbed } from "@intentic/testing";
import { pino } from "pino";
import { closeIdleBrowsers, type ReaperBrowsers } from "./browser-reaper.js";

test("pressure shortens only the idle window and keeps a configured shorter grace", async () => {
    const windows: number[] = [];
    const closed: string[] = [];
    const left: [number, string][] = [];
    const browsers = unstubbed<ReaperBrowsers>("browsers", {
        idleNames: (_now, ms) => { windows.push(ms); return ms <= 120_000 ? ["idle"] : []; },
        close: async (name, reason) => { closed.push(`${name}: ${reason}`); },
        closeLeft: async (ms, reason) => { left.push([ms, reason]); return 0; },
    });
    const logger = pino({ level: "silent" });
    await closeIdleBrowsers(browsers, 1_000_000, 600_000, async () => false, logger);
    expect(closed).toEqual([]);
    await closeIdleBrowsers(browsers, 1_000_000, 600_000, async () => true, logger);
    await closeIdleBrowsers(browsers, 1_000_000, 30_000, async () => true, logger);
    expect(windows).toEqual([600_000, 120_000, 30_000]);
    // Each says how long it rested, and the shorter window why it was shorter: its agent reads it on its next call.
    const short = "it had not been used for 2 minutes and the sandbox was short of memory";
    expect(closed).toHaveLength(2);
    expect(closed[0]).toBe(`idle: ${short}`);
    // The browsers no window is listed for go by the same clock.
    expect(left.map(([ms]) => ms)).toEqual([600_000, 120_000, 30_000]);
    expect(left.slice(0, 2).map(([, reason]) => reason)).toEqual(["it had not been used for 10 minutes", short]);
});
