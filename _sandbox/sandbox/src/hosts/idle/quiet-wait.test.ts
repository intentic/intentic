import type { AutoUpdateHold } from "@intentic/sandbox-contract/schemas/updates";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { RestartResume } from "../../system/restart-resume.js";
import { type QuietActivity, quietHolds, SCHEDULE_LEAD_MS, TERMINAL_QUIET_MS } from "../../seams/restart/quiet-holds.js";
import { createDevSwapWhenIdle } from "./dev-swap-when-idle.js";
import { createRebuildWhenIdle } from "./rebuild-when-idle.js";
import { DEV_REBUILD_QUIET_MARK, DEV_REBUILD_WAITING_MARK } from "@intentic/sandbox-contract/schemas/devices";

// Until 2026-12-23 both waits asked only whether an agent was mid-turn, so a rebuild could restart the sandbox under
// somebody typing, or a minute before an automation was due, also when the guardrails had started it and nobody pressed.

const restartResume: RestartResume = { ask: async () => undefined, withdraw: async () => undefined, take: async () => false };
const logger = { info: () => undefined, warn: () => undefined };
const START = Date.parse("2026-12-23T10:00:00Z");

let activity: QuietActivity;
const quiet: QuietActivity = { working: [], jobs: [], people: [], screenApp: false, terminalAt: 0, dueAt: 0 };
let stop = (): void => undefined;

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(START);
    activity = quiet;
});
afterEach(() => {
    stop();
    jest.useRealTimers();
});

interface Waited {
    readonly ask: (askedBy?: string) => Promise<unknown>;
    readonly state: () => { readonly phase: string; readonly waitingOn: string[]; readonly holds?: AutoUpdateHold[] | undefined } | undefined;
    // Whether the restart was handed over.
    readonly started: () => boolean;
}

// The people at the editor but whoever asked, as the daemon's own reading leaves them out (bootstrap/restart/quiet-now.ts).
const holds = async (since: number, askedBy: string | undefined): Promise<AutoUpdateHold[]> =>
    quietHolds({ ...activity, people: activity.people.filter((name) => name !== askedBy) }, since, Date.now());

const WAITS: Readonly<Record<string, () => Waited>> = {
    "a rebuild": () => {
        let started = false;
        const waiter = createRebuildWhenIdle({
            holds,
            async *relay () {
                started = true;
                yield* [];
            },
            restartResume,
            slug: () => "work",
            logger,
        });
        stop = waiter.stop;
        return { ask: (askedBy) => waiter.ask({ host: "rog", hash: "approved", askedBy }), state: waiter.state, started: () => started };
    },
    "a checkout rebuild's restart": () => {
        let started = false;
        const waiter = createDevSwapWhenIdle({
            holds,
            run: async (_host, command) => {
                started ||= command === "dev-rebuild-release";
                const text = `${DEV_REBUILD_QUIET_MARK} 3\n${DEV_REBUILD_WAITING_MARK}`;
                return { ok: true, refused: false, message: text, output: text };
            },
            restartResume,
            logger,
        });
        stop = waiter.stop;
        return { ask: (askedBy) => waiter.ask({ host: "rog", askedBy }), state: waiter.state, started: () => started };
    },
};

describe.each(Object.entries(WAITS))("%s asked to wait", (_name, make) => {
    test.each([
        ["somebody using the editor", { ...quiet, people: ["ada@example.com"] }, { kind: "people", names: ["ada@example.com"] }],
        ["an app open on the owner's screen", { ...quiet, screenApp: true }, { kind: "screen-app" }],
        ["a terminal busy a minute ago", { ...quiet, terminalAt: START - 60_000 }, { kind: "terminal", until: START - 60_000 + TERMINAL_QUIET_MS }],
        ["an automation due within minutes", { ...quiet, dueAt: START + SCHEDULE_LEAD_MS / 2 }, { kind: "schedule", until: START + SCHEDULE_LEAD_MS / 2 }],
    ] satisfies [string, QuietActivity, AutoUpdateHold][])("waits for %s, says so, and starts once that is over", async (_what, busy, hold) => {
        activity = busy;
        const waited = make();
        await waited.ask();
        await advanceTimersByTimeAsync(20_000);
        expect(waited.started()).toBe(false);
        expect(waited.state()).toMatchObject({ phase: "waiting", waitingOn: [], holds: [hold] });
        activity = quiet;
        await advanceTimersByTimeAsync(10_000);
        expect(waited.started()).toBe(true);
        expect(waited.state()?.holds).toEqual([]);
    });

    test("does not wait for the person who asked for it, only for everybody else at the editor", async () => {
        activity = { ...quiet, people: ["ada@example.com", "grace@example.com"] };
        const waited = make();
        await waited.ask("ada@example.com");
        await advanceTimersByTimeAsync(20_000);
        expect(waited.started()).toBe(false);
        expect(waited.state()?.holds).toEqual([{ kind: "people", names: ["grace@example.com"] }]);
        activity = { ...quiet, people: ["ada@example.com"] };
        await advanceTimersByTimeAsync(10_000);
        expect(waited.started()).toBe(true);
    });
});
