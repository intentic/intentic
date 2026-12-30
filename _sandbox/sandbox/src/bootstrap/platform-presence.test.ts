import { IN_MEMORY } from "@intentic/base/sqlite";
import { pino } from "pino";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import type { AutomationApproval } from "@intentic/sandbox-contract/schemas/automations";
import type { TurnBreakPolicy } from "@intentic/sandbox-contract/schemas/turn-break";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { beginTurn } from "../conversations/actor/conversation-actors.testing.js";
import { fleetStoreOver, memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { noPresences } from "../conversations/land/tests/landed-presence.testing.js";
import { memoryAutomationsStore } from "../automations/automations-slice.testing.js";
import type { AutomationRecord } from "../automations/automations-store.js";
import { automationRecord } from "../harness/route-stores.testing.js";
import { opt } from "../opt.js";
import { sendableAt } from "../conversations/actor/limit-booking.js";
import { openConversationsDb } from "../store/conversations-db.js";
import { createFleet } from "../conversations/registry/agents-registry.js";
import type { LandStandings } from "../conversations/land/standing.js";
import type { Services } from "../composition.js";
import { holdWork } from "../seams/restart/work-holds.js";
import { startIdleStop } from "../system/sleep/idle-stop.js";
import { continuousReception, nextPromisedWakeAt, quietProbes } from "./platform-presence.js";
import { startQuietWatch } from "../system/quiet-watch.js";
import { quietProbesOf } from "../system/quiet-watch.testing.js";
import { setListenerStatus } from "../capabilities/status/listener-status.js";
import { nextPromisedWake } from "./promised-wakes.js";
import { workingNow } from "./working-now.js";

// A spent allowance's held turn booked to go again at its reset is a moment only this daemon's clock keeps, as a
// scheduled send or a one-time automation is: the idle-stop watchdog stays up for it rather than stopping minutes before
// and leaving the resend to whoever next visits.

const standings = (): LandStandings => ({ of: () => "idle", causesOf: () => [], refresh: async () => false, forget: () => {} });
const logger = pino({ level: "silent" });
const PROFILE = { agent: "claude", harness: "native" } as const;

// One conversation whose turn hit its allowance at `now`, held for the reset `reopensAt` (epoch s), under `limitPolicy`.
const heldUntil = async (now: number, reopensAt: number, limitPolicy: TurnBreakPolicy, move?: { readonly account: string; readonly carry: boolean }) => {
    const settings = SandboxSettingsSchema.parse({ turnBreaks: { limit: limitPolicy } });
    const { agents, conversations } = createFleet(fleetStoreOver(openConversationsDb(IN_MEMORY)), standings(), noPresences(), {
        settings: { get: async () => settings, onSet: () => () => undefined },
    });
    await agents.init();
    await beginTurn(conversations, { conversationId: "c1", isolated: true, prompt: "go", profile: PROFILE }, now);
    conversations.send("c1", {
        kind: "frame",
        frame: { kind: "error", code: "rate_limit", message: "spent", autoResume: "scheduled", resetsAt: reopensAt, held: { ran: true } },
    });
    const held = { input: { conversationId: "c1", prompt: "go" }, reason: "limit", ran: true, reopensAt, ...(move === undefined ? {} : { move }) } as const;
    conversations.send("c1", { kind: "turn-held", held }, now);
    await conversations.send("c1", { kind: "settle" }, now).settled;
    return {
        agents,
        conversations,
        services: {
            agents,
            conversations,
            sandboxSettings: { get: async () => settings },
            automations: { list: async () => [] },
            approvals: { list: async () => ({ approvals: [] }) },
            heldWakes: { list: async () => [] },
            backlogs: { nextAt: async () => undefined },
            findings: { nextAt: async () => undefined },
        } as unknown as Services,
    };
};

describe("the wake a booked spent-allowance resend promises", () => {
    afterEach(() => {
        jest.useRealTimers();
    });

    it("keeps an idle machine up through the reset a held turn is booked for", async () => {
        jest.useFakeTimers();
        const now = Date.now();
        const reopensAt = Math.ceil((now + 8 * 60_000) / 1000);
        const { agents, services } = await heldUntil(now, reopensAt, "resend");
        // Booked for the grace after the reset (limit-booking.ts), when the re-run really goes.
        expect(agents.get("c1")).toMatchObject({ limitHeld: true, next: { kind: "rerun", at: sendableAt(reopensAt) } });
        // Nothing runs: the wake is what holds the machine, not a turn.
        expect(workingNow(services, "idle-stop")).toEqual([]);
        expect(await nextPromisedWakeAt(services)).toBe(sendableAt(reopensAt));

        const stop = jest.fn();
        const dispose = startIdleStop(
            { minutes: 5, logger },
            { connected: () => 0, terminalActivityAt: async () => 0, working: () => workingNow(services, "idle-stop").length, nextPromisedWakeAt: () => nextPromisedWakeAt(services) },
            stop,
        );
        for (let minute = 0; minute < 9; minute += 1) {
            await advanceTimersByTimeAsync(60_000);
        }
        expect(stop).not.toHaveBeenCalled();
        dispose();
    });

    it("promises no wake for a hold only a press sends, or one already fired", async () => {
        const now = Date.now();
        const reopensAt = Math.ceil((now + 8 * 60_000) / 1000);
        const waiting = await heldUntil(now, reopensAt, "wait");
        expect(await nextPromisedWakeAt(waiting.services)).toBe(0);

        const fired = await heldUntil(now, reopensAt, "resend");
        const judged = fired.conversations.state("c1")?.resume.held;
        if (judged === undefined) {
            throw new Error("expected a hold");
        }
        expect(fired.conversations.send("c1", { kind: "held-fired", ladder: false, judged }).reply).toBe(true);
        expect(await nextPromisedWakeAt(fired.services)).toBe(0);
    });

    it("a booked move goes at once while the answer is still to move, and waits for the reset once it is not", async () => {
        const now = Date.now();
        const reopensAt = Math.ceil((now + 8 * 60_000) / 1000);
        const moving = await heldUntil(now, reopensAt, "move", { account: "acct-b", carry: false });
        expect(await nextPromisedWakeAt(moving.services)).toBe(now);
        const resending = await heldUntil(now, reopensAt, "resend", { account: "acct-b", carry: false });
        expect(await nextPromisedWakeAt(resending.services)).toBe(sendableAt(reopensAt));
    });
});

// Every moment the sandbox promised somebody is one list (promised-wakes.ts), read by idle-stop and by the automatic update.
// What each reader answers is pinned where its owner is (the scheduler's, the bookings', the executor's); what this pins is
// that the list holds all of them, and where the two questions differ.

// Read once: the approvals executor measures "due now" against the real clock, so every moment here sits ahead of it.
const NOW = Date.now();
const inMinutes = (minutes: number): number => NOW + minutes * 60_000;

const approved = (id: string, scheduledAt: number | undefined): ApprovalSummary => ({
    id,
    kind: "post",
    platform: "x",
    actsAs: "poster",
    content: "hello",
    status: "approved",
    ...opt("scheduledAt", scheduledAt),
});

// A sandbox that holds exactly these promises and has nothing running: no turn, no land, no watch.
const promising = (promises: {
    readonly automations?: readonly AutomationRecord[];
    readonly approvals?: readonly ApprovalSummary[];
    readonly holds?: readonly AutomationApproval[];
    readonly runner?: boolean;
    // When a backlog's next batch and the night's agents are due.
    readonly batchAt?: number;
    readonly findingsAt?: number;
}): Services => {
    const { agents, conversations } = memoryFleet();
    return unstubbed<Services>("services", {
        agents,
        conversations,
        // A runner's daemon holds its parent's credential source from boot (runners/runner-mode.ts); only its presence is read.
        runnerParent: promises.runner === true ? { current: unstubbed<NonNullable<Services["runnerParent"]["current"]>>("parent", {}) } : {},
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => SandboxSettingsSchema.parse({}) }),
        automations: memoryAutomationsStore([...(promises.automations ?? [])]),
        heldWakes: unstubbed<Services["heldWakes"]>("heldWakes", { list: async () => [...(promises.holds ?? [])] }),
        approvals: unstubbed<Services["approvals"]>("approvals", { list: async () => ({ approvals: [...(promises.approvals ?? [])], invalid: [] }) }),
        backlogs: unstubbed<Services["backlogs"]>("backlogs", { nextAt: async () => promises.batchAt }),
        findings: unstubbed<Services["findings"]>("findings", { nextAt: async () => promises.findingsAt }),
    });
};

const once = (id: string, at: number): AutomationRecord => automationRecord(id, { trigger: { kind: "once", at } });
// Daily at 03:00 in the sandbox's zone (UTC unless set): a moment this far from NOW is the cron's whichever clock reads it.
const nightly = (id: string): AutomationRecord => automationRecord(id, { trigger: { kind: "schedule", cron: "0 3 * * *" } });

describe("the one list of promised wakes", () => {
    afterEach(() => {
        jest.useRealTimers();
    });

    it("answers the soonest of what was promised, whichever clock keeps it", async () => {
        const services = promising({
            automations: [once("dentist", inMinutes(90))],
            approvals: [approved("post", inMinutes(20)), approved("later", inMinutes(40))],
        });
        expect(await nextPromisedWake(services, "idle-stop")).toBe(inMinutes(20));
        expect(await nextPromisedWake(services, "restart")).toBe(inMinutes(20));
        const reminder = promising({ automations: [once("dentist", inMinutes(5))], approvals: [approved("post", inMinutes(20))] });
        expect(await nextPromisedWake(reminder, "idle-stop")).toBe(inMinutes(5));
    });

    it("an approved item already due, or approved with no date, is due now, and one only proposed promises nothing", async () => {
        const proposed: ApprovalSummary = { ...approved("idea", undefined), status: "proposed" };
        expect(await nextPromisedWake(promising({ approvals: [proposed] }), "idle-stop")).toBeUndefined();
        const services = promising({ approvals: [approved("late", NOW - 60_000), approved("undated", undefined)] });
        const at = await nextPromisedWake(services, "idle-stop");
        expect(at).toBeGreaterThanOrEqual(Date.now() - 1_000);
        expect(at).toBeLessThanOrEqual(Date.now() + 1_000);
    });

    it("a held wake counting down is a moment the sandbox promised, and one waiting on a person is not", async () => {
        const counting: AutomationApproval = { id: "hold-1", automationId: "nightly", createdAt: NOW, autoRunAt: inMinutes(3) };
        const asking: AutomationApproval = { id: "hold-2", automationId: "nightly", createdAt: NOW };
        expect(await nextPromisedWake(promising({ holds: [asking, counting] }), "idle-stop")).toBe(inMinutes(3));
        expect(await nextPromisedWake(promising({ holds: [asking] }), "idle-stop")).toBeUndefined();
    });

    it("a backlog's next batch and the night's agents wake a machine that sleeps, and hold no restart, being kept on file", async () => {
        const services = promising({ batchAt: inMinutes(50), findingsAt: inMinutes(30) });
        expect(await nextPromisedWake(services, "idle-stop")).toBe(inMinutes(30));
        expect(await nextPromisedWake(promising({ batchAt: inMinutes(50) }), "idle-stop")).toBe(inMinutes(50));
        expect(await nextPromisedWake(services, "restart")).toBeUndefined();
    });

    // Kept on file by the extension and promised again as it starts, so an update does not wait for it (promised-wakes.ts).
    it("work an extension promised is no work now and holds no restart, and a machine that sleeps is woken for it", async () => {
        const services = promising({});
        const promised = holdWork("acme.pipelines", "a CI run to re-run", inMinutes(40));
        try {
            expect(workingNow(services, "idle-stop")).toEqual([]);
            expect(workingNow(services, "restart")).toEqual([]);
            expect(await nextPromisedWake(services, "restart")).toBeUndefined();
            expect(await nextPromisedWake(services, "idle-stop")).toBe(inMinutes(40));
            expect(await quietProbes(services).nextWakeAt()).toBe(inMinutes(40));
        } finally {
            promised();
        }
        expect(await nextPromisedWake(services, "idle-stop")).toBeUndefined();
    });

    // Several real cron evaluations share one instant even if the runner pauses between readers. CI has exceeded
    // the unit budget here without an assertion failure; 120 s bounds a hang rather than measuring cron latency.
    it("a cron is included in both hosted and local alarms and the automatic update's restart", async () => {
        jest.useFakeTimers();
        jest.setSystemTime(new Date("2026-01-01T12:00:00Z"));
        const services = promising({ automations: [nightly("nightly")] });
        const cronAt = Date.parse("2026-01-02T03:00:00Z");
        expect(await nextPromisedWake(services, "restart")).toBe(cronAt);
        expect(await nextPromisedWake(services, "idle-stop")).toBe(cronAt);
        expect(await nextPromisedWake(services, "sleep")).toBe(cronAt);
        expect(await quietProbes(services).nextWakeAt()).toBe(cronAt);
    }, 120_000);

    it("arms the approved post's distant deadline before stopping an idle machine", async () => {
        jest.useFakeTimers();
        const at = Date.now() + 6 * 3_600_000;
        const services = promising({ approvals: [approved("post", at)] });
        const prepareSleep = jest.fn(async () => true);

        // The watchdog stops with the machine it stops, so a stop is one call however long the suite waits after it.
        let dispose = (): void => {};
        const stop = jest.fn(() => dispose());
        dispose = startIdleStop(
            { minutes: 5, logger },
            {
                connected: () => 0,
                terminalActivityAt: async () => 0,
                working: () => workingNow(services, "idle-stop").length,
                nextPromisedWakeAt: () => nextPromisedWakeAt(services),
                prepareSleep,
            },
            stop,
        );
        for (let minute = 0; minute < 7; minute += 1) {
            await advanceTimersByTimeAsync(60_000);
        }
        expect(stop).toHaveBeenCalledTimes(1);
        expect(prepareSleep).toHaveBeenCalledWith(at, 0);
        dispose();
    });
});

// Local only: a hosted idle-stop asks no such question (sleep/idle-stop.ts), since an always-on receiver would spend its
// month's hours in days.
test.each(["event", "listener"] as const)("an enabled %s receiver holds a local sandbox's sleep until disabled or expired", async (kind) => {
    const record = automationRecord("receiver", { trigger: kind === "event" ? { kind } : { kind, provider: "discord" } });
    const services = promising({ automations: [record] });
    expect(await continuousReception(services)).toBe(true);
    expect(await quietProbes(services).keepAwake()).toBe(true);
    await services.automations.setEnabled("receiver", false);
    expect(await continuousReception(services)).toBe(false);
    expect(await quietProbes(services).keepAwake()).toBe(false);
    await services.automations.upsert({ ...record, enabled: true, expiresAt: Date.now() - 1 });
    expect(await continuousReception(services)).toBe(false);
    expect(await quietProbes(services).keepAwake()).toBe(false);
});

describe("a listener whose messages may wait", () => {
    const mail = (id: string, minutes: number, provider = `mail-${id}`): AutomationRecord =>
        automationRecord(id, { trigger: { kind: "listener", provider, eventType: "mail", maxDelayMinutes: minutes } });

    it("lets a local sandbox sleep and sets the alarm for its next look, the shortest wait first", async () => {
        const services = promising({ automations: [mail("slow", 240), mail("quick", 30)] });
        expect(await continuousReception(services)).toBe(false);
        const before = Date.now();
        const at = await nextPromisedWake(services, "sleep");
        expect(at).toBeGreaterThanOrEqual(before + 30 * 60_000);
        expect(at).toBeLessThanOrEqual(Date.now() + 30 * 60_000);
        // No moment anybody was promised: an update restarts through it, and a hosted machine is not billed for it.
        expect(await nextPromisedWake(services, "restart")).toBeUndefined();
        expect(await nextPromisedWake(services, "idle-stop")).toBeUndefined();
    });

    it("promises nothing once switched off or expired", async () => {
        const off = { ...mail("off", 30), enabled: false };
        const expired = { ...mail("expired", 30), expiresAt: Date.now() - 1 };
        expect(await nextPromisedWake(promising({ automations: [off, expired] }), "sleep")).toBeUndefined();
    });

    it("still stays awake while another automation has to hear at once", async () => {
        const chat = automationRecord("chat", { trigger: { kind: "listener", provider: "discord" } });
        expect(await quietProbes(promising({ automations: [mail("mail", 30), chat] }), () => 3_600_000).keepAwake()).toBe(true);
    });

    it("holds a sandbox just woken until its gateway is up to look, but not for one that never comes", async () => {
        const services = promising({ automations: [mail("look", 30)] });
        expect(await quietProbes(services, () => 60_000).keepAwake()).toBe(true);
        expect(await quietProbes(services, () => 20 * 60_000).keepAwake()).toBe(false);
        setListenerStatus("mail-look", { connections: [] }, Date.now());
        expect(await quietProbes(services, () => 60_000).keepAwake()).toBe(false);
    });
});

// Nobody opens a runner: between its parent's turns it would read as unused, and a keeper that slept it had nothing to
// wake it (platform-presence.ts, A RUNNER IS NEVER QUIET).
test("a runner is kept awake whatever its settings say, and an ordinary sandbox is not", async () => {
    expect(await quietProbes(promising({ runner: true })).keepAwake()).toBe(true);
    expect(await quietProbes(promising({})).keepAwake()).toBe(false);
});

// Whoever sits at the computer has Steam in front of them and no editor open: the sandbox stopped under it (2026-12-29).
test("an app on the computer's own screen holds both sleeps for as long as it is open", async () => {
    let open = true;
    const services = unstubbed<Services>("services", {
        ...promising({}),
        processes: unstubbed<Services["processes"]>("services.processes", { serverKeys: () => [] }),
        panelUpstreamOf: async () => ({ state: "stopped" }),
    });
    const { appsInUse } = quietProbes(services, undefined, async () => open);
    let now = NOW;
    const watch = startQuietWatch(quietProbesOf({ appsInUse }), { logger, now: () => now });
    try {
        await watch.check();
        now += 24 * 3_600_000;
        await watch.check();
        expect(watch.read()).toEqual({ personAt: now, activeAt: now, workedAt: 0 });
        // Quit, it is quiet from the next look on, not from when anybody was last at an editor.
        open = false;
        now += 60_000;
        await watch.check();
        expect(watch.read()).toMatchObject({ quietSince: now, unattendedSince: now });
    } finally {
        watch.stop();
    }
});

// What the sleep socket answers the keeper with is a check run after its question, so it reads each change to a booking.
test("a fresh check reads booked messages as they are added, re-timed or cancelled, alongside automations", async () => {
    const services = promising({ automations: [once("later", inMinutes(90))] });
    await services.agents.init();
    await beginTurn(services.conversations, { conversationId: "booked", isolated: true, prompt: "first", profile: PROFILE }, NOW);
    await services.conversations.send("booked", { kind: "settle" }, NOW).settled;
    const watch = startQuietWatch(quietProbesOf({ nextWakeAt: quietProbes(services).nextWakeAt }), { logger, now: () => NOW });
    try {
        await watch.check();
        expect(watch.read().nextWakeAt).toBe(inMinutes(90));
        await services.conversations.send("booked", { kind: "queue-scheduled", booking: { until: inMinutes(60) }, item: {
            id: "m1", voice: "person", queuedAt: NOW, turn: { conversationId: "booked", prompt: "later" },
        } }, NOW).settled;
        await watch.check();
        expect(watch.read().nextWakeAt).toBe(inMinutes(60));
        await services.conversations.send("booked", { kind: "queue-rescheduled", booking: { until: inMinutes(30) }, ids: ["m1"] }, NOW).settled;
        await watch.check();
        expect(watch.read().nextWakeAt).toBe(inMinutes(30));
        await services.conversations.send("booked", { kind: "queue-taken", ids: ["m1"] }, NOW).settled;
        await watch.check();
        expect(watch.read().nextWakeAt).toBe(inMinutes(90));
    } finally {
        watch.stop();
    }
});
