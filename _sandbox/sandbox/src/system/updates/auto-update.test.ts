import type { DeviceFlowLine, DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";
import type { StagedUpdate } from "@intentic/sandbox-contract/schemas/system";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { JOB_PATIENCE_MS, SCREEN_APP_PATIENCE_MS, TERMINAL_PATIENCE_MS, TERMINAL_QUIET_MS } from "../../seams/restart/quiet-holds.js";
import {
    type AutoUpdateActivity,
    type AutoUpdateOffer,
    type AutoUpdater,
    createAutoUpdater,
    holdsOf,
    takeableVersion,
    takingOf,
} from "./auto-update.js";
import type { UpdatePolicy, UpdatePolicyFile } from "./update-policy.js";

// The restart an update costs is taken by itself only at a moment nobody would feel it: never under an agent mid-turn
// or a person at the editor, counted down so anyone still connected can see it coming, and handed to the machine exactly
// as the Update button hands it, with the next boot asked to pick up whatever it still cuts.

const STAGED: StagedUpdate = { version: "1.5.0", channel: "stable", at: 1 };
const offer = (over: Partial<AutoUpdateOffer> = {}): AutoUpdateOffer => ({
    running: "1.4.0",
    staged: STAGED,
    preparing: false,
    latest: "1.5.0",
    skipped: undefined,
    givenUp: undefined,
    breaking: false,
    ...over,
});
const QUIET: AutoUpdateActivity = { working: [], jobs: [], people: [], screenApp: false, connected: 0, terminalAt: 0, dueAt: 0 };

describe("takeableVersion", () => {
    test("takes a downloaded release newer than what runs", () => {
        expect(takeableVersion(offer())).toBe("1.5.0");
        // Tags and versions are compared without the tag's `v`.
        expect(takeableVersion(offer({ staged: { ...STAGED, version: "v1.5.0" }, running: "v1.4.0" }))).toBe("1.5.0");
    });

    test("takes nothing it should leave to a person", () => {
        // Nothing downloaded: an update that still has to download is minutes of downtime.
        expect(takeableVersion(offer({ staged: undefined }))).toBeUndefined();
        // Its own pre-flight refused this sandbox's files.
        expect(takeableVersion(offer({ staged: { ...STAGED, plan: { ok: false } } }))).toBeUndefined();
        // The owner skipped it.
        expect(takeableVersion(offer({ skipped: "1.5.0" }))).toBeUndefined();
        // A newer release overtook it: the swap would pull the moved tag and download after all.
        expect(takeableVersion(offer({ latest: "1.6.0" }))).toBeUndefined();
        // The machine is downloading again right now.
        expect(takeableVersion(offer({ preparing: true }))).toBeUndefined();
        // Nothing newer than what runs, or a build that does not know what it runs.
        expect(takeableVersion(offer({ running: "1.5.0" }))).toBeUndefined();
        expect(takeableVersion(offer({ running: undefined }))).toBeUndefined();
    });

    test("never the version the machine just tried and gave up on, which a newer release replaces", () => {
        // ic put the previous version back (restored, or rolled back by its probation watch) and left the staged marker:
        // this daemon is the restored one, and taking it again would restart the sandbox into the same failure.
        expect(takeableVersion(offer({ givenUp: "1.5.0" }))).toBeUndefined();
        expect(takeableVersion(offer({ givenUp: "v1.5.0" }))).toBeUndefined();
        const next: StagedUpdate = { version: "1.6.0", channel: "stable", at: 2 };
        expect(takeableVersion(offer({ givenUp: "1.5.0", staged: next, latest: "1.6.0" }))).toBe("1.6.0");
    });
});

describe("holdsOf", () => {
    const now = 10 * 24 * 60 * 60_000;
    const facts = { activity: QUIET, breaking: false, pausedUntil: undefined, host: "rog", retryAt: undefined, waitingSince: now, now };

    test("names everything that holds it, the longest-lasting first", () => {
        expect(
            holdsOf({
                ...facts,
                breaking: true,
                asks: true,
                pausedUntil: now + 1_000,
                host: undefined,
                retryAt: now + 2_000,
                activity: { working: ["LEDGERLY"], jobs: ["DOCS (background command)"], people: ["Ada"], screenApp: true, connected: 2, terminalAt: now - 1_000, dueAt: now + 60_000 },
            }).map((hold) => hold.kind),
        ).toEqual(["consent", "guardrails", "paused", "machine", "retry", "agents", "people", "screen-app", "schedule", "terminal"]);
    });

    // (2026-12-19) Secure keeps asking: guardrails that ask before a restart hold every update for the press, quiet or not.
    test("guardrails that ask before a restart hold it however quiet the sandbox is", () => {
        expect(holdsOf({ ...facts, asks: true })).toEqual([{ kind: "guardrails" }]);
        expect(holdsOf({ ...facts, asks: false })).toEqual([]);
    });

    test("a busy terminal holds it for a day of waiting, never longer", () => {
        const busy = { ...QUIET, terminalAt: now - 60_000 };
        expect(holdsOf({ ...facts, activity: busy })).toEqual([{ kind: "terminal", until: now - 60_000 + TERMINAL_QUIET_MS }]);
        expect(holdsOf({ ...facts, activity: { ...QUIET, terminalAt: now - TERMINAL_QUIET_MS } })).toEqual([]);
        expect(holdsOf({ ...facts, activity: busy, waitingSince: now - TERMINAL_PATIENCE_MS })).toEqual([]);
    });

    // (2026-12-28) An update restarted the sandbox under a game on the owner's screen: its window is no editor tab, so
    // nobody counted as here.
    test("an app on the owner's screen holds it for a day of waiting, never longer", () => {
        const playing = { ...QUIET, screenApp: true };
        expect(holdsOf({ ...facts, activity: playing })).toEqual([{ kind: "screen-app" }]);
        expect(holdsOf({ ...facts, activity: playing, waitingSince: now - SCREEN_APP_PATIENCE_MS })).toEqual([]);
    });

    // (2026-12-29) An update cut a build that printed nothing for ten minutes, its agent's turn being over.
    test("a background command an agent waits on holds it for a day of waiting, never longer, and an agent at work past that", () => {
        const building = { ...QUIET, jobs: ["DOCS (background command)"] };
        expect(holdsOf({ ...facts, activity: building })).toEqual([{ kind: "agents", names: ["DOCS (background command)"] }]);
        expect(holdsOf({ ...facts, activity: building, waitingSince: now - JOB_PATIENCE_MS })).toEqual([]);
        const both = { ...building, working: ["LEDGERLY"] };
        expect(holdsOf({ ...facts, activity: both, waitingSince: now - JOB_PATIENCE_MS })).toEqual([{ kind: "agents", names: ["LEDGERLY"] }]);
    });
});

// (2026-12-31) An update that is switched to ends the daemon alone, for some seconds.
describe("an update that keeps the container", () => {
    const now = 10 * 24 * 60 * 60_000;
    const busy: AutoUpdateActivity = {
        working: ["LEDGERLY"],
        jobs: ["DOCS (background command)"],
        people: ["Ada"],
        screenApp: true,
        connected: 2,
        terminalAt: now - 1_000,
        dueAt: now + 5 * 60_000,
        cut: [],
    };
    const facts = {
        activity: busy,
        breaking: false,
        pausedUntil: undefined,
        host: "rog",
        retryAt: undefined,
        waitingSince: now,
        now,
        way: "switch" as const,
    };

    test("waits for what ending the daemon would cut, and for nothing that goes on without it", () => {
        expect(holdsOf(facts)).toEqual([]);
        expect(holdsOf({ ...facts, activity: { ...busy, cut: ["web install"] } })).toEqual([{ kind: "agents", names: ["web install"] }]);
        expect(holdsOf({ ...facts, activity: { ...busy, dueAt: now + 30_000 } })).toEqual([{ kind: "schedule", until: now + 30_000 }]);
        // The owner's own say holds it as it holds any other.
        expect(holdsOf({ ...facts, breaking: true, asks: true, pausedUntil: now + 1 }).map((hold) => hold.kind)).toEqual([
            "consent",
            "guardrails",
            "paused",
        ]);
    });

    test("only one the machine says is one; a restart that waits is taken once it is due and nothing newer is out", () => {
        expect(takingOf(offer(), now)).toEqual({ version: "1.5.0", way: "replace" });
        expect(takingOf(offer({ staged: { ...STAGED, way: "switch" } }), now)).toEqual({ version: "1.5.0", way: "switch" });
        const current = offer({ running: "1.5.0", staged: undefined, waits: { what: "2 changes", dueAt: now } });
        expect(takingOf(current, now)).toEqual({ version: "1.5.0", way: "restart" });
        expect(takingOf(current, now - 1)).toBeUndefined();
        // An update asked for moves onto the newest release: never onto one that was skipped or given up on.
        expect(takingOf({ ...current, latest: "1.6.0", skipped: "1.6.0" }, now)).toBeUndefined();
        expect(takingOf({ ...current, latest: undefined }, now)).toBeUndefined();
        expect(takingOf({ ...current, preparing: true }, now)).toBeUndefined();
    });
});

describe("createAutoUpdater", () => {
    const POLL = 15_000;
    const COUNTDOWN = { seen: 90_000, unseen: 60_000 };
    const HANDED = [{ host: "rog", flow: { op: "update", slug: "work" } }];
    let activity: AutoUpdateActivity;
    let current: AutoUpdateOffer;
    let policy: UpdatePolicy;
    let answer: DeviceFlowLine[];
    let relayed: { host: string; flow: DeviceSandboxFlow }[];
    let asks: string[];
    let restartAsks: boolean;
    let record: UpdatePolicyFile["applied"];
    let updater: AutoUpdater | undefined;
    let quiet: (string | undefined)[] | undefined;

    const make = (): AutoUpdater => {
        updater = createAutoUpdater({
            offer: async () => current,
            activity: async () => activity,
            policy: {
                read: async () => policy,
                setAuto: async (on) => void (policy = { ...policy, auto: on }),
                pause: async (until) => void (policy = { ...policy, pausedUntil: until }),
                applied: (applied) => record(applied),
            },
            host: async () => "rog",
            async *relay(host, flow) {
                relayed.push({ host, flow });
                yield* answer;
            },
            restartResume: {
                ask: async () => void asks.push("ask"),
                withdraw: async () => void asks.push("withdraw"),
                take: async () => false,
                announce: async (intent) => void asks.push(`announce ${intent.by} ${intent.action}`),
            },
            asks: () => restartAsks,
            ...(quiet === undefined ? {} : { tellQuiet: async (said) => void quiet?.push(said) }),
            slug: "work",
            changed: () => undefined,
            logger: { info: () => undefined, warn: () => undefined },
            markersWatched: true,
        });
        return updater;
    };

    beforeEach(() => {
        jest.useFakeTimers();
        activity = QUIET;
        current = offer();
        policy = {};
        answer = [];
        relayed = [];
        asks = [];
        restartAsks = false;
        quiet = undefined;
        record = async (applied) => void (policy = { ...policy, applied });
    });

    afterEach(() => {
        updater?.stop();
        jest.useRealTimers();
    });

    const NOTHING_TO_TAKE = { enabled: true, phase: "idle", holds: [] } as const;
    test.each([
        ["guardrails ask before a restart", () => (restartAsks = true), { enabled: true, phase: "waiting", version: "1.5.0", holds: [{ kind: "guardrails" }] }],
        ["the release changes what developers build on", () => (current = offer({ breaking: true })), { enabled: true, phase: "waiting", version: "1.5.0", holds: [{ kind: "consent" }] }],
        ["the machine just gave up on it and restored this daemon", () => (current = offer({ givenUp: "1.5.0" })), NOTHING_TO_TAKE],
        ["the owner switched it off", () => (policy = { auto: false }), { ...NOTHING_TO_TAKE, enabled: false }],
    ])("never by itself, however quiet it is, when %s", async (_why, arrange, state) => {
        arrange();
        const auto = make();
        await advanceTimersByTimeAsync(COUNTDOWN.seen + 2 * POLL);
        expect(relayed).toEqual([]);
        expect<unknown>(await auto.state()).toEqual(state);
    });

    test("waits out agents and people, then counts down and hands the machine the same update the button sends", async () => {
        activity = { ...QUIET, working: ["LEDGERLY"], people: ["Ada"], connected: 1 };
        const auto = make();
        await advanceTimersByTimeAsync(COUNTDOWN.seen + POLL);
        expect(relayed).toEqual([]);
        expect(await auto.state()).toEqual({
            enabled: true,
            phase: "waiting",
            version: "1.5.0",
            holds: [
                { kind: "agents", names: ["LEDGERLY"] },
                { kind: "people", names: ["Ada"] },
            ],
        });

        activity = QUIET;
        await advanceTimersByTimeAsync(POLL);
        expect((await auto.state()).phase).toBe("countdown");
        expect(relayed).toEqual([]);

        await advanceTimersByTimeAsync(COUNTDOWN.unseen);
        expect<unknown>(relayed).toEqual(HANDED);
        // The stream dying at the cutover never lets this process withdraw the ask: the next boot resumes what it cut.
        expect(asks).toEqual(["announce daemon update", "ask"]);
        expect((await auto.state()).phase).toBe("updating");
        expect(policy.applied?.to).toBe("1.5.0");
    });

    test("a countdown somebody could see is longer, and stops the moment they come back to the editor", async () => {
        activity = { ...QUIET, connected: 1 };
        const auto = make();
        await advanceTimersByTimeAsync(COUNTDOWN.unseen + POLL);
        expect((await auto.state()).phase).toBe("countdown");

        activity = { ...activity, people: ["Ada"] };
        auto.poke();
        await advanceTimersByTimeAsync(1_000);
        expect(await auto.state()).toMatchObject({ phase: "waiting", holds: [{ kind: "people", names: ["Ada"] }] });
        await advanceTimersByTimeAsync(COUNTDOWN.seen);
        expect(relayed).toEqual([]);
    });

    test("a machine that answers in words did not restart anything: said, and tried again an hour later", async () => {
        answer = [{ kind: "error", message: "Not enough free disk space for the update." }];
        const auto = make();
        await advanceTimersByTimeAsync(COUNTDOWN.unseen + POLL);
        expect(await auto.state()).toMatchObject({ phase: "waiting", failure: "Not enough free disk space for the update.", holds: [{ kind: "retry" }] });
        // No update of ours is coming, so the next boot must not claim one, nor resume turns for it.
        expect(policy.applied).toBeUndefined();
        expect(asks).toEqual(["announce daemon update", "ask", "withdraw"]);
        expect(relayed).toHaveLength(1);
        await advanceTimersByTimeAsync(60 * 60_000 + COUNTDOWN.unseen + POLL);
        expect(relayed).toHaveLength(2);
    });

    test("an update it could not note down is tried again, never left reading as under way", async () => {
        record = async () => {
            throw new Error("ENOSPC");
        };
        const auto = make();
        await advanceTimersByTimeAsync(COUNTDOWN.unseen + POLL);
        expect(relayed).toEqual([]);
        expect(await auto.state()).toMatchObject({ phase: "waiting", failure: "ENOSPC" });
    });

    test("a switch goes under a person and a terminal at work, tells the machine that only the daemon is idle, and takes that back when it did not happen", async () => {
        quiet = [];
        answer = [{ kind: "error", message: "this update takes a new container" }];
        activity = { ...QUIET, people: ["Ada"], terminalAt: Date.now(), jobs: ["DOCS (background command)"], cut: [], connected: 1 };
        current = offer({ staged: { ...STAGED, way: "switch" } });
        const auto = make();
        await advanceTimersByTimeAsync(1_000);
        expect(await auto.state()).toMatchObject({ phase: "countdown", way: "switch" });
        await advanceTimersByTimeAsync(COUNTDOWN.seen);
        expect<unknown>(relayed).toEqual(HANDED);
        expect(quiet).toEqual(["daemon", undefined]);
        // It says what it takes now, which waits for everything.
        current = offer({ staged: { ...STAGED, way: "replace", because: "an urgent change" } });
        await advanceTimersByTimeAsync(POLL);
        expect((await auto.state()).holds.map((hold) => hold.kind)).toEqual(["retry", "agents", "people", "terminal"]);
    });

    test("with nothing running at all the machine may make the restart that is due with it, and one that waits alone is asked for as an update", async () => {
        quiet = [];
        current = offer({ running: "1.5.0", staged: undefined, waits: { what: "2 changes", dueAt: 0 } });
        activity = { ...QUIET, cut: [] };
        const auto = make();
        await advanceTimersByTimeAsync(COUNTDOWN.unseen + POLL);
        expect<unknown>(relayed).toEqual(HANDED);
        expect(quiet).toEqual(["all"]);
        // No version was taken by itself: the card must not claim one.
        expect(policy.applied).toBeUndefined();
        expect((await auto.state()).way).toBe("restart");
    });

    test("now, from the owner, skips the guardrails, the wait and the countdown", async () => {
        restartAsks = true;
        activity = { ...QUIET, working: ["LEDGERLY"], people: ["Ada"] };
        const auto = make();
        await advanceTimersByTimeAsync(0);
        expect((await auto.configure({ applyNow: true })).phase).toBe("updating");
        await advanceTimersByTimeAsync(0);
        expect<unknown>(relayed).toEqual(HANDED);
    });

    test("stop during update bookkeeping cannot hand the restart to the machine", async () => {
        const saved = Promise.withResolvers<void>();
        record = () => saved.promise;
        const auto = make();
        await advanceTimersByTimeAsync(0);
        await auto.configure({ applyNow: true });
        auto.stop();
        saved.resolve();
        await advanceTimersByTimeAsync(0);
        expect({ asks, relayed, timers: jest.getTimerCount() }).toEqual({ asks: [], relayed: [], timers: 0 });
    });

    test("an update that never came up is not read back as one taken", async () => {
        policy = { applied: { at: 42, to: "1.5.0" } };
        current = offer({ running: "1.4.0", staged: undefined });
        const auto = make();
        await advanceTimersByTimeAsync(0);
        expect((await auto.state()).lastApplied).toBeUndefined();
    });
});
