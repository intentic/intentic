import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentOrigin, AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { UTC } from "@intentic/sandbox-contract/time/zone";
import { WORKSPACE_ROOT_EXCLUDE_ENV } from "@intentic/sandbox-contract/policy/shell/workspace-root-exclude";
import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync, SETTLES, waitFor } from "@intentic/testing/bun";
import { type JournalEntry, sqliteTurnJournal } from "../store/journals/turn-journal.js";
import { conversationsDbPath, openConversationsDb } from "../store/conversations-db.js";
import type { PersistedAgent } from "../conversations/registry/agents-store.js";
import type { Services } from "../composition.js";
import type { Audience } from "../push/push-audience.js";
import type { Guardrails } from "@intentic/sandbox-contract/schemas/guardrails";
import { guardrailsAt } from "../guardrails/guardrails.testing.js";
import { automationConfig, automationRecord } from "../harness/route-stores.testing.js";
import { fileHeldWakesStore } from "./held-wakes-store.js";
import { interruptedFiresInFlight } from "./fire-resume.js";
import { recoverKinds } from "../seams/restart/in-flight.testing.js";
import { restartResume } from "../agent/run/turn/recovery/restart-resume-policy.js";
import { fileThreadSessionsStore } from "../sessions/thread-sessions.js";
import { fileScheduleCoverageStore } from "./schedule-coverage.js";
import { readWorkspaceFile } from "../workspace/files/workspace-files.js";
import { nextDueAfter } from "./schedule-zone.js";
import { type AutomationRecord, fileAutomationsStore } from "./automations-store.js";
import { automationIdle, fireAutomation, THREADS_AT_ONCE } from "./fire/automation-fire.js";
import { createAutomationsScheduler, heldWakeQuiet, LAND_QUIET_CAP_MS, LAND_QUIET_MS, nextOneTimeWakeAt } from "./scheduler.js";
import type { FireOptions, TurnStream } from "./fire/fire-options.js";
import type { TurnStarter } from "../seams/turn-starter.js";
import { conversationEntry } from "../conversations/registry/agents-store.testing.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { createDomainEvents } from "../seams/domain-events.js";
import { liveRunOf } from "../conversations/actor/conversation-holdings.js";
import { drivenBy } from "../seams/turn-starter.testing.js";
import { opt } from "../opt.js";

// Touches automations/heldWakes/activity/turnJournal/workspace/logger/sandboxSettings, plus liveSessionIds and registry
// entries (mutated in place); the journal is real, since its in-flight entry is asserted on.
const fakeServices = (
    root: string,
    // As settings.json holds it, parsed as the store parses it: a key from before a release is dropped there too.
    settings: unknown = {},
    live: string[] = [],
    registry: readonly PersistedAgent[] = [],
    // Where the image's extensions are baked; none unless a test bakes one.
    extensionsDir = "",
    // The owner's guardrails (a stranger's floor is `outside.strangers`): Comfort unless a test sets its own.
    guardrails: Partial<Guardrails> = {},
): Services => {
    const services: Services = unstubbed<Services>("services", {
        agents: unstubbed<Services["agents"]>("agents", {
            ids: () => registry.map((entry) => entry.id),
            entry: (id) => registry.find((entry) => entry.id === id),
        }),
        conversations: unstubbed<Services["conversations"]>("conversations", {
            // Real actors under a wake's detached run (turn-runs.ts): the archived check, and the run it holds while live.
            ...memoryFleet().conversations,
            liveSessionIds: () => live,
            // A conversation on record keeps the session its last turn reported, as the registry does.
            sessionIdOf: (id) => registry.find((entry) => entry.id === id)?.sessionId,
        }),
        automations: fileAutomationsStore(join(root, "automations.json"), join(root, "automation-runs.json")),
        // Guard defaults off from `{}`, the production default, unless a test opts in.
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", {
            get: async () => SandboxSettingsSchema.parse(settings),
            // Heard by a started scheduler, whose zone the settings carry; nothing here saves them.
            onSet: () => () => undefined,
        }),
        guardrails: guardrailsAt(guardrails),
        heldWakes: fileHeldWakesStore(join(root, "history")),
        // The automation inboxes (durable/inbox-store.ts) live beside the holds.
        // No extension installed unless a test bakes one: a listener wake's admission floor reads its declaration off the
        // inventory (wake-source.ts).
        config: unstubbed<Services["config"]>("config", { historyRoot: join(root, "history"), extensionsDir }),
        files: unstubbed<Services["files"]>("files", { read: readWorkspaceFile }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [] }),
        scheduleCoverage: fileScheduleCoverageStore(join(root, "automation-schedule.json")),
        turnJournal: sqliteTurnJournal(openConversationsDb(conversationsDbPath(root))),
        activity: { append: async () => {}, list: async () => [] },
        transcripts: unstubbed<Services["transcripts"]>("transcripts", { read: async () => [], append: async () => {} }),
        // No device subscribed, which is what a workspace that has never granted push reports.
        pushSender: unstubbed<Services["pushSender"]>("pushSender", { notifyIfAway: async () => ({ delivered: 0, failed: 0 }) }),
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        logger: unstubbed<Services["logger"]>("logger", { error: () => {}, warn: () => {}, info: () => {} }),
        // Heard by nobody: what reacts to a wake's settled run is composition's to subscribe.
        events: createDomainEvents(() => {}),
    });
    return services;
};

// A fake wake that records complete turn identities; `events` lets a test surface an agent error.
const fakeWake = (prompts: string[], events: AgentEvent[] = [{ kind: "done" }], turns: AgentTurn[] = []): TurnStarter["stream"] =>
    async function* (input) {
        prompts.push(input.prompt);
        turns.push(input);
        yield* events;
    };

// One conversation as the registry holds it, with only what the sessions gate reads chosen: when it was
// opened, by whom (an origin, or a fire's `a-` name), and whether a turn ever ran in it.
const conversation = (id: string, createdAt: number, opened: { readonly origin?: AgentOrigin; readonly turns?: number } = {}): PersistedAgent =>
    conversationEntry({
        id,
        identity: opened.origin === undefined ? {} : { origin: opened.origin },
        social: { title: { text: id, source: "derived" }, reactions: [] },
        totals: { costUsd: 0, inputTokens: 0, outputTokens: 0, turns: opened.turns ?? 1, toolUses: 0, subagents: 0 },
        createdAt,
        updatedAt: createdAt,
    });

const gatedNightly = (id: string): Automation => automationConfig(id, { trigger: { kind: "schedule", cron: "* * * * *", afterSessions: 30 } });

const DAY = 86_400_000;

// Ticking 61s past construction guarantees an every-minute cron has exactly one occurrence in the window.
const pastDue = (): number => Date.now() + 61_000;

test("a due cron wakes the agent once and records a completed run", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("inbox"));
    const prompts: string[] = [];
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake(prompts)));
    await scheduler.tick(pastDue());
    await waitFor(async () => expect((await services.automations.get("inbox"))?.runs).toHaveLength(1), SETTLES);
    expect(prompts).toEqual(["wake:inbox"]);
    expect((await services.automations.get("inbox"))?.runs[0]?.outcome).toBe("completed");
});

// A window opening a wake's conversation mid-turn attaches to the run its conversation holds; a wake that streamed its
// turn outside one left the chat on skeletons until the record was written at the end (2026-10-20, a-mkt-x-engage).
test("a wake's turn is a live run its conversation holds, so a window opened mid-turn has rows to draw", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("engage"));
    const { wake, started, release } = heldPerConversation();
    const fired = fireAutomation(drivenBy(services, wake), await saved(services, "engage"));
    await waitFor(() => expect(started).toHaveLength(1), SETTLES);
    const conversationId = started[0] ?? "";

    const live = liveRunOf(services.conversations, conversationId);
    expect(live).toMatchObject({ done: false, id: expect.any(String) });
    expect(JSON.stringify(live?.rows)).toContain("wake:engage");

    release(conversationId);
    await fired;
    expect(liveRunOf(services.conversations, conversationId)).toBeUndefined();
    expect((await services.automations.get("engage"))?.runs[0]).toMatchObject({ outcome: "completed", conversationId });
});

test("a failing guard skips the wake and records why; a passing guard wakes", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("guarded", { guard: "echo nothing new; exit 1" }));
    const prompts: string[] = [];
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake(prompts)));
    await scheduler.tick(pastDue());
    await waitFor(async () => expect((await services.automations.get("guarded"))?.runs).toHaveLength(1), SETTLES);
    const skipped = (await services.automations.get("guarded"))?.runs[0];
    expect(skipped?.outcome).toBe("skipped");
    expect(skipped?.detail).toBe("nothing new");
    expect(prompts).toEqual([]);

    // Editing the guard keeps run history; the next due tick wakes and prepends a completed run.
    await automationIdle("guarded");
    await services.automations.upsert(automationConfig("guarded", { guard: "true" }));
    await scheduler.tick(pastDue() + 61_000);
    await waitFor(async () => expect((await services.automations.get("guarded"))?.runs).toHaveLength(2), SETTLES);
    expect((await services.automations.get("guarded"))?.runs[0]?.outcome).toBe("completed");
    expect(prompts).toEqual(["wake:guarded"]);
});

test("guards receive the reserved workspace-root directory to prune", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("scoped", { guard: `test "$${WORKSPACE_ROOT_EXCLUDE_ENV}" = "refs"` }));
    const prompts: string[] = [];
    await fireAutomation(drivenBy(services, fakeWake(prompts)), (await services.automations.get("scoped")) as AutomationRecord);
    expect((await services.automations.get("scoped"))?.runs[0]?.outcome).toBe("completed");
    expect(prompts).toEqual(["wake:scoped"]);
});

// One-time wakes. The whole promise of one is that it lands, so what the poll window does to a cron — drop whatever
// came due while nothing was running — must not happen here, and the switch-off is what keeps "lands" from becoming
// "lands every thirty seconds for ever".

const inMinutes = (minutes: number): number => Date.now() + minutes * 60_000;

test("a started scheduler fires a moment on the moment, its first pass arming it, with no interval beside it", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    // Real filesystem work may take arbitrarily long on a busy runner; only the scheduler's clock is advanced.
    jest.useFakeTimers();
    // The pass the start asks for runs a settle after it and sets the timer for 2.9 s; nothing else ever wakes it.
    const at = Date.now() + 2_900;
    const prompts: string[] = [];
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake(prompts)));
    try {
        await services.automations.upsert(automationConfig("standup", { trigger: { kind: "once", at } }));
        scheduler.start();
        await advanceTimersByTimeAsync(2_000);
        // Wait for the pass's file reads and writes to finish arming the due timer, the only timer it keeps.
        await waitFor(() => expect(jest.getTimerCount()).toBe(1), SETTLES);
        await advanceTimersByTimeAsync(899);
        expect(prompts).toEqual([]);
        await advanceTimersByTimeAsync(1);
        await waitFor(() => expect(prompts).toEqual(["wake:standup"]), SETTLES);
        expect(Date.now()).toBe(at);
        await automationIdle("standup");
        await advanceTimersByTimeAsync(1_100);
        await scheduler.tick();
        expect(prompts).toEqual(["wake:standup"]);
    } finally {
        scheduler.stop();
        jest.useRealTimers();
    }
});

// A save is a nudge (boot-schedulers.ts): the pass it runs arms the new moment, which used to wait for the next poll to be
// seen at all. There is no poll now, so only the save can arm it (2026-10-20, 2026-12-07).
test("a wake saved after the start fires on its moment, armed by the save", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    jest.useFakeTimers();
    const prompts: string[] = [];
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake(prompts)));
    scheduler.start();
    const unhear = services.automations.onSaved(scheduler.nudge);
    try {
        // The start's own pass finds nothing due and arms nothing.
        await advanceTimersByTimeAsync(100);
        await waitFor(() => expect(jest.getTimerCount()).toBe(0), SETTLES);
        const at = Date.now() + 1_500;
        await services.automations.upsert(automationConfig("soon", { trigger: { kind: "once", at } }));
        await advanceTimersByTimeAsync(100);
        await waitFor(() => expect(jest.getTimerCount()).toBe(1), SETTLES);
        await advanceTimersByTimeAsync(1_399);
        expect(prompts).toEqual([]);
        await advanceTimersByTimeAsync(1);
        await waitFor(() => expect(prompts).toEqual(["wake:soon"]), SETTLES);
        expect(Date.now()).toBe(at);
        await automationIdle("soon");
    } finally {
        unhear();
        scheduler.stop();
        jest.useRealTimers();
    }
});

test("an end date switches the automation off at its moment, with nothing but its own timer to wake the pass", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    jest.useFakeTimers();
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake([])));
    try {
        const expiresAt = Date.now() + 1_500;
        await services.automations.upsert(automationConfig("listener", { trigger: { kind: "event" }, expiresAt }));
        scheduler.start();
        await advanceTimersByTimeAsync(100);
        await waitFor(() => expect(jest.getTimerCount()).toBe(1), SETTLES);
        expect((await services.automations.get("listener"))?.enabled).toBe(true);
        await advanceTimersByTimeAsync(1_400);
        await waitFor(async () => expect((await services.automations.get("listener"))?.enabled).toBe(false), SETTLES);
        await waitFor(() => expect(jest.getTimerCount()).toBe(0), SETTLES);
    } finally {
        scheduler.stop();
        jest.useRealTimers();
    }
});

test("the soonest moment a clock drives is a cron's next run or a one-time wake still ahead, and nothing else", () => {
    const after = Date.UTC(2026, 9, 18, 2, 30);
    const nightly = automationRecord("nightly", { trigger: { kind: "schedule", cron: "0 3 * * *" } });
    const dentist = automationRecord("dentist", { trigger: { kind: "once", at: Date.UTC(2026, 9, 18, 2, 45) } });
    const past = automationRecord("past", { trigger: { kind: "once", at: after - 60_000 } });
    const off = automationRecord("off", { enabled: false, trigger: { kind: "once", at: after + 60_000 } });
    const broken = automationRecord("broken", { trigger: { kind: "schedule", cron: "not a cron" } });
    expect(nextDueAfter([nightly], after, UTC)).toBe(Date.UTC(2026, 9, 18, 3, 0));
    expect(nextDueAfter([nightly, dentist], after, UTC)).toBe(Date.UTC(2026, 9, 18, 2, 45));
    expect(nextDueAfter([past, off, broken], after, UTC)).toBeUndefined();
    expect(nextDueAfter([], after, UTC)).toBeUndefined();
});

test("a one-time wake fires when its moment arrives and switches itself off, so no later poll repeats it", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    const at = inMinutes(1);
    await services.automations.upsert(automationConfig("dentist", { trigger: { kind: "once", at } }));
    const prompts: string[] = [];
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake(prompts)));

    // Before the moment: nothing happens, and it stays armed.
    await scheduler.tick(at - 1_000);
    expect(prompts).toEqual([]);
    expect((await services.automations.get("dentist"))?.enabled).toBe(true);

    await scheduler.tick(at);
    await waitFor(async () => expect((await services.automations.get("dentist"))?.runs).toHaveLength(1), SETTLES);
    // On time, so nothing is appended under the prompt: the note below is only for a wake that ran late.
    expect(prompts).toEqual(["wake:dentist"]);
    expect((await services.automations.get("dentist"))?.enabled).toBe(false);

    // Its moment stays in the past for ever; every later poll has to leave it alone.
    await automationIdle("dentist");
    await scheduler.tick(at + 3 * 60_000);
    expect(prompts).toEqual(["wake:dentist"]);
    expect((await services.automations.get("dentist"))?.runs).toHaveLength(1);
});

test("a poll that comes round while the last one still runs joins it rather than reading the manifest again", async () => {
    const plain = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    const store = plain.automations;
    const at = inMinutes(1);
    await store.upsert(automationConfig("dentist", { trigger: { kind: "once", at } }));
    // Each pass reads the manifest once, so the reads count the passes that ran.
    let reads = 0;
    const services = unstubbed<Services>("services", {
        ...plain,
        automations: {
            ...store,
            list: async () => {
                reads += 1;
                return store.list();
            },
        },
    });
    const prompts: string[] = [];
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake(prompts)));
    await Promise.all([scheduler.tick(at), scheduler.tick(at + 30_000)]);
    expect(reads).toBe(1);
    await waitFor(async () => expect((await store.get("dentist"))?.runs).toHaveLength(1), SETTLES);
    await automationIdle("dentist");
    expect(prompts).toEqual(["wake:dentist"]);
    // Once the joined pass is over, the next poll runs a pass of its own.
    await scheduler.tick(at + 60_000);
    expect(reads).toBe(2);
});

test("an automation that throws leaves the rest of the poll to run", async () => {
    const plain = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    const store = plain.automations;
    const at = inMinutes(1);
    await store.upsert(automationConfig("broken", { trigger: { kind: "once", at } }));
    await store.upsert(automationConfig("dentist", { trigger: { kind: "once", at } }));
    // The first wake cannot be switched off, which is where a one-time wake's poll fails.
    const services = unstubbed<Services>("services", {
        ...plain,
        automations: {
            ...store,
            setEnabled: async (id, enabled) => {
                if (id === "broken") {
                    throw new Error("the manifest refused the write");
                }
                return store.setEnabled(id, enabled);
            },
        },
    });
    const prompts: string[] = [];
    await createAutomationsScheduler(drivenBy(services, fakeWake(prompts))).tick(at);
    await waitFor(async () => expect((await store.get("dentist"))?.runs).toHaveLength(1), SETTLES);
    await automationIdle("dentist");
    expect(prompts).toEqual(["wake:dentist"]);
    expect((await store.get("broken"))?.enabled).toBe(true);
});

test("a moment that passed while the sandbox was down still fires, and the wake is told how late it is", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    // Six hours ago: no poll window covers it, so it is the poll that fires it rather than the start's catch-up.
    const at = inMinutes(-360);
    await services.automations.upsert(automationConfig("dentist", { trigger: { kind: "once", at } }));
    const prompts: string[] = [];
    // Constructed now, so its first window opens long after the moment: the daemon has just come back up.
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake(prompts)));
    await scheduler.tick();
    await waitFor(async () => expect((await services.automations.get("dentist"))?.runs).toHaveLength(1), SETTLES);
    expect(prompts[0]).toContain("wake:dentist\n\n--- About this wake ---\n");
    expect(prompts[0]).toContain(`due at ${new Date(at).toISOString()}`);
    expect(prompts[0]).toContain("360 minutes late");
    expect((await services.automations.get("dentist"))?.enabled).toBe(false);
});

// A daily cron whose moment was `hoursAgo` ago, on UTC so the test reads no zone setting. Daily, so the poll windows a
// test ticks through never meet another occurrence. `due` is the minute it last came round, as an ISO instant: what the
// late note names. Both are read off one clock reading, so a minute turning over mid-test cannot set them apart.
const dailyAt = (hoursAgo: number): { trigger: Automation["trigger"]; due: string } => {
    const at = new Date(Date.now() - hoursAgo * 3_600_000);
    at.setUTCSeconds(0, 0);
    return { trigger: { kind: "schedule", cron: `${at.getUTCMinutes()} ${at.getUTCHours()} * * *`, tz: UTC }, due: at.toISOString() };
};

test("a cron that came due while the daemon was down fires once at start, coalesced and saying how late it is", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    const nightly = dailyAt(3);
    await services.automations.upsert(automationConfig("dreaming", { trigger: nightly.trigger }));
    // Last ran two and a bit days ago: two nightly moments (27h and 3h ago) fell while the machine was asleep.
    await services.automations.recordRun("dreaming", { at: Date.now() - 50 * 3_600_000, outcome: "completed" });
    const prompts: string[] = [];
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake(prompts)));
    scheduler.start();
    try {
        await waitFor(async () => expect((await services.automations.get("dreaming"))?.runs).toHaveLength(2), SETTLES);
    } finally {
        scheduler.stop();
    }
    // One catch-up for both missed nights, told about the latest of them.
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("wake:dreaming\n\n--- About this wake ---\n");
    expect(prompts[0]).toContain(`due at ${nightly.due}`);
    expect(prompts[0]).toContain("the sandbox was not running when its moment came");
    // The first poll after start has nothing left to fire: the catch-up accounted for it.
    await automationIdle("dreaming");
    await scheduler.tick(Date.now() + 1_000);
    expect(prompts).toHaveLength(1);
});

// Starts a scheduler, lets its catch-up settle, and stops it again: what one boot does before its first poll.
const boot = async (services: Services, prompts: string[]): Promise<ReturnType<typeof createAutomationsScheduler>> => {
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake(prompts)));
    scheduler.start();
    scheduler.stop();
    // The catch-up's last act is its coverage write, so a mark at the scheduler's own start says it has run.
    await waitFor(async () => expect(Object.keys(await services.scheduleCoverage.read())).not.toHaveLength(0), SETTLES);
    return scheduler;
};

test("a schedule that never ran and was never seen armed owes nothing at its first boot: it is armed from then", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    // Created by hand while the daemon was down, its moment three hours ago: from before anybody asked for it.
    const nightly = dailyAt(3);
    await services.automations.upsert(automationConfig("fresh", { trigger: nightly.trigger }));
    const prompts: string[] = [];
    const before = Date.now();
    await boot(services, prompts);
    const mark = (await services.scheduleCoverage.read())["fresh"];
    expect(mark?.off).toBeUndefined();
    expect(mark?.coveredUntil).toBeGreaterThanOrEqual(before);
    await automationIdle("fresh");
    expect(prompts).toEqual([]);
    expect((await services.automations.get("fresh"))?.runs).toEqual([]);

    // Armed, it is owed the moment it sleeps through next: the next boot, a day on, catches it up.
    await services.scheduleCoverage.mark({ fresh: { coveredUntil: Date.now() - 26 * 3_600_000 } });
    await boot(services, prompts);
    await waitFor(async () => expect((await services.automations.get("fresh"))?.runs).toHaveLength(1), SETTLES);
    expect(prompts[0]).toContain(`due at ${nightly.due}`);
});

test("a schedule seen switched off owes nothing for the time it was off, even switched back on while the daemon was down", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("paused", { trigger: dailyAt(3).trigger, enabled: false }));
    await services.automations.recordRun("paused", { at: Date.now() - 30 * DAY, outcome: "completed" });
    const prompts: string[] = [];
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake(prompts)));
    // A poll sees it off and says so.
    await scheduler.tick(Date.now() + 1_000);
    expect((await services.scheduleCoverage.read())["paused"]?.off).toBe(true);

    // Switched back on by hand while nothing ran: its month-old run is not a reason to fire.
    await services.automations.setEnabled("paused", true);
    await boot(services, prompts);
    await waitFor(async () => expect((await services.scheduleCoverage.read())["paused"]?.off).toBeUndefined(), SETTLES);
    expect(prompts).toEqual([]);
    expect((await services.automations.get("paused"))?.runs).toHaveLength(1);
});

test("a cron fired on a poll covers its clock up to that moment, so the next boot owes nothing for it", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    // Every minute, held for a person: the fire leaves no run, only a hold, and must still count as accounted for.
    await services.automations.upsert(automationConfig("held", { requireApproval: true }));
    const prompts: string[] = [];
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake(prompts)));
    const now = pastDue();
    await scheduler.tick(now);
    await waitFor(async () => expect(await services.heldWakes.list()).toHaveLength(1), SETTLES);
    const covered = (await services.scheduleCoverage.read())["held"]?.coveredUntil ?? 0;
    expect(covered).toBeLessThanOrEqual(now);
    expect(covered).toBeGreaterThan(now - 61_000);
    expect(covered % 60_000).toBe(0);
});

test("a retired one-time wake still releases from the countdown queue: it was switched off by the fire waiting there", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("dentist", { trigger: { kind: "once", at: inMinutes(-1) }, holdForSeconds: 1 }));
    const prompts: string[] = [];
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake(prompts)));
    await scheduler.tick();
    await waitFor(async () => expect(await services.heldWakes.list()).toHaveLength(1), SETTLES);
    // Switched off as it fired, with the hold as the only thing left of that fire: reading the switch as the owner's
    // answer here would drop the reminder on the floor.
    expect((await services.automations.get("dentist"))?.enabled).toBe(false);
    expect(prompts).toEqual([]);

    await scheduler.tick(Date.now() + 2_000);
    await waitFor(async () => expect((await services.automations.get("dentist"))?.runs).toHaveLength(1), SETTLES);
    expect(prompts).toHaveLength(1);
    expect(await services.heldWakes.list()).toEqual([]);
});

test("the watchdog is told the soonest one-time wake and nothing else, since only that one cannot come round again", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    expect(await nextOneTimeWakeAt(services)).toBe(0);

    const later = inMinutes(90);
    const sooner = inMinutes(20);
    await services.automations.upsert(automationConfig("dentist", { trigger: { kind: "once", at: later } }));
    // A webhook waits on nobody's clock, so it can never be a reason to keep a machine awake.
    await services.automations.upsert(automationConfig("hook", { trigger: { kind: "event" } }));
    // Neither can a cron, however soon: the stock config's fires every minute, and a machine held awake for it would
    // bill all month to keep a chore punctual. A moment it sleeps through fires once when the daemon next starts.
    await services.automations.upsert(automationConfig("poll"));
    expect(await nextOneTimeWakeAt(services)).toBe(later);

    // Two one-time wakes: the soonest is the one worth staying up for.
    await services.automations.upsert(automationConfig("standup", { trigger: { kind: "once", at: sooner } }));
    expect(await nextOneTimeWakeAt(services)).toBe(sooner);

    // Switched off is off, which is also how a spent one stops holding the machine awake.
    await services.automations.setEnabled("standup", false);
    expect(await nextOneTimeWakeAt(services)).toBe(later);
    await services.automations.setEnabled("dentist", false);
    expect(await nextOneTimeWakeAt(services)).toBe(0);
});

// Sessions gate (afterSessions): the one pre-wake check computed from the daemon's own registry, not a guard. Pins what
// counts, what's excluded, where "last time" is read from, and what the allowed wake is told.

test("a schedule gated on sessions skips short of the bar and says how far off it is; at the bar it wakes with the sessions under its prompt", async () => {
    const registry = Array.from({ length: 29 }, (_, index) => conversation(`swift-otter-${index}`, DAY + index));
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")), {}, [], registry);
    await services.automations.upsert(gatedNightly("dream"));
    const prompts: string[] = [];
    const fire = async (): Promise<void> => {
        await fireAutomation(drivenBy(services, fakeWake(prompts)), (await services.automations.get("dream")) as AutomationRecord);
    };

    await fire();
    expect((await services.automations.get("dream"))?.runs[0]).toMatchObject({ outcome: "skipped", detail: "29 of 30 sessions since the last wake" });
    expect(prompts).toEqual([]);

    registry.push(conversation("swift-otter-29", DAY + 29));
    await fire();
    expect((await services.automations.get("dream"))?.runs[0]?.outcome).toBe("completed");
    expect(prompts[0]).toMatch(
        /^wake:dream\n\n--- Sessions since the last wake ---\n30 sessions and this automation has never woken an agent before\. Newest first:\nswift-otter-29 · swift-otter-29 · 1970-01-02T00:00:00\.029Z · 1 turns · 0 tool uses · \$0\.00\n/,
    );
    // The brief, a blank line, the heading, the count line, then one line per session.
    expect(prompts[0]?.split("\n")).toHaveLength(4 + 30);
});

test("last time is the conversation the last fire opened, and the fleet's own wakes and unturned conversations never count", async () => {
    const dreamedAt = 100 * DAY;
    const after = (index: number): number => dreamedAt + DAY + index;
    const registry = [
        conversation("a-dream-mabc", dreamedAt),
        // Id merely begins with "dream"'s: its own nights, not counted as dream's.
        conversation("a-dream-2-mabd", dreamedAt - 2 * DAY),
        // Predates the last wake: already reviewed, never counted again regardless of skips.
        ...Array.from({ length: 40 }, (_, index) => conversation(`old-session-${index}`, dreamedAt - DAY + index)),
        ...Array.from({ length: 5 }, (_, index) => conversation(`new-session-${index}`, after(index))),
        // Everything an automation opened (an `a-` mint or an origin), plus one abandoned before its first turn ran.
        ...Array.from({ length: 40 }, (_, index) => conversation(`a-visitor-chat-${index}`, after(index))),
        ...Array.from({ length: 40 }, (_, index) =>
            conversation(`visitor-${index}`, after(index), { origin: { automationId: "visitor-chat", provider: "webchat" } }),
        ),
        ...Array.from({ length: 40 }, (_, index) => conversation(`abandoned-${index}`, after(index), { turns: 0 })),
    ];
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")), {}, [], registry);
    await services.automations.upsert(gatedNightly("dream"));
    await services.automations.upsert(gatedNightly("dream-2"));
    const prompts: string[] = [];

    await fireAutomation(drivenBy(services, fakeWake(prompts)), (await services.automations.get("dream")) as AutomationRecord);
    expect((await services.automations.get("dream"))?.runs[0]).toMatchObject({ outcome: "skipped", detail: "5 of 30 sessions since the last wake" });

    // dream-2 measures from its own last wake, two days earlier, so both the old and new sessions count.
    await fireAutomation(drivenBy(services, fakeWake(prompts)), (await services.automations.get("dream-2")) as AutomationRecord);
    expect((await services.automations.get("dream-2"))?.runs[0]?.outcome).toBe("completed");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(
        `45 sessions since ${new Date(dreamedAt - 2 * DAY).toISOString()}, the last time this automation woke an agent. Newest first:\nnew-session-4 · `,
    );
});

test("a re-fire on the conversation a fire already minted is not measured against itself", async () => {
    // Simulates a re-fire on its own minted conversation, which must not measure zero sessions against itself.
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")), {}, [], [conversation("a-dream-mabc", DAY)]);
    await services.automations.upsert(gatedNightly("dream"));
    const prompts: string[] = [];
    await fireAutomation(drivenBy(services, fakeWake(prompts)), (await services.automations.get("dream")) as AutomationRecord, {
        conversationId: "a-dream-mabc",
        cleared: "approval",
        attempts: 1,
    });
    expect((await services.automations.get("dream"))?.runs[0]?.outcome).toBe("completed");
    expect(prompts).toEqual(["wake:dream"]);
});

test("event automations never tick; fireAutomation hands the payload to the guard and the prompt", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("hook", { trigger: { kind: "event" }, guard: `test "$AUTOMATION_PAYLOAD" = "ping"` }));
    await services.automations.upsert(automationConfig("sched"));
    const prompts: string[] = [];
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake(prompts)));
    await scheduler.tick(pastDue());
    await waitFor(async () => expect((await services.automations.get("sched"))?.runs).toHaveLength(1), SETTLES);
    expect((await services.automations.get("hook"))?.runs).toEqual([]);
    expect(prompts).toEqual(["wake:sched"]);

    // Guard passes only because the payload reached it; the prompt carries it too.
    const hook = (await services.automations.get("hook")) as AutomationRecord;
    await fireAutomation(drivenBy(services, fakeWake(prompts)), hook, { payload: "ping" });
    expect((await services.automations.get("hook"))?.runs[0]?.outcome).toBe("completed");
    expect(prompts[1]).toBe("wake:hook\n\n--- Event payload ---\nping");

    await fireAutomation(drivenBy(services, fakeWake(prompts)), hook, { payload: "pong" });
    expect((await services.automations.get("hook"))?.runs[0]?.outcome).toBe("skipped");
    expect(prompts).toHaveLength(2);
});

// The ladder's resolved rung (model, harness, effort, thinking) rides the wake whole, with no runRole behind it, since
// the automation's required ladder leaves nothing for a role to fill.
test("the automation's own ladder resolves onto the wake, tier and all, with no run role behind it", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(
        automationConfig("pinned", { models: [{ provider: "codex", model: "gpt-5-codex", harness: "claude-code", effort: "high", thinking: true }] }),
    );
    const inputs: AgentTurn[] = [];
    const capture: TurnStarter["stream"] = async function* (input) {
        inputs.push(input);
        yield { kind: "done" };
    };
    await fireAutomation(drivenBy(services, capture), (await services.automations.get("pinned")) as AutomationRecord);
    expect(inputs[0]).toMatchObject({
        prompt: "wake:pinned",
        agent: "codex",
        model: "gpt-5-codex",
        harness: "claude-code",
        effort: "high",
        thinking: true,
    });
    expect(inputs[0]?.runRole).toBeUndefined();
    expect(inputs.every((turn) => turn.conversationId !== undefined)).toBe(true);
    expect(inputs.every((turn) => turn.unattended === true)).toBe(true);
});

// (2026-12-20) An automation holding no list of its own runs on its job's rung of the model ladder (automation-rung.ts),
// as the Jobs page placed it, and its turn names the job so its spend is counted under it there.
test("a wake runs on its job's rung of the model ladder, tier and all, and names its job", async () => {
    const pin = { provider: "codex" as const, model: "gpt-5-codex", harness: "claude-code" as const, effort: "high" };
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")), {
        modelSetups: [{ id: "setup-1", name: "Codex", pins: [pin] }],
        roleSetups: { "automation-placed": "setup-1" },
    });
    const { models: _models, ...placed } = automationConfig("placed");
    await services.automations.upsert(placed);
    const inputs: AgentTurn[] = [];
    const capture: TurnStarter["stream"] = async function* (input) {
        inputs.push(input);
        yield { kind: "done" };
    };
    await fireAutomation(drivenBy(services, capture), (await services.automations.get("placed")) as AutomationRecord);
    expect(inputs[0]).toMatchObject({ agent: "codex", model: "gpt-5-codex", harness: "claude-code", effort: "high", job: "automation-placed" });
    expect(inputs[0]?.runRole).toBeUndefined();
});

// A fire held to a tool list runs only on a rung whose runtime checks every call against it (AgentCapabilities
// .toolAllowlist): grok on xAI's own Grok Build CLI cannot, the Claude Code loop running grok can.
test("a fire held to a tool list passes over rungs that cannot keep it, and records why when none can", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    const inputs: AgentTurn[] = [];
    const capture: TurnStarter["stream"] = async function* (input) {
        inputs.push(input);
        yield { kind: "done" };
    };
    await services.automations.upsert(
        automationConfig("listed", {
            allowedTools: ["Read"],
            models: [
                { provider: "grok", model: "grok-code-fast-1", harness: "vendor" },
                { provider: "grok", model: "grok-code-fast-1", harness: "claude-code" },
            ],
        }),
    );
    await fireAutomation(drivenBy(services, capture), (await services.automations.get("listed")) as AutomationRecord);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({ agent: "grok", harness: "claude-code", allowedTools: ["Read"] });

    await services.automations.upsert(automationConfig("unkept", { allowedTools: ["Read"], models: [{ provider: "grok", model: "grok-code-fast-1", harness: "vendor" }] }));
    await fireAutomation(drivenBy(services, capture), (await services.automations.get("unkept")) as AutomationRecord);
    expect(inputs).toHaveLength(1);
    expect((await services.automations.get("unkept"))?.runs[0]).toMatchObject({ outcome: "error", detail: expect.stringContaining("tool") });
});

test("outside and scheduled fires both open isolated conversations, and only provenance differs", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("support"));
    const inputs: AgentTurn[] = [];
    const capture: TurnStarter["stream"] = async function* (input) {
        inputs.push(input);
        yield { kind: "done" };
    };
    const record = (await services.automations.get("support")) as AutomationRecord;
    const origin = { automationId: "support", provider: "discord", channelId: "c1", author: "ada" };
    await fireAutomation(drivenBy(services, capture), record, { payload: "hi", origin, title: "ada: hi" });
    // A schedule fire of the same automation names only the automation as its origin, and still runs in its own worktree.
    await fireAutomation(drivenBy(services, capture), record);

    const surfaced = inputs[0] as AgentTurn;
    expect(surfaced.origin).toEqual(origin);
    expect(surfaced.isolated).toBe(true);
    expect(surfaced.title).toBe("ada: hi");
    // Conversation id becomes a branch name and worktree dir, and names its automation.
    expect(surfaced.conversationId).toMatch(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/);
    expect(surfaced.conversationId).toContain("support");
    const scheduled = inputs[1] as AgentTurn;
    expect(scheduled).toMatchObject({ prompt: "wake:support", conversationId: expect.any(String), isolated: true });
    // Named so the board can stack the automation's runs, with no channel, so nothing is ever said back anywhere.
    expect(scheduled.origin).toEqual({ automationId: "support", provider: "schedule" });
    expect(scheduled.title).toBeUndefined();

    // One conversation per fire: a repeated message opens a new agent, never a resumed one.
    await fireAutomation(drivenBy(services, capture), record, { payload: "again", origin, title: "ada: again" });
    expect((inputs[2] as AgentTurn).conversationId).not.toBe(surfaced.conversationId);
});

test("a held external wake snapshots its provenance, so approving it opens the same conversation", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("gated-chat", { requireApproval: true }));
    const record = (await services.automations.get("gated-chat")) as AutomationRecord;
    const origin = { automationId: "gated-chat", provider: "webchat", channelId: "v-7", author: "visitor" };
    await fireAutomation(drivenBy(services, fakeWake([])), record, { payload: "help", origin, title: "visitor: help" });
    const held = (await services.heldWakes.list())[0];
    expect(held).toMatchObject({ payload: "help", origin, title: "visitor: help" });
});

test(`a requireApproval automation holds the wake instead of running it; cleared: "both" runs it`, async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("gated", { requireApproval: true }));
    const prompts: string[] = [];
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake(prompts)));
    await scheduler.tick(pastDue());
    await waitFor(async () => expect(await services.heldWakes.list()).toHaveLength(1), SETTLES);
    expect(prompts).toEqual([]);
    expect((await services.automations.get("gated"))?.runs).toEqual([]);
    expect((await services.heldWakes.list())[0]?.automationId).toBe("gated");

    await automationIdle("gated");
    const record = (await services.automations.get("gated")) as AutomationRecord;
    await fireAutomation(drivenBy(services, fakeWake(prompts)), record, { cleared: "both" });
    expect(prompts).toEqual(["wake:gated"]);
    expect((await services.automations.get("gated"))?.runs[0]?.outcome).toBe("completed");
});

test("a holdForSeconds fire is held with a deadline, and the tick releases it once the countdown passes on a quiet fleet", async () => {
    const live: string[] = ["turn-1"];
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")), {}, live);
    await services.automations.upsert(automationConfig("fixer", { trigger: { kind: "event" }, holdForSeconds: 1 }));
    const prompts: string[] = [];
    const record = (await services.automations.get("fixer")) as AutomationRecord;
    await fireAutomation(drivenBy(services, fakeWake(prompts)), record, { payload: "checks broke" });
    const held = (await services.heldWakes.list())[0];
    expect(held?.automationId).toBe("fixer");
    expect(held?.payload).toBe("checks broke");
    expect(held?.autoRunAt).toBeGreaterThan(Date.now());
    expect(prompts).toEqual([]);

    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake(prompts)));
    // Before the deadline, the hold stays regardless of what the fleet is doing.
    await scheduler.tick(Date.now());
    expect(await services.heldWakes.list()).toHaveLength(1);
    // Past the deadline but the fleet is busy: the hold stays, since a countdown never starts work under someone.
    await scheduler.tick(Date.now() + 2_000);
    expect(await services.heldWakes.list()).toHaveLength(1);
    expect(prompts).toEqual([]);
    // Past the deadline and quiet: the wake runs once, with the held payload.
    live.length = 0;
    await scheduler.tick(Date.now() + 2_000);
    await waitFor(async () => expect((await services.automations.get("fixer"))?.runs).toHaveLength(1), SETTLES);
    expect(await services.heldWakes.list()).toEqual([]);
    expect(prompts).toEqual(["wake:fixer\n\n--- Event payload ---\nchecks broke"]);
});

test("a countdown hold another door released first is not run a second time", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("fixer", { trigger: { kind: "event" }, holdForSeconds: 1 }));
    const prompts: string[] = [];
    const record = (await services.automations.get("fixer")) as AutomationRecord;
    await fireAutomation(drivenBy(services, fakeWake(prompts)), record, { payload: "checks broke" });
    expect(await services.heldWakes.list()).toHaveLength(1);
    const store = services.heldWakes;
    // An approval takes the hold between this pass listing it and removing it.
    const raced = unstubbed<Services>("services", {
        ...services,
        heldWakes: {
            ...store,
            list: async () => {
                const listed = await store.list();
                await Promise.all(listed.map((held) => store.remove(held.id)));
                return listed;
            },
        },
    });

    await createAutomationsScheduler(drivenBy(raced, fakeWake(prompts))).tick(Date.now() + 2_000);
    await automationIdle("fixer");

    expect(prompts).toEqual([]);
    expect((await services.automations.get("fixer"))?.runs).toEqual([]);
});

test("cancelling is just removing the hold, and disabling the automation mid-countdown counts as the cancel", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("fixer", { trigger: { kind: "event" }, holdForSeconds: 1 }));
    const prompts: string[] = [];
    const record = (await services.automations.get("fixer")) as AutomationRecord;
    await fireAutomation(drivenBy(services, fakeWake(prompts)), record, { payload: "checks broke" });
    await services.automations.upsert(automationConfig("fixer", { trigger: { kind: "event" }, holdForSeconds: 1, enabled: false }));
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake(prompts)));
    await scheduler.tick(Date.now() + 2_000);
    await waitFor(async () => expect(await services.heldWakes.list()).toEqual([]), SETTLES);
    expect(prompts).toEqual([]);
});

test(`requireApproval wins over holdForSeconds: "ask me" never becomes "unless I'm slow"`, async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("gated-fixer", { trigger: { kind: "event" }, requireApproval: true, holdForSeconds: 1 }));
    const prompts: string[] = [];
    const record = (await services.automations.get("gated-fixer")) as AutomationRecord;
    await fireAutomation(drivenBy(services, fakeWake(prompts)), record);
    expect((await services.heldWakes.list())[0]?.autoRunAt).toBeUndefined();
    // No deadline: the scan never touches it, only the owner's click can run it.
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake(prompts)));
    await scheduler.tick(Date.now() + 60_000);
    expect(await services.heldWakes.list()).toHaveLength(1);
    expect(prompts).toEqual([]);
});

test("a streamed wake pipes text deltas to the sink, ends it, and tells the agent not to self-send", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("chat"));
    const prompts: string[] = [];
    const wake = fakeWake(prompts, [{ kind: "delta", text: "Hel" }, { kind: "delta", text: "lo" }, { kind: "done" }]);
    const chunks: string[] = [];
    const failures: string[] = [];
    let ended = false;
    const stream = {
        delta: (text: string) => chunks.push(text),
        failed: (reason: string) => failures.push(reason),
        end: () => {
            ended = true;
        },
    };
    const record = (await services.automations.get("chat")) as AutomationRecord;
    await fireAutomation(drivenBy(services, wake), record, { stream });
    expect(chunks).toEqual(["Hel", "lo"]);
    expect(ended).toBe(true);
    // A turn that answered sends nothing on the failure frame.
    expect(failures).toEqual([]);
    // Note precedes the automation's own prompt.
    expect(prompts[0]).toContain("delivered to the user live");
    expect(prompts[0]).toContain("wake:chat");
});

test("a wake that dies tells the sink why before closing it: an empty close reads as nothing to say", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("dead-air"));
    const wake = fakeWake([], [{ kind: "error", message: "no credits" }, { kind: "done" }]);
    const frames: string[] = [];
    const record = (await services.automations.get("dead-air")) as AutomationRecord;
    await fireAutomation(drivenBy(services, wake), record, {
        stream: {
            delta: (text) => frames.push(`delta:${text}`),
            failed: (reason) => frames.push(`failed:${reason}`),
            end: () => frames.push("end"),
        },
    });
    expect(frames).toEqual(["failed:no credits", "end"]);
});

test("disabled automations and not-yet-due crons never fire; agent errors land as error runs", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("off", { enabled: false }));
    await services.automations.upsert(automationConfig("later", { trigger: { kind: "schedule", cron: "0 0 1 1 *" } }));
    await services.automations.upsert(automationConfig("broken"));
    const prompts: string[] = [];
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake(prompts, [{ kind: "error", message: "no credits" }, { kind: "done" }])));
    await scheduler.tick(pastDue());
    await waitFor(async () => expect((await services.automations.get("broken"))?.runs).toHaveLength(1), SETTLES);
    expect((await services.automations.get("broken"))?.runs[0]).toMatchObject({ outcome: "error", detail: "no credits" });
    expect((await services.automations.get("off"))?.runs).toEqual([]);
    expect((await services.automations.get("later"))?.runs).toEqual([]);
    expect(prompts).toEqual(["wake:broken"]);
});

test("a wake journals itself while in flight and clears the entry when it settles", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("nightly", { trigger: { kind: "event" } }));
    const record = (await services.automations.get("nightly")) as AutomationRecord;
    // Observed from inside the wake, since the entry exists only for the window where the daemon could die.
    let inFlightEntry: unknown;
    const peeking: TurnStarter["stream"] = async function* () {
        inFlightEntry = (await services.turnJournal.list())[0];
        yield { kind: "done" };
    };
    const origin = { automationId: "nightly", provider: "webhook" };
    await fireAutomation(drivenBy(services, peeking), record, { payload: "ping", origin, title: "Webhook: nightly" });

    // Journal holds the trigger inputs, not the resolved turn, since a re-fire re-reads the automation's prompt.
    expect(inFlightEntry).toEqual({
        kind: "automation",
        automationId: "nightly",
        conversationId: expect.any(String),
        payload: "ping",
        origin,
        title: "Webhook: nightly",
        startedAt: expect.any(Number),
        attempts: 0,
        // Journalled at admission under its own key, then marked running once its check passed.
        id: expect.any(String),
        state: "running",
        minted: true,
        checked: true,
    });
    expect(await services.turnJournal.list()).toEqual([]);
});

test("a guard that skips never journals, and an error run still clears its entry", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("skipper", { guard: "exit 1" }));
    await services.automations.upsert(automationConfig("failer"));
    const journalled: number[] = [];
    const peeking: TurnStarter["stream"] = async function* () {
        journalled.push((await services.turnJournal.list()).length);
        yield { kind: "error", message: "no credits" };
        yield { kind: "done" };
    };
    await fireAutomation(drivenBy(services, peeking), (await services.automations.get("skipper")) as AutomationRecord);
    expect(journalled).toEqual([]);
    expect(await services.turnJournal.list()).toEqual([]);

    await fireAutomation(drivenBy(services, peeking), (await services.automations.get("failer")) as AutomationRecord);
    expect(journalled).toEqual([1]);
    expect(await services.turnJournal.list()).toEqual([]);
    expect((await services.automations.get("failer"))?.runs[0]?.outcome).toBe("error");
});

test("the journal entry carries no stream note, so a re-fire sends its own reply", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("chat-note"));
    const record = (await services.automations.get("chat-note")) as AutomationRecord;
    let entryPayload: string | undefined = "unset";
    const peeking: TurnStarter["stream"] = async function* () {
        const entry = (await services.turnJournal.list())[0];
        entryPayload = entry?.kind === "automation" ? entry.payload : undefined;
        yield { kind: "done" };
    };
    await fireAutomation(drivenBy(services, peeking), record, { stream: { delta: () => {}, failed: () => {}, end: () => {} } });
    expect(entryPayload).toBeUndefined();
});

test(`cleared: "approval" skips the approval gate but still runs the guard: the answer a test-fire wants`, async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("gated-hand", { requireApproval: true }));
    const prompts: string[] = [];
    const record = (await services.automations.get("gated-hand")) as AutomationRecord;
    await fireAutomation(drivenBy(services, fakeWake(prompts)), record, { cleared: "approval" });
    expect(prompts).toEqual(["wake:gated-hand"]);
    expect(await services.heldWakes.list()).toEqual([]);

    // The guard is NOT skipped: "skipped by guard" is the most useful thing a by-hand fire can report.
    await services.automations.upsert(automationConfig("gated-guard", { requireApproval: true, guard: "echo not today; exit 1" }));
    const guarded = (await services.automations.get("gated-guard")) as AutomationRecord;
    await fireAutomation(drivenBy(services, fakeWake(prompts)), guarded, { cleared: "approval" });
    expect(prompts).toEqual(["wake:gated-hand"]);
    expect((await services.automations.get("gated-guard"))?.runs[0]).toMatchObject({ outcome: "skipped", detail: "not today" });
});

test("a run record carries the stable conversation even when the provider mints no runtime session", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("traced"));
    await services.automations.upsert(automationConfig("sessionless"));
    const withSession = fakeWake([], [{ kind: "session", sessionId: "sess-42" }, { kind: "done" }]);
    await fireAutomation(drivenBy(services, withSession), (await services.automations.get("traced")) as AutomationRecord);
    const traced = (await services.automations.get("traced"))?.runs[0];
    // Bun's asymmetric object matchers can replace fields in the cached ledger entry that the next run writes back.
    expect(traced?.outcome).toBe("completed");
    expect(traced?.conversationId).toStartWith("a-traced-");
    expect(traced?.conversationId).not.toBe("sess-42");

    await fireAutomation(drivenBy(services, fakeWake([])), (await services.automations.get("sessionless")) as AutomationRecord);
    const sessionless = (await services.automations.get("sessionless"))?.runs[0];
    expect(sessionless?.outcome).toBe("completed");
    expect(sessionless?.conversationId).toStartWith("a-sessionless-");
});

// Spin-loop guard: a job failing every time is disabled at the configured streak, rather than spending a turn every
// tick forever. Its run history, including what earned the quarantine, stays on the row.
const failing: TurnStarter["stream"] = async function* () {
    yield { kind: "error", message: "no credits" };
    yield { kind: "done" };
};

const fireUntil = async (services: Services, id: string, times: number): Promise<void> => {
    for (let i = 0; i < times; i += 1) {
        const record = await services.automations.get(id);
        if (record !== undefined) {
            await fireAutomation(drivenBy(services, failing), record);
        }
    }
};

test("an automation that keeps failing is disabled at the configured streak", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")), { automationFailureLimit: 2 });
    await services.automations.upsert(automationConfig("spinner"));
    await fireUntil(services, "spinner", 1);
    expect((await services.automations.get("spinner"))?.enabled).toBe(true);
    await fireUntil(services, "spinner", 1);
    const quarantined = await services.automations.get("spinner");
    expect(quarantined?.enabled).toBe(false);
    expect(quarantined?.runs.filter((run) => run.outcome === "error")).toHaveLength(2);
});

// The switch-off is the one failure of a recurring chore anybody is told of: once, to whoever made it, with how often it
// failed and what it said last; and it stays marked as the sandbox's own until somebody switches it back on.
test("the sandbox's switch-off is told once to whoever made it, and marked until it is switched back on", async () => {
    const told: { readonly notification: PushNotification; readonly to: Audience }[] = [];
    const services = unstubbed<Services>("services", {
        ...fakeServices(mkdtempSync(join(tmpdir(), "sched-")), { automationFailureLimit: 2 }),
        pushSender: unstubbed<Services["pushSender"]>("pushSender", {
            notifyIfAway: async (notification, to) => {
                told.push({ notification, to });
                return { delivered: 1, failed: 0 };
            },
        }),
    });
    await services.automations.upsert(automationConfig("spinner", { createdBy: "ada@example.com" }));
    await fireUntil(services, "spinner", 1);
    expect(told).toEqual([]);
    await fireUntil(services, "spinner", 1);
    expect(told).toEqual([
        {
            notification: {
                title: "Automation spinner switched off",
                body: "It failed 2 times in a row. Last error: no credits",
                url: expect.any(String),
                tag: "automation-spinner",
            },
            to: { kind: "people", emails: ["ada@example.com"] },
        },
    ]);
    const quarantined = await services.automations.get("spinner");
    expect(quarantined?.enabled).toBe(false);
    expect(quarantined?.quarantined).toEqual({ at: expect.any(Number), failures: 2 });
    // Run by hand while off, and failing again: it was already off, so nobody is told twice.
    await fireUntil(services, "spinner", 1);
    expect(told).toHaveLength(1);
    expect(await services.automations.setEnabled("spinner", true)).toBe("changed");
    expect(Object.keys((await services.automations.get("spinner")) ?? {})).not.toContain("quarantined");
});

test("the guard is off by default: a job may fail forever until the owner asks for it", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("stubborn"));
    await fireUntil(services, "stubborn", 5);
    expect((await services.automations.get("stubborn"))?.enabled).toBe(true);
});

test("a successful run resets the streak", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")), { automationFailureLimit: 2 });
    await services.automations.upsert(automationConfig("flaky"));
    await fireUntil(services, "flaky", 1);
    await fireAutomation(drivenBy(services, fakeWake([])), (await services.automations.get("flaky")) as AutomationRecord);
    await fireUntil(services, "flaky", 1);
    expect((await services.automations.get("flaky"))?.enabled).toBe(true);
});

test("an admission-floor hold parks a wake whose automation asked for nothing, and it never auto-runs", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")), { admission: { schedule: "hold" } });
    await services.automations.upsert(automationConfig("plain"));
    const prompts: string[] = [];
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake(prompts)));
    await scheduler.tick(pastDue());
    await waitFor(async () => expect(await services.heldWakes.list()).toHaveLength(1), SETTLES);
    expect((await services.heldWakes.list())[0]?.autoRunAt).toBeUndefined();
    expect(prompts).toEqual([]);

    await automationIdle("plain");
    const record = (await services.automations.get("plain")) as AutomationRecord;
    await fireAutomation(drivenBy(services, fakeWake(prompts)), record, { cleared: "both" });
    expect(prompts).toEqual(["wake:plain"]);
});

test("an admission-floor deny refuses the wake and says so on the run record", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")), { admission: { schedule: "deny" } });
    await services.automations.upsert(automationConfig("refused"));
    const prompts: string[] = [];
    const record = (await services.automations.get("refused")) as AutomationRecord;
    await fireAutomation(drivenBy(services, fakeWake(prompts)), record);
    expect(prompts).toEqual([]);
    expect(await services.heldWakes.list()).toEqual([]);
    const run = (await services.automations.get("refused"))?.runs[0];
    expect(run?.outcome).toBe("skipped");
    expect(run?.detail).toContain("admission policy");
});

test("a deny refuses even an approved replay: approve-then-tighten does not execute", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")), { admission: { schedule: "deny" } });
    await services.automations.upsert(automationConfig("revoked"));
    const prompts: string[] = [];
    const record = (await services.automations.get("revoked")) as AutomationRecord;
    await fireAutomation(drivenBy(services, fakeWake(prompts)), record, { cleared: "both" });
    expect(prompts).toEqual([]);
    expect((await services.automations.get("revoked"))?.runs[0]?.outcome).toBe("skipped");
});

// The Visitor chat as an installed extension declares it: a `webchat` listener reached by `strangers: "visitor"`. Written
// here since 2026-12-14, when the extension left this repository (the workspace's extensions/visitor-chat).
const VISITOR_CHAT_MANIFEST = {
    publisher: "intentic",
    name: "visitor-chat",
    version: "1.0.0",
    engines: { intentic: "^2.54.0" },
    contributes: {
        listener: {
            provider: "webchat",
            strangers: "visitor",
            events: [{ type: "message", label: "Messages" }],
            automation: {
                label: "Visitor chat",
                channel: { label: "Visitor thread (optional)", placeholder: "every visitor" },
                starterPrompt: "A website visitor just wrote to you through the chat widget on your site.",
            },
        },
    },
};
const bakedVisitorChat = async (): Promise<string> => {
    const baked = mkdtempSync(join(tmpdir(), "sched-baked-"));
    await mkdir(join(baked, "visitor-chat"), { recursive: true });
    await writeFile(join(baked, "visitor-chat", "intentic-extension.json"), JSON.stringify(VISITOR_CHAT_MANIFEST));
    return baked;
};

test("the website visitor's floor keys off the Visitor chat's declared source: a listener rule does not reach it, nor vice versa", async () => {
    const baked = await bakedVisitorChat();
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")), { admission: { listener: "hold" } }, [], [], baked);
    await services.automations.upsert(
        automationConfig("door", { trigger: { kind: "listener", provider: "webchat", allowedOrigins: ["https://a.example"] } }),
    );
    const prompts: string[] = [];
    const record = (await services.automations.get("door")) as AutomationRecord;
    // Visitor payload rides sealed in the outside-content envelope, same id on both ends.
    await fireAutomation(drivenBy(services, fakeWake(prompts)), record, { payload: "hi" });
    expect(prompts[0]).toMatch(
        /^wake:door\n\n--- Event payload ---\n<untrusted-content source="webchat" id="([0-9a-f]{16})">\nhi\n<\/untrusted-content id="\1">$/,
    );

    const heldServices = fakeServices(mkdtempSync(join(tmpdir(), "sched-")), {}, [], [], baked, { useCases: { "outside.strangers": "ask" } });
    await heldServices.automations.upsert(
        automationConfig("door", { trigger: { kind: "listener", provider: "webchat", allowedOrigins: ["https://a.example"] } }),
    );
    const heldPrompts: string[] = [];
    const heldRecord = (await heldServices.automations.get("door")) as AutomationRecord;
    await fireAutomation(drivenBy(heldServices, fakeWake(heldPrompts)), heldRecord, { payload: "hi" });
    expect(heldPrompts).toEqual([]);
    expect((await heldServices.heldWakes.list())[0]?.automationId).toBe("door");
});

// A stranger's floor is the owner's guardrail for `outside.strangers` (docs/architecture/guardrails.md): Comfort lets the
// visitor in, Secure holds them for a person, never refuses them. settings.json's `admission.webchat`, which an agent can
// write, is no longer read in either direction.
test("a website visitor's wake follows the owner's guardrail, never settings.json's admission.webchat", async () => {
    const baked = await bakedVisitorChat();
    const door = automationConfig("door", { trigger: { kind: "listener", provider: "webchat", allowedOrigins: ["https://a.example"] } });
    const fired = async (settings: unknown, guardrails: Partial<Guardrails>) => {
        const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")), settings, [], [], baked, guardrails);
        await services.automations.upsert(door);
        const prompts: string[] = [];
        const record = await services.automations.get("door");
        if (record === undefined) {
            throw new Error("the door automation was not saved");
        }
        await fireAutomation(drivenBy(services, fakeWake(prompts)), record, { payload: "hi" });
        return { prompts, held: await services.heldWakes.list(), run: (await services.automations.get("door"))?.runs[0] };
    };
    const comfort = await fired({ admission: { webchat: "deny" } }, {});
    expect(comfort.prompts).toHaveLength(1);
    const secure = await fired({ admission: { webchat: "allow" } }, { posture: "secure" });
    expect(secure.prompts).toEqual([]);
    expect(secure.held[0]?.automationId).toBe("door");
    const never = await fired({}, { useCases: { "outside.strangers": "never" } });
    expect(never.prompts).toEqual([]);
    expect(never.held).toEqual([]);
    expect(never.run?.detail).toBe("webchat sessions are refused by the owner's guardrails");
});

// Wake that blocks until released, so a second fire can arrive mid-run; `started` resolves once the wake is actually
// running, which a test must await before firing again.
const gatedWake = (prompts: string[]): { wake: TurnStarter["stream"]; started: Promise<void>; release: () => void } => {
    const started = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    return {
        started: started.promise,
        release: held.resolve,
        async *wake(input) {
            prompts.push(input.prompt);
            started.resolve();
            await held.promise;
            yield { kind: "done" };
        },
    };
};

test("a fire meeting a running one is dropped by default, and the sink is told why rather than left silent", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("busy"));
    const prompts: string[] = [];
    const { wake, started, release } = gatedWake(prompts);
    const record = (await services.automations.get("busy")) as AutomationRecord;
    const first = fireAutomation(drivenBy(services, wake), record, { payload: "one" });
    await started;

    const failures: string[] = [];
    const ends: number[] = [];
    const stream = { delta: () => {}, failed: (reason: string) => void failures.push(reason), end: () => void ends.push(1) };
    expect(await fireAutomation(drivenBy(services, wake), record, { payload: "two", stream })).toEqual({});
    expect(failures).toEqual(["this automation is already running, so the message was not picked up"]);
    expect(ends).toHaveLength(1);
    release();
    await first;
    expect(prompts).toHaveLength(1);
});

test(`overlap: "queue" makes an inbound message wait its turn instead of being lost`, async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("busy"));
    const prompts: string[] = [];
    const { wake, started, release } = gatedWake(prompts);
    const record = (await services.automations.get("busy")) as AutomationRecord;
    const first = fireAutomation(drivenBy(services, wake), record, { payload: "one" });
    await started;

    const failures: string[] = [];
    const queued = fireAutomation(drivenBy(services, fakeWake(prompts)), record, {
        payload: "two",
        overlap: "queue",
        stream: { delta: () => {}, failed: (reason: string) => void failures.push(reason), end: () => {} },
    });
    // Still only the first turn: the queued fire hasn't jumped ahead.
    expect(prompts).toHaveLength(1);
    release();
    await first;
    await queued;
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("two");
    expect(failures).toEqual([]);
    // Both fires reached a turn, so both appear in the run history.
    expect((await services.automations.get("busy"))?.runs).toHaveLength(2);
});

test("the queue survives a run that fails: the next fire still gets its turn", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("busy"));
    const prompts: string[] = [];
    const record = (await services.automations.get("busy")) as AutomationRecord;
    const started = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    // oxlint-disable-next-line require-yield -- TurnStarter["stream"] is a generator contract; this fixture exists to throw before it ever yields.
    const throwingWake: TurnStarter["stream"] = async function* (input) {
        prompts.push(input.prompt);
        started.resolve();
        await held.promise;
        throw new Error("wake exploded");
    };
    const first = fireAutomation(drivenBy(services, throwingWake), record, { payload: "one" });
    await started.promise;
    const queued = fireAutomation(drivenBy(services, fakeWake(prompts)), record, { payload: "two", overlap: "queue" });
    held.resolve();
    await first;
    await queued;
    expect(prompts).toHaveLength(2);
});

// A repair of the main tree is starved by lands, never by turns working in their own worktrees; anything else still waits
// for nobody to be mid-turn.
test("a held repair waits out lands rather than live turns, and a land stream cannot hold it past its cap", () => {
    const due = 1_000_000;
    const busyFleet = { lastLand: due - LAND_QUIET_MS - 1, liveTurns: 7, autoRunAt: due };
    expect(heldWakeQuiet("workspace", due, busyFleet)).toBe(true);
    expect(heldWakeQuiet("workspace", due, { ...busyFleet, lastLand: due - 1 })).toBe(false);
    expect(heldWakeQuiet("workspace", due + LAND_QUIET_CAP_MS, { ...busyFleet, lastLand: due + LAND_QUIET_CAP_MS - 1 })).toBe(true);
    expect(heldWakeQuiet("schedule", due, busyFleet)).toBe(false);
    expect(heldWakeQuiet("schedule", due, { ...busyFleet, liveTurns: 0 })).toBe(true);
});

// The automation as stored, failing the test outright when the upsert before it did not land.
const saved = async (services: Services, id: string): Promise<AutomationRecord> => {
    const record = await services.automations.get(id);
    if (record === undefined) {
        throw new Error(`${id} was not saved`);
    }
    return record;
};

// Schedules never carried the automation's allowlist; runFire now reads it off the record for every door.
test("a schedule fire carries the automation's allowedTools into the turn, read off the record as it is now", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("narrowed", { allowedTools: ["Read"] }));
    const turns: AgentTurn[] = [];
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake([], [{ kind: "done" }], turns)));
    await scheduler.tick(pastDue());
    await waitFor(() => expect(turns).toHaveLength(1), SETTLES);
    expect(turns[0]?.allowedTools).toEqual(["Read"]);
    // Seeing the input only means the detached schedule fire started; finish it before the next fire can be admitted.
    await automationIdle("narrowed", services);

    // A record captured before the owner narrowed it further still fires on the narrower list.
    const stale = await saved(services, "narrowed");
    await services.automations.upsert(automationConfig("narrowed", { allowedTools: ["Grep"] }));
    await fireAutomation(drivenBy(services, fakeWake([], [{ kind: "done" }], turns)), stale);
    expect(turns[1]?.allowedTools).toEqual(["Grep"]);
});

// Off unless the automation says so (2026-12-01): a flagged wake holds for a person like any turn. Read off the record as it
// is now, so an owner who switches it off is obeyed by a fire captured before.
test("a fire lets a safety stop move it onto another model only while the automation says so", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("falls-back", { safeguardFallback: true }));
    const turns: AgentTurn[] = [];
    const scheduler = createAutomationsScheduler(drivenBy(services, fakeWake([], [{ kind: "done" }], turns)));
    await scheduler.tick(pastDue());
    await waitFor(() => expect(turns).toHaveLength(1), SETTLES);
    expect(turns[0]?.safeguardFallback).toBe(true);
    await automationIdle("falls-back", services);

    const stale = await saved(services, "falls-back");
    await services.automations.upsert(automationConfig("falls-back", {}));
    await fireAutomation(drivenBy(services, fakeWake([], [{ kind: "done" }], turns)), stale);
    expect(turns[1]?.safeguardFallback).toBeUndefined();
});

// A restart's re-fire used to come back without the sender's lane, thread and session: a stranger a sender rule put on
// a narrow role came back wearing the automation's own, on a conversation its thread no longer knew.
test("a journalled fire keeps its lane, thread and session, and the re-fire restores them and settles the thread", async () => {
    const root = mkdtempSync(join(tmpdir(), "sched-"));
    const services = fakeServices(root, { autoResumeOnRestart: true });
    const threads = fileThreadSessionsStore(join(root, "thread-sessions.json"), () => false);
    const withThreads: Services = { ...services, threadSessions: threads, logger: unstubbed<Services["logger"]>("logger", { error: () => {}, warn: () => {}, info: () => {} }) };
    await services.automations.upsert(automationConfig("front-door", { trigger: { kind: "event" } }));
    const record = await saved(services, "front-door");
    const thread = "discord:front-door:c1:guest";
    // Opened as a listener opens it, so the thread exists for the fire to settle.
    await threads.open(thread, () => "a-front-door-1", 60_000, Date.now());
    let entry: JournalEntry | undefined;
    const dies: TurnStarter["stream"] = async function* () {
        entry = (await services.turnJournal.list())[0];
        yield { kind: "done" };
    };
    await fireAutomation(drivenBy(withThreads, dies), record, {
        payload: "hi",
        conversationId: "a-front-door-1",
        sessionId: "sess-1",
        thread,
        lane: { actsAs: "guest", requireApproval: false },
    });
    expect(entry).toMatchObject({ lane: { actsAs: "guest", requireApproval: false }, thread, sessionId: "sess-1" });

    // The daemon died mid-fire: the row is back in the journal as the dead process left it.
    if (entry?.kind !== "automation") {
        throw new Error("the fire journalled nothing");
    }
    await services.turnJournal.recordFire(entry);
    const turns: AgentTurn[] = [];
    const resumedWake: TurnStarter["stream"] = async function* (input) {
        turns.push(input);
        yield { kind: "session", sessionId: "sess-2" };
        yield { kind: "done" };
    };
    await recoverKinds(drivenBy(withThreads, resumedWake), [interruptedFiresInFlight], restartResume({ ownerAsked: false, storm: false, autoResumeOnRestart: true }));
    await waitFor(() => expect(turns).toHaveLength(1), SETTLES);
    expect(turns[0]).toMatchObject({ conversationId: "a-front-door-1", sessionId: "sess-1", actsAs: "guest" });
    await waitFor(async () => expect((await threads.get(thread, 60_000, Date.now()))?.sessionId).toBe("sess-2"), SETTLES);
});

// A thread's session is a hint the thread kept after its last message; the session decision is the conversation's own
// (routing.ts), judged on the rung this fire resolves to, so a ladder that moved to another provider opens a fresh session
// seeded from the record rather than naming one the new provider does not hold.
const threadedFire = async (rung: { readonly provider: "claude" | "codex"; readonly model: string }, entry: PersistedAgent): Promise<AgentTurn> => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")), {}, [], [entry]);
    await services.automations.upsert(automationConfig("front-door", { trigger: { kind: "event" }, models: [rung] }));
    const turns: AgentTurn[] = [];
    await fireAutomation(drivenBy(services, fakeWake([], [{ kind: "done" }], turns)), await saved(services, "front-door"), {
        payload: "hi",
        conversationId: entry.id,
        sessionId: "sess-thread",
    });
    const [turn] = turns;
    if (turn === undefined) {
        throw new Error("the fire ran no turn");
    }
    return turn;
};

const onCodex = (overrides: Partial<PersistedAgent> = {}): PersistedAgent =>
    conversationEntry({ id: "a-front-door-1", profile: { provider: "codex", harness: "native" }, sessionId: "sess-codex", ...overrides });

test("a thread resumes the conversation's own session when the fire runs on the provider that minted it", async () => {
    const turn = await threadedFire({ provider: "codex", model: "gpt-5.6" }, onCodex());
    expect([turn.agent, turn.sessionId]).toEqual(["codex", "sess-codex"]);
});

test("a thread whose ladder moved to another provider opens a fresh session, not the old one's", async () => {
    const turn = await threadedFire({ provider: "claude", model: "claude-sonnet-4-6" }, onCodex());
    expect([turn.agent, turn.sessionId]).toEqual(["claude", undefined]);
});

test("a thread resumes on the account that served it, and a pin naming another account opens a fresh session", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")), {}, [], [onCodex({ profile: { provider: "codex", harness: "native", account: "work" } })]);
    const turns: AgentTurn[] = [];
    for (const account of ["work", "personal"]) {
        await services.automations.upsert(automationConfig("front-door", { trigger: { kind: "event" }, models: [{ provider: "codex", model: "gpt-5.6" }], account }));
        await fireAutomation(drivenBy(services, fakeWake([], [{ kind: "done" }], turns)), await saved(services, "front-door"), {
            payload: "hi",
            conversationId: "a-front-door-1",
            sessionId: "sess-thread",
        });
    }
    expect(turns.map((turn) => [turn.account, turn.sessionId])).toEqual([
        ["work", "sess-codex"],
        ["personal", undefined],
    ]);
});

test("a conversation not on record yet takes the session its thread names", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(automationConfig("front-door", { trigger: { kind: "event" } }));
    const turns: AgentTurn[] = [];
    await fireAutomation(drivenBy(services, fakeWake([], [{ kind: "done" }], turns)), await saved(services, "front-door"), {
        payload: "hi",
        conversationId: "a-front-door-2",
        sessionId: "sess-thread",
    });
    expect(turns[0]?.sessionId).toBe("sess-thread");
});

// Threads of one team-chat automation: each provider thread is a conversation of its own, worked on side by side with
// the automation's other threads up to `THREADS_AT_ONCE`, while anything no thread owns still runs alone.

const teamChat = (id: string): Automation => automationConfig(id, { trigger: { kind: "listener", provider: "discord" } });

// A fire for a message in provider thread `thread` of channel c1, as a listener sends it through fireOnThread: the
// thread's key, the conversation it opened, and an origin naming the thread.
const inThread = (automationId: string, thread: string, extra: Partial<FireOptions> = {}): FireOptions => ({
    payload: `message in ${thread}`,
    conversationId: `a-${automationId}-${thread}`,
    thread: `discord:${automationId}:c1/${thread}`,
    origin: { automationId, provider: "discord", channelId: "c1", threadId: thread, author: "alice" },
    overlap: "queue",
    ...extra,
});

// A wake that holds each conversation's turn open until the test lets that conversation go, so a test can see which
// turns are running at once. `started` lists conversations in the order their turns began.
interface HeldTurns {
    readonly wake: TurnStarter["stream"];
    readonly started: string[];
    readonly release: (conversationId: string) => void;
}

const heldPerConversation = (): HeldTurns => {
    const started: string[] = [];
    const gates = new Map<string, PromiseWithResolvers<void>>();
    const gateOf = (conversationId: string): PromiseWithResolvers<void> => {
        const gate = gates.get(conversationId) ?? Promise.withResolvers<void>();
        gates.set(conversationId, gate);
        return gate;
    };
    return {
        started,
        // Lets the running turn go; the next turn on the conversation waits on a fresh gate.
        release: (conversationId) => {
            gateOf(conversationId).resolve();
            gates.delete(conversationId);
        },
        async *wake(input) {
            const conversationId = input.conversationId ?? "";
            const gate = gateOf(conversationId);
            started.push(conversationId);
            await gate.promise;
            yield { kind: "done" };
        },
    };
};

// A reply sink that keeps what it heard, in order.
const hearing = (heard: string[]): TurnStream => ({
    delta: () => {},
    failed: (reason) => void heard.push(`failed:${reason}`),
    queued: () => void heard.push("queued"),
    end: () => void heard.push("end"),
});

const conversationsInJournal = async (services: Services): Promise<string[]> =>
    (await services.turnJournal.list()).flatMap((entry) => (entry.kind === "automation" ? [entry.conversationId] : [])).toSorted();

test("two threads of one team-chat automation are worked on side by side, each journalled under its own conversation", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(teamChat("team"));
    const record = await saved(services, "team");
    const { wake, started, release } = heldPerConversation();
    const heard: string[] = [];
    const first = fireAutomation(drivenBy(services, wake), record, inThread("team", "t1"));
    const second = fireAutomation(drivenBy(services, wake), record, inThread("team", "t2", { stream: hearing(heard) }));

    // Both turns began while neither had ended, and the second thread was never told to wait.
    await waitFor(() => expect(started.toSorted()).toEqual(["a-team-t1", "a-team-t2"]), SETTLES);
    expect(heard).not.toContain("queued");
    expect(await conversationsInJournal(services)).toEqual(["a-team-t1", "a-team-t2"]);

    // One settling takes only its own entry off the journal.
    release("a-team-t1");
    await first;
    expect(await conversationsInJournal(services)).toEqual(["a-team-t2"]);
    release("a-team-t2");
    await second;
    expect(await conversationsInJournal(services)).toEqual([]);
    expect((await saved(services, "team")).runs.map((run) => run.outcome)).toEqual(["completed", "completed"]);
});

test("a thread beyond THREADS_AT_ONCE is told it is queued, and starts once one of the others ends", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(teamChat("busy-channel"));
    const record = await saved(services, "busy-channel");
    const { wake, started, release } = heldPerConversation();
    const heard: string[] = [];
    const threads = Array.from({ length: THREADS_AT_ONCE + 1 }, (_, index) => `t${index + 1}`);
    const last = threads.at(-1) ?? "";
    const fires = threads.map((thread) =>
        fireAutomation(drivenBy(services, wake), record, inThread("busy-channel", thread, thread === last ? { stream: hearing(heard) } : {})),
    );
    // The last is told it queues as soon as every slot is held, which can be before any holder's turn has begun.
    await waitFor(() => {
        expect(heard).toEqual(["queued"]);
        expect(started.toSorted()).toEqual(threads.slice(0, -1).map((thread) => `a-busy-channel-${thread}`).toSorted());
    }, SETTLES);

    release("a-busy-channel-t2");
    await waitFor(() => expect(started).toContain(`a-busy-channel-${last}`), SETTLES);
    expect(started).toHaveLength(THREADS_AT_ONCE + 1);
    for (const thread of threads) {
        release(`a-busy-channel-${thread}`);
    }
    await Promise.all(fires);
    expect(heard).toEqual(["queued", "end"]);
});

test("fires on one thread still take turns: a queued one waits for the running one, a dropping one is dropped", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(teamChat("one-thread"));
    const record = await saved(services, "one-thread");
    const { wake, started, release } = heldPerConversation();
    const first = fireAutomation(drivenBy(services, wake), record, inThread("one-thread", "t1"));
    await waitFor(() => expect(started).toEqual(["a-one-thread-t1"]), SETTLES);

    const heard: string[] = [];
    const queued = fireAutomation(drivenBy(services, wake), record, inThread("one-thread", "t1", { payload: "and another thing", stream: hearing(heard) }));
    expect(heard).toEqual(["queued"]);
    const dropped: string[] = [];
    expect(await fireAutomation(drivenBy(services, wake), record, inThread("one-thread", "t1", { overlap: "drop", stream: hearing(dropped) }))).toEqual({});
    expect(dropped).toEqual(["failed:this automation is already running, so the message was not picked up", "end"]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(started).toHaveLength(1);

    release("a-one-thread-t1");
    await first;
    await waitFor(() => expect(started).toEqual(["a-one-thread-t1", "a-one-thread-t1"]), SETTLES);
    release("a-one-thread-t1");
    await queued;
});

test("a fire no thread owns still runs alone: it waits for every thread, and a thread after it waits for it", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "sched-")));
    await services.automations.upsert(teamChat("mixed"));
    const record = await saved(services, "mixed");
    const { wake, started, release } = heldPerConversation();
    const threaded = fireAutomation(drivenBy(services, wake), record, inThread("mixed", "t1"));
    await waitFor(() => expect(started).toEqual(["a-mixed-t1"]), SETTLES);

    // By default a fire no thread owns is not wanted twice, so it is dropped as overlapping, as before threads shared.
    const dropped: string[] = [];
    expect(await fireAutomation(drivenBy(services, wake), record, { payload: "nightly", stream: hearing(dropped) })).toEqual({});
    expect(dropped[0]).toBe("failed:this automation is already running, so the message was not picked up");

    // A channel-level message names a thread key but no provider thread, so it queues behind the running thread.
    const channelHeard: string[] = [];
    const channel = fireAutomation(drivenBy(services, wake), record, {
        ...inThread("mixed", "t1"),
        conversationId: "a-mixed-channel",
        thread: "discord:mixed:c1",
        origin: { automationId: "mixed", provider: "discord", channelId: "c1", author: "bob" },
        stream: hearing(channelHeard),
    });
    expect(channelHeard).toEqual(["queued"]);
    // A thread admitted after it waits for it, slots free or not.
    const laterHeard: string[] = [];
    const later = fireAutomation(drivenBy(services, wake), record, inThread("mixed", "t2", { stream: hearing(laterHeard) }));
    expect(laterHeard).toEqual(["queued"]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(started).toEqual(["a-mixed-t1"]);

    release("a-mixed-t1");
    await threaded;
    await waitFor(() => expect(started).toEqual(["a-mixed-t1", "a-mixed-channel"]), SETTLES);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(started).toHaveLength(2);
    release("a-mixed-channel");
    await channel;
    await waitFor(() => expect(started).toEqual(["a-mixed-t1", "a-mixed-channel", "a-mixed-t2"]), SETTLES);
    release("a-mixed-t2");
    await later;
});

test("the boot pass re-fires every interrupted thread of an automation on its own conversation, side by side again", async () => {
    const root = mkdtempSync(join(tmpdir(), "sched-"));
    const services = fakeServices(root, { autoResumeOnRestart: true });
    const withThreads: Services = {
        ...services,
        threadSessions: fileThreadSessionsStore(join(root, "thread-sessions.json"), () => false),
        logger: unstubbed<Services["logger"]>("logger", { error: () => {}, warn: () => {}, info: () => {} }),
    };
    await services.automations.upsert(teamChat("resumed"));
    // What a daemon that died with two threads in flight leaves: one row per conversation.
    for (const thread of ["t1", "t2"]) {
        const fire = inThread("resumed", thread);
        await services.turnJournal.recordFire({
            kind: "automation",
            automationId: "resumed",
            conversationId: fire.conversationId ?? "",
            startedAt: Date.now(),
            attempts: 0,
            ...opt("payload", fire.payload),
            ...opt("origin", fire.origin),
            ...opt("thread", fire.thread),
        });
    }
    expect(await conversationsInJournal(services)).toEqual(["a-resumed-t1", "a-resumed-t2"]);

    const { wake, started, release } = heldPerConversation();
    await recoverKinds(drivenBy(withThreads, wake), [interruptedFiresInFlight], restartResume({ ownerAsked: false, storm: false, autoResumeOnRestart: true }));
    await waitFor(() => expect(started.toSorted()).toEqual(["a-resumed-t1", "a-resumed-t2"]), SETTLES);

    release("a-resumed-t1");
    release("a-resumed-t2");
    // Idle means every thread's fire has settled, not just one of them.
    await automationIdle("resumed");
    expect(await conversationsInJournal(services)).toEqual([]);
    expect((await saved(services, "resumed")).runs.map((run) => run.outcome).toSorted()).toEqual(["completed", "completed", "interrupted", "interrupted"]);
});
