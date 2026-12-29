import { mkdtempSync } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import type { AgentOrigin, AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import { UTC } from "@intentic/sandbox-contract/time/zone";
import { WORKSPACE_ROOT_EXCLUDE_ENV } from "@intentic/sandbox-contract/policy/shell/workspace-root-exclude";
import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync, SETTLES, waitFor } from "@intentic/testing/bun";
import type { JournalEntry } from "../store/journals/turn-journal.js";
import type { PersistedAgent } from "../conversations/registry/agents-store.js";
import type { Services } from "../composition.js";
import { automationRecord } from "../harness/route-stores.testing.js";
import { interruptedFiresInFlight } from "./fire-resume.js";
import { recoverKinds } from "../seams/restart/in-flight.testing.js";
import { restartResume } from "../agent/run/turn/recovery/restart-resume-policy.js";
import { nextDueAfter } from "./schedule-zone.js";
import { automationIdle, fireAutomation, THREADS_AT_ONCE } from "./fire/automation-fire.js";
import { createAutomationsScheduler, nextOneTimeWakeAt } from "./scheduler.js";
import type { FireOptions, TurnStream } from "./fire/fire-options.js";
import type { TurnStarter } from "../seams/turn-starter.js";
import { conversationEntry, isolatedAgent } from "../conversations/registry/agents-store.testing.js";
import { liveRunOf, turnComing } from "../conversations/actor/conversation-holdings.js";
import { beginTurn } from "../conversations/actor/conversation-actors.testing.js";
import { drivenBy } from "../seams/turn-starter.testing.js";
import { opt } from "../opt.js";
import { answering, automationDaemon, heldTurns, recordingPushes } from "./automation-daemon.testing.js";

const DAY = 86_400_000;
const MINUTE = 60_000;

const inMinutes = (minutes: number): number => Date.now() + minutes * MINUTE;

// Ticking 61s past construction guarantees an every-minute cron has exactly one occurrence in the window.
const pastDue = (): number => Date.now() + 61_000;

const failing = answering([], [{ kind: "error", message: "no credits" }, { kind: "done" }]);

// A reply sink that keeps what it heard, in order.
const hearing = (heard: string[]): TurnStream => ({
    delta: (text) => void heard.push(`delta:${text}`),
    failed: (reason) => void heard.push(`failed:${reason}`),
    queued: () => void heard.push("queued"),
    end: () => void heard.push("end"),
});

const OVERLAPPING = "failed:this automation is already running, so the message was not picked up";

test("a due cron wakes the agent once; a disabled one, one not due yet and one no clock drives never do", async () => {
    const daemon = automationDaemon();
    await daemon.save("inbox");
    await daemon.save("off", { enabled: false });
    await daemon.save("later", { trigger: { kind: "schedule", cron: "0 0 1 1 *" } });
    await daemon.save("hook", { trigger: { kind: "event" } });
    await createAutomationsScheduler(daemon.services).tick(pastDue());
    expect(await daemon.lastRun("inbox")).toMatchObject({ outcome: "completed" });
    expect(daemon.prompts()).toEqual(["wake:inbox"]);
});

// A window opening a wake's conversation mid-turn attaches to the run its conversation holds; a wake that streamed its
// turn outside one left the chat on skeletons until the record was written at the end (2026-10-20, a-mkt-x-engage).
test("a wake's turn is a live run its conversation holds, so a window opened mid-turn has rows to draw", async () => {
    const daemon = automationDaemon();
    await daemon.save("engage");
    const { wake, turns, releaseAll } = heldTurns();
    const fired = daemon.fire("engage", {}, wake);
    await waitFor(() => expect(turns).toHaveLength(1), SETTLES);
    const conversationId = turns[0]?.conversationId ?? "";

    const live = liveRunOf(daemon.services.conversations, conversationId);
    expect(live).toMatchObject({ done: false, id: expect.any(String) });
    expect(JSON.stringify(live?.rows)).toContain("wake:engage");

    releaseAll();
    await fired;
    expect(liveRunOf(daemon.services.conversations, conversationId)).toBeUndefined();
    expect(await daemon.lastRun("engage")).toMatchObject({ outcome: "completed", conversationId });
});

test("a guard reads the payload and the directory to skip, and one that fails skips the wake with what it said", async () => {
    const daemon = automationDaemon();
    await daemon.save("hook", {
        trigger: { kind: "event" },
        guard: `test "$AUTOMATION_PAYLOAD" = "ping" && test "$${WORKSPACE_ROOT_EXCLUDE_ENV}" = "refs" || { echo nothing new; exit 1; }`,
    });
    await daemon.fire("hook", { payload: "pong" });
    expect(await daemon.lastRun("hook")).toMatchObject({ outcome: "skipped", detail: "nothing new" });
    expect(daemon.turns).toEqual([]);

    await daemon.fire("hook", { payload: "ping" });
    expect(await daemon.lastRun("hook")).toMatchObject({ outcome: "completed" });
    expect(daemon.prompts()).toEqual(["wake:hook\n\n--- Event payload ---\nping"]);
});

// One-time wakes. The whole promise of one is that it lands, so what the poll window does to a cron — drop whatever
// came due while nothing was running — must not happen here, and the switch-off is what keeps "lands" from becoming
// "lands every thirty seconds for ever".

// Runs a started scheduler on a fake clock; only the clock is faked, so what a pass reads and writes is waited for.
const onFakeClock = async (body: (daemon: ReturnType<typeof automationDaemon>, start: () => void) => Promise<void>): Promise<void> => {
    jest.useFakeTimers();
    const daemon = automationDaemon();
    const scheduler = createAutomationsScheduler(daemon.services);
    const unhear = daemon.services.automations.onSaved(scheduler.nudge);
    try {
        await body(daemon, scheduler.start);
    } finally {
        unhear();
        scheduler.stop();
        jest.useRealTimers();
    }
};

// Advances to just before `at`, where nothing may have happened, then onto it. The one timer a pass leaves must be armed.
const armedFor = async (at: number, before: () => void): Promise<void> => {
    await waitFor(() => expect(jest.getTimerCount()).toBe(1), SETTLES);
    await advanceTimersByTimeAsync(at - Date.now() - 1);
    before();
    await advanceTimersByTimeAsync(1);
};

// A save is a nudge (2026-10-20, 2026-12-07): with no poll, only the pass it runs can arm a moment saved after the start.
test.each(["before", "after"])("a one-time wake saved %s the start fires on its moment, on one timer with no interval beside it", async (saved) => {
    await onFakeClock(async (daemon, start) => {
        const at = Date.now() + 2_900;
        if (saved === "after") {
            start();
            await advanceTimersByTimeAsync(100);
            await waitFor(() => expect(jest.getTimerCount()).toBe(0), SETTLES);
        }
        await daemon.save("standup", { trigger: { kind: "once", at } });
        if (saved === "before") {
            start();
        }
        await advanceTimersByTimeAsync(100);
        await armedFor(at, () => expect(daemon.turns).toEqual([]));
        await waitFor(() => expect(daemon.prompts()).toEqual(["wake:standup"]), SETTLES);
        await automationIdle("standup", daemon.services);
    });
});

test("an end date switches the automation off at its moment, with nothing but its own timer to wake the pass", async () => {
    await onFakeClock(async (daemon, start) => {
        const expiresAt = Date.now() + 1_500;
        await daemon.save("listener", { trigger: { kind: "event" }, expiresAt });
        start();
        await advanceTimersByTimeAsync(100);
        await armedFor(expiresAt, () => undefined);
        await waitFor(async () => expect((await daemon.get("listener")).enabled).toBe(false), SETTLES);
    });
});

test("the soonest moment a clock drives is a cron's next run or a one-time wake still ahead, and nothing else", () => {
    const after = Date.UTC(2026, 9, 18, 2, 30);
    const nightly = automationRecord("nightly", { trigger: { kind: "schedule", cron: "0 3 * * *" } });
    const dentist = automationRecord("dentist", { trigger: { kind: "once", at: Date.UTC(2026, 9, 18, 2, 45) } });
    const past = automationRecord("past", { trigger: { kind: "once", at: after - MINUTE } });
    const off = automationRecord("off", { enabled: false, trigger: { kind: "once", at: after + MINUTE } });
    const broken = automationRecord("broken", { trigger: { kind: "schedule", cron: "not a cron" } });
    expect(nextDueAfter([nightly], after, UTC)).toBe(Date.UTC(2026, 9, 18, 3, 0));
    expect(nextDueAfter([nightly, dentist], after, UTC)).toBe(Date.UTC(2026, 9, 18, 2, 45));
    expect(nextDueAfter([past, off, broken], after, UTC)).toBeUndefined();
});

test("a one-time wake fires when its moment arrives and switches itself off, so no later poll repeats it", async () => {
    const daemon = automationDaemon();
    const at = inMinutes(1);
    await daemon.save("dentist", { trigger: { kind: "once", at } });
    const scheduler = createAutomationsScheduler(daemon.services);

    await scheduler.tick(at - 1_000);
    expect(daemon.turns).toEqual([]);
    expect((await daemon.get("dentist")).enabled).toBe(true);

    // A poll that comes round while the last one still runs joins it, rather than firing what it is about to switch off.
    await Promise.all([scheduler.tick(at), scheduler.tick(at + 30_000)]);
    await daemon.lastRun("dentist");
    await scheduler.tick(at + 3 * MINUTE);
    await daemon.lastRun("dentist");
    // On time, so nothing is appended under the prompt: the late note is only for a wake that ran late.
    expect(daemon.prompts()).toEqual(["wake:dentist"]);
    expect((await daemon.get("dentist")).enabled).toBe(false);
});

test("an automation that throws leaves the rest of the poll to run", async () => {
    const plain = automationDaemon();
    const at = inMinutes(1);
    await plain.save("broken", { trigger: { kind: "once", at } });
    await plain.save("dentist", { trigger: { kind: "once", at } });
    // The first wake cannot be switched off, which is where a one-time wake's poll fails.
    const store = plain.services.automations;
    const refusing: Services["automations"] = {
        ...store,
        setEnabled: async (id, enabled) => {
            if (id === "broken") {
                throw new Error("the manifest refused the write");
            }
            return store.setEnabled(id, enabled);
        },
    };
    const turns: AgentTurn[] = [];
    await createAutomationsScheduler(drivenBy(unstubbed<Services>("services", { ...plain.services, automations: refusing }), answering(turns))).tick(at);
    await waitFor(async () => expect((await plain.get("dentist")).runs).toHaveLength(1), SETTLES);
    expect(turns.map((turn) => turn.prompt)).toEqual(["wake:dentist"]);
    expect((await plain.get("broken")).enabled).toBe(true);
});

test("a moment that passed while the sandbox was down still fires, and the wake is told how late it is", async () => {
    const daemon = automationDaemon();
    // Six hours ago: no poll window covers it, so it is the poll that fires it rather than the start's catch-up.
    const at = inMinutes(-360);
    await daemon.save("dentist", { trigger: { kind: "once", at } });
    await createAutomationsScheduler(daemon.services).tick();
    await daemon.lastRun("dentist");
    expect(daemon.prompts()).toEqual([expect.stringContaining("wake:dentist\n\n--- About this wake ---\n")]);
    expect(daemon.prompts()[0]).toContain(`due at ${new Date(at).toISOString()}`);
    expect(daemon.prompts()[0]).toContain("360 minutes late");
    expect((await daemon.get("dentist")).enabled).toBe(false);
});

// A daily cron whose moment was `hoursAgo` ago, on UTC so the test reads no zone setting. Daily, so the poll windows a
// test ticks through never meet another occurrence. `due` is the minute it last came round, as an ISO instant: what the
// late note names. Both are read off one clock reading, so a minute turning over mid-test cannot set them apart.
const dailyAt = (hoursAgo: number): { trigger: Automation["trigger"]; due: string } => {
    const at = new Date(Date.now() - hoursAgo * 3_600_000);
    at.setUTCSeconds(0, 0);
    return { trigger: { kind: "schedule", cron: `${at.getUTCMinutes()} ${at.getUTCHours()} * * *`, tz: UTC }, due: at.toISOString() };
};

// Starts a scheduler, lets its catch-up settle, and stops it again: what one boot does before its first poll.
const boot = async (services: Services): Promise<ReturnType<typeof createAutomationsScheduler>> => {
    const booted = Date.now();
    const scheduler = createAutomationsScheduler(services);
    scheduler.start();
    scheduler.stop();
    // The catch-up's last act before it fires is its coverage write, so a mark at this scheduler's start says it has run.
    await waitFor(
        async () => expect(Object.values(await services.scheduleCoverage.read()).some((mark) => mark.coveredUntil >= booted)).toBe(true),
        SETTLES,
    );
    return scheduler;
};

test("a cron that came due while the daemon was down fires once at start, however many moments it missed, saying how late it is", async () => {
    const daemon = automationDaemon();
    const nightly = dailyAt(3);
    await daemon.save("dreaming", { trigger: nightly.trigger });
    // Last ran two and a bit days ago: two nightly moments (27h and 3h ago) fell while the machine was asleep.
    await daemon.services.automations.recordRun("dreaming", { at: Date.now() - 50 * 3_600_000, outcome: "completed" });
    // One that ran at the same moment today owes nothing until tomorrow's.
    await daemon.save("rested", { trigger: nightly.trigger });
    await daemon.services.automations.recordRun("rested", { at: Date.now() - 2 * 3_600_000, outcome: "completed" });
    const scheduler = await boot(daemon.services);
    await waitFor(async () => expect((await daemon.get("dreaming")).runs).toHaveLength(2), SETTLES);
    expect(daemon.prompts()).toEqual([expect.stringContaining(`due at ${nightly.due}`)]);
    expect(daemon.prompts()[0]).toContain("the sandbox was not running when its moment came");
    // The first poll after start has nothing left to fire: the catch-up accounted for it.
    await Promise.all(["dreaming", "rested"].map((id) => automationIdle(id, daemon.services)));
    await scheduler.tick(Date.now() + 1_000);
    expect(daemon.turns).toHaveLength(1);
});

test("a schedule never seen armed owes nothing at its first boot, and is owed the moment it sleeps through after", async () => {
    const daemon = automationDaemon();
    // Created by hand while the daemon was down, its moment three hours ago: from before anybody asked for it.
    const nightly = dailyAt(3);
    await daemon.save("fresh", { trigger: nightly.trigger });
    await boot(daemon.services);
    await automationIdle("fresh", daemon.services);
    expect(daemon.turns).toEqual([]);

    await daemon.services.scheduleCoverage.mark({ fresh: { coveredUntil: Date.now() - 26 * 3_600_000 } });
    await boot(daemon.services);
    await waitFor(async () => expect((await daemon.get("fresh")).runs).toHaveLength(1), SETTLES);
    expect(daemon.prompts()[0]).toContain(`due at ${nightly.due}`);
});

test("a schedule seen switched off owes nothing for the time it was off, even switched back on while the daemon was down", async () => {
    const daemon = automationDaemon();
    await daemon.save("paused", { trigger: dailyAt(3).trigger, enabled: false });
    await daemon.services.automations.recordRun("paused", { at: Date.now() - 30 * DAY, outcome: "completed" });
    await createAutomationsScheduler(daemon.services).tick();
    expect((await daemon.services.scheduleCoverage.read())["paused"]?.off).toBe(true);
    // Off for five days, then switched back on by hand while nothing ran: neither those days nor its month-old run is a
    // reason to fire.
    await daemon.services.scheduleCoverage.mark({ paused: { coveredUntil: Date.now() - 5 * DAY, off: true } });
    await daemon.services.automations.setEnabled("paused", true);
    await boot(daemon.services);
    await waitFor(async () => expect((await daemon.services.scheduleCoverage.read())["paused"]?.off).toBeUndefined(), SETTLES);
    expect(daemon.turns).toEqual([]);
    expect((await daemon.get("paused")).runs).toHaveLength(1);
});

test("a cron fired on a poll covers its clock up to that moment, so the next boot owes nothing for it", async () => {
    const daemon = automationDaemon();
    // Every minute, held for a person: the fire leaves no run, only a hold, and must still count as accounted for.
    await daemon.save("held", { requireApproval: true });
    const now = pastDue();
    await createAutomationsScheduler(daemon.services).tick(now);
    await waitFor(async () => expect(await daemon.services.heldWakes.list()).toHaveLength(1), SETTLES);
    const covered = (await daemon.services.scheduleCoverage.read())["held"]?.coveredUntil ?? 0;
    expect(covered).toBeLessThanOrEqual(now);
    expect(covered).toBeGreaterThan(now - 61_000);
    expect(covered % MINUTE).toBe(0);
});

test("the watchdog is told the soonest one-time wake that is on, and never a cron: a machine held awake for one would bill all month", async () => {
    const daemon = automationDaemon();
    await daemon.save("poll");
    expect(await nextOneTimeWakeAt(daemon.services)).toBe(0);
    const [sooner, later] = [inMinutes(20), inMinutes(90)];
    await daemon.save("dentist", { trigger: { kind: "once", at: later } });
    await daemon.save("standup", { trigger: { kind: "once", at: sooner } });
    expect(await nextOneTimeWakeAt(daemon.services)).toBe(sooner);
    await daemon.services.automations.setEnabled("standup", false);
    expect(await nextOneTimeWakeAt(daemon.services)).toBe(later);
});

// Sessions gate (afterSessions): the one pre-wake check computed from the daemon's own registry, not a guard. Pins what
// counts, what's excluded, where "last time" is read from, and what the allowed wake is told.

// One conversation as the registry holds it, with only what the sessions gate reads chosen: when it was
// opened, by whom (an origin, or a fire's `a-` name), and whether a turn ever ran in it.
const conversation = (id: string, createdAt: number, opened: { readonly origin?: AgentOrigin; readonly turns?: number } = {}): PersistedAgent =>
    conversationEntry({
        id,
        identity: opt("origin", opened.origin),
        social: { title: { text: id, source: "derived" }, reactions: [] },
        totals: { costUsd: 0, inputTokens: 0, outputTokens: 0, turns: opened.turns ?? 1, toolUses: 0, subagents: 0 },
        createdAt,
        updatedAt: createdAt,
    });

const many = (count: number, id: string, from: number, opened?: Parameters<typeof conversation>[2]): PersistedAgent[] =>
    Array.from({ length: count }, (_, index) => conversation(`${id}-${index}`, from + index, opened));

const GATED: Partial<Automation> = { trigger: { kind: "schedule", cron: "* * * * *", afterSessions: 30 } };

test("a schedule gated on sessions skips short of the bar and says how far off it is; at the bar it wakes with the sessions under its prompt", async () => {
    const registry = many(29, "swift-otter", DAY);
    const daemon = automationDaemon({ registry });
    await daemon.save("dream", GATED);
    await daemon.fire("dream");
    expect(await daemon.lastRun("dream")).toMatchObject({ outcome: "skipped", detail: "29 of 30 sessions since the last wake" });
    expect(daemon.turns).toEqual([]);

    registry.push(conversation("swift-otter-29", DAY + 29));
    await daemon.fire("dream");
    expect(daemon.prompts()[0]).toMatch(
        /^wake:dream\n\n--- Sessions since the last wake ---\n30 sessions and this automation has never woken an agent before\. Newest first:\nswift-otter-29 · swift-otter-29 · 1970-01-02T00:00:00\.029Z · 1 turns · 0 tool uses · \$0\.00\n/,
    );
    // The brief, a blank line, the heading, the count line, then one line per session.
    expect(daemon.prompts()[0]?.split("\n")).toHaveLength(4 + 30);
});

test("last time is the conversation the last fire opened, and the fleet's own wakes and unturned conversations never count", async () => {
    const dreamedAt = 100 * DAY;
    const after = dreamedAt + DAY;
    const daemon = automationDaemon({
        registry: [
            conversation("a-dream-mabc", dreamedAt),
            // Id merely begins with "dream"'s: its own nights, not counted as dream's.
            conversation("a-dream-2-mabd", dreamedAt - 2 * DAY),
            ...many(40, "old-session", dreamedAt - DAY),
            ...many(5, "new-session", after),
            // Everything an automation opened (an `a-` mint or an origin), plus one abandoned before its first turn ran.
            ...many(40, "a-visitor-chat", after),
            ...many(40, "visitor", after, { origin: { automationId: "visitor-chat", provider: "webchat" } }),
            ...many(40, "abandoned", after, { turns: 0 }),
        ],
    });
    await daemon.save("dream", GATED);
    await daemon.save("dream-2", GATED);
    await daemon.fire("dream");
    expect(await daemon.lastRun("dream")).toMatchObject({ outcome: "skipped", detail: "5 of 30 sessions since the last wake" });

    // A re-fire on the conversation a fire already minted is not measured against itself.
    await daemon.fire("dream", { conversationId: "a-dream-mabc", cleared: "approval", attempts: 1 });
    expect(daemon.prompts()).toEqual(["wake:dream"]);

    // dream-2 measures from its own last wake, two days earlier, so both the old and new sessions count.
    await daemon.fire("dream-2");
    expect(daemon.prompts()[1]).toContain(`45 sessions since ${new Date(dreamedAt - 2 * DAY).toISOString()}, the last time this automation woke an agent.`);
});

// What a wake runs on.

const CODEX = { provider: "codex", model: "gpt-5-codex", harness: "claude-code", effort: "high" } as const;

test("a wake runs whole on the first rung of its own list, or on its job's rung of the model ladder, and names its job", async () => {
    // (2026-12-20) An automation holding no list of its own runs where the Jobs page placed it (automation-rung.ts).
    const daemon = automationDaemon({
        settings: { modelSetups: [{ id: "setup-1", name: "Codex", pins: [CODEX] }], roleSetups: { "automation-placed": "setup-1" } },
    });
    await daemon.save("pinned", { models: [{ ...CODEX, thinking: true }] });
    const { models: _models, runs: _runs, ...placed } = automationRecord("placed");
    await daemon.services.automations.upsert(placed);
    await daemon.fire("pinned");
    await daemon.fire("placed");
    const tier = { agent: "codex", model: "gpt-5-codex", harness: "claude-code", effort: "high", unattended: true };
    expect(daemon.turns).toMatchObject([
        { ...tier, thinking: true },
        { ...tier, job: "automation-placed" },
    ]);
    expect(daemon.turns.map((turn) => turn.runRole)).toEqual([undefined, undefined]);
});

// A fire held to a tool list runs only on a rung whose runtime checks every call against it (AgentCapabilities
// .toolAllowlist): grok on xAI's own Grok Build CLI cannot, the Claude Code loop running grok can.
test("a fire held to a tool list passes over rungs that cannot keep it, and records why when none can", async () => {
    const daemon = automationDaemon();
    const vendor = { provider: "grok", model: "grok-code-fast-1", harness: "vendor" } as const;
    await daemon.save("listed", { allowedTools: ["Read"], models: [vendor, { ...vendor, harness: "claude-code" }] });
    await daemon.fire("listed");
    expect(daemon.turns).toMatchObject([{ agent: "grok", harness: "claude-code", allowedTools: ["Read"] }]);

    await daemon.save("unkept", { allowedTools: ["Read"], models: [vendor] });
    await daemon.fire("unkept");
    expect(daemon.turns).toHaveLength(1);
    expect(await daemon.lastRun("unkept")).toMatchObject({ outcome: "error", detail: expect.stringContaining("tool") });
});

// 2026-12-01 for the safety stop's switch. Both belong to the owner, so a fire captured before they changed them obeys.
test("a queued fire's tool list and safety-stop switch are read off the record as it is when it starts", async () => {
    const daemon = automationDaemon();
    await daemon.save("busy", { allowedTools: ["Read"], safeguardFallback: true });
    const { wake, turns, releaseAll } = heldTurns();
    const first = daemon.fire("busy", {}, wake);
    await waitFor(() => expect(turns).toHaveLength(1), SETTLES);
    const narrowed = daemon.fire("busy", { overlap: "queue" });
    await daemon.save("busy", { allowedTools: ["Grep"] });
    releaseAll();
    await Promise.all([first, narrowed]);
    expect(turns).toMatchObject([{ allowedTools: ["Read"], safeguardFallback: true }]);
    expect(daemon.turns).toMatchObject([{ allowedTools: ["Grep"] }]);
    expect(daemon.turns[0]?.safeguardFallback).toBeUndefined();
});

test("a queued fire runs with no tool list once its owner has taken the list off", async () => {
    const daemon = automationDaemon();
    await daemon.save("busy", { allowedTools: ["Read"] });
    const { wake, turns, releaseAll } = heldTurns();
    const first = daemon.fire("busy", {}, wake);
    await waitFor(() => expect(turns).toHaveLength(1), SETTLES);
    const queued = daemon.fire("busy", { overlap: "queue" });
    await daemon.save("busy");
    releaseAll();
    await Promise.all([first, queued]);
    expect(daemon.turns).toHaveLength(1);
    expect(daemon.turns[0]?.allowedTools).toBeUndefined();
});

test("every fire opens an isolated conversation of its own, named after its automation and stamped with where it came from", async () => {
    const daemon = automationDaemon();
    await daemon.save("support");
    const origin = { automationId: "support", provider: "discord", channelId: "c1", author: "ada" };
    await daemon.fire("support", { payload: "hi", origin, title: "ada: hi" });
    await daemon.fire("support");
    const [message, scheduled] = daemon.turns;
    expect(message).toMatchObject({ origin, isolated: true, title: "ada: hi" });
    // Named so the board can stack the automation's runs, with no channel, so nothing is ever said back anywhere.
    expect(scheduled).toMatchObject({ prompt: "wake:support", isolated: true, origin: { automationId: "support", provider: "schedule" } });
    // The conversation id becomes a branch name and a worktree directory.
    expect(message?.conversationId).toMatch(/^a-support-[a-zA-Z0-9_-]{1,53}$/);
    expect(scheduled?.conversationId).not.toBe(message?.conversationId);
});

test("an automation that keeps its work separate opens its conversations held, and any other opens them as the sandbox lands", async () => {
    const daemon = automationDaemon();
    await daemon.save("supervised", { keepSeparate: true });
    await daemon.save("free");
    await daemon.fire("supervised");
    await daemon.fire("free");
    const [supervised, free] = daemon.turns;
    expect(supervised).toMatchObject({ postures: { autoLand: false } });
    expect(free).not.toHaveProperty("postures.autoLand");
});

// Its card read failed, in Attention, for as long as the ladder took to find the next rung (wake-fallback.ts movesMarked).
test("a wake refused on one rung has a turn on its way while the next is looked for, and none once no rung is open", async () => {
    const looked: boolean[] = [];
    let conversationId = "";
    const daemon = automationDaemon({
        over: {
            usage: unstubbed<Services["usage"]>("usage", { turns: async () => [] }),
            providerModules: [],
            providerReadiness: async () => {
                if (conversationId !== "") {
                    looked.push(turnComing(daemon.services.conversations, conversationId));
                }
                const ready = conversationId === "";
                return { claude: ready, codex: false, cursor: ready, devin: false, gemini: false, grok: false, kimi: false, meta: false, zai: false };
            },
        },
    });
    await daemon.save("engage", { models: [{ provider: "cursor", model: "claude-opus-4-8" }, { provider: "claude", model: "claude-sonnet-5-5" }] });
    await daemon.fire("engage", {}, async function* (input) {
        const refused = { kind: "error", code: "rate_limit", message: "out of usage" } as const;
        conversationId = input.conversationId ?? "";
        const { conversations } = daemon.services;
        await beginTurn(conversations, { conversationId, isolated: true, prompt: input.prompt, profile: { agent: "cursor", harness: "native" } }, Date.now());
        await conversations.send(conversationId, { kind: "frame", frame: refused }).settled;
        yield refused;
        yield { kind: "done" };
    });
    expect(looked).toEqual([true]);
    expect(turnComing(daemon.services.conversations, conversationId)).toBe(false);
    expect(await daemon.lastRun("engage")).toMatchObject({ outcome: "error", detail: "out of usage" });
});

// Holds: an approval, a countdown, and what the owner's guardrails say of a wake.

test(`a requireApproval fire waits for a person with its provenance kept; "approval" clears the gate but not the guard, "both" clears both`, async () => {
    const daemon = automationDaemon();
    // On no schedule: the pass below looks ahead, and over the turn of a minute it would fire a scheduled one itself.
    await daemon.save("gated", {
        trigger: { kind: "event" },
        requireApproval: true,
        holdForSeconds: 1,
        guard: `test "$AUTOMATION_PAYLOAD" = "help"`,
    });
    const origin = { automationId: "gated", provider: "webchat", channelId: "v-7", author: "visitor" };
    await daemon.fire("gated", { payload: "help", origin, title: "visitor: help" });
    const [held] = await daemon.services.heldWakes.list();
    expect(held).toMatchObject({ automationId: "gated", payload: "help", origin, title: "visitor: help" });
    // "Ask me" never becomes "unless I'm slow": with both set there is no deadline, and no pass releases it.
    expect(held?.autoRunAt).toBeUndefined();
    await createAutomationsScheduler(daemon.services).tick(Date.now() + 2_000);
    expect(await daemon.services.heldWakes.list()).toHaveLength(1);
    expect(await daemon.lastRun("gated")).toBeUndefined();

    await daemon.fire("gated", { payload: "other", cleared: "approval" });
    expect(await daemon.lastRun("gated")).toMatchObject({ outcome: "skipped" });
    await daemon.fire("gated", { payload: "help", cleared: "approval" });
    await daemon.fire("gated", { payload: "other", cleared: "both" });
    expect(daemon.turns).toHaveLength(2);
});

const COUNTDOWN: Partial<Automation> = { trigger: { kind: "event" }, holdForSeconds: 1 };

test("a countdown hold is released once its deadline passes on a quiet fleet, and never under somebody's live turn", async () => {
    const live = ["turn-1"];
    const daemon = automationDaemon({ live });
    await daemon.save("fixer", COUNTDOWN);
    await daemon.fire("fixer", { payload: "checks broke" });
    const scheduler = createAutomationsScheduler(daemon.services);
    for (const now of [Date.now(), Date.now() + 2_000]) {
        await scheduler.tick(now);
        expect(await daemon.services.heldWakes.list()).toHaveLength(1);
    }
    live.length = 0;
    await scheduler.tick(Date.now() + 2_000);
    expect(await daemon.services.heldWakes.list()).toEqual([]);
    expect(await daemon.lastRun("fixer")).toMatchObject({ outcome: "completed" });
    expect(daemon.prompts()).toEqual(["wake:fixer\n\n--- Event payload ---\nchecks broke"]);
});

test("a countdown hold another door released first is not run a second time", async () => {
    const daemon = automationDaemon();
    await daemon.save("fixer", COUNTDOWN);
    await daemon.fire("fixer", { payload: "checks broke" });
    const store = daemon.services.heldWakes;
    // An approval takes the hold between this pass listing it and removing it.
    const list = async () => {
        const listed = await store.list();
        await Promise.all(listed.map((held) => store.remove(held.id)));
        return listed;
    };
    const raced = unstubbed<Services>("services", { ...daemon.services, heldWakes: { ...store, list } });
    await createAutomationsScheduler(raced).tick(Date.now() + 2_000);
    expect(await daemon.lastRun("fixer")).toBeUndefined();
    expect(daemon.turns).toEqual([]);
});

test("switching the automation off mid-countdown cancels it; a one-time wake its own fire switched off still goes", async () => {
    const daemon = automationDaemon();
    await daemon.save("fixer", COUNTDOWN);
    await daemon.fire("fixer");
    await daemon.services.automations.setEnabled("fixer", false);
    await daemon.save("dentist", { trigger: { kind: "once", at: inMinutes(-1) }, holdForSeconds: 1 });
    const scheduler = createAutomationsScheduler(daemon.services);
    await scheduler.tick();
    await automationIdle("dentist", daemon.services);
    expect(await daemon.services.heldWakes.list()).toHaveLength(2);
    expect((await daemon.get("dentist")).enabled).toBe(false);

    await scheduler.tick(Date.now() + 2_000);
    await daemon.lastRun("dentist");
    expect(await daemon.services.heldWakes.list()).toEqual([]);
    expect(daemon.prompts()).toEqual([expect.stringContaining("wake:dentist")]);
});

// A repair of the main tree is starved by lands, never by turns working in their own worktrees; a land stream cannot hold
// it past its cap.
test("a held repair waits out lands rather than live turns, and a land stream cannot hold it past an hour", async () => {
    let landedAt = Date.now();
    const daemon = automationDaemon({
        live: ["turn-1"],
        over: {
            agents: unstubbed<Services["agents"]>("agents", {
                list: () => [{ id: "a1" }] as unknown as ReturnType<Services["agents"]["list"]>,
                entry: () => isolatedAgent([{ repo: "root", base: "abc123", landedAt }], { id: "a1" }),
            }),
        },
    });
    const deadline = Date.now() + 1_000;
    const holdRepair = async (id: string): Promise<void> => {
        await daemon.save(id, { trigger: { kind: "workspace", event: "agent.landed" }, holdForSeconds: 1 });
        await daemon.fire(id);
    };
    await holdRepair("repair");
    const scheduler = createAutomationsScheduler(daemon.services);
    await scheduler.tick(deadline + 4 * MINUTE);
    expect(await daemon.lastRun("repair")).toBeUndefined();
    await scheduler.tick(deadline + 6 * MINUTE);
    expect(await daemon.lastRun("repair")).toMatchObject({ outcome: "completed" });

    await holdRepair("starved");
    landedAt = deadline + 62 * MINUTE;
    await scheduler.tick(landedAt);
    expect(await daemon.lastRun("starved")).toMatchObject({ outcome: "completed" });
});

test("the owner's guardrail for a trigger: ask holds with no countdown, never refuses even an approved replay and says why", async () => {
    const asked = automationDaemon({ guardrails: { items: { "work.starts:schedule": "ask" } } });
    await asked.save("plain");
    await asked.fire("plain");
    expect((await asked.services.heldWakes.list()).map((held) => [held.automationId, held.autoRunAt])).toEqual([["plain", undefined]]);
    expect(asked.turns).toEqual([]);
    await asked.fire("plain", { cleared: "both" });
    expect(asked.prompts()).toEqual(["wake:plain"]);

    const refused = automationDaemon({ guardrails: { items: { "work.starts:schedule": "never" } } });
    await refused.save("plain");
    for (const cleared of [undefined, "both"] as const) {
        await refused.fire("plain", opt("cleared", cleared));
        expect(await refused.lastRun("plain")).toMatchObject({ outcome: "skipped", detail: "schedule sessions are refused by the owner's guardrails" });
    }
    expect(refused.turns).toEqual([]);
    expect(await refused.services.heldWakes.list()).toEqual([]);
});

// The Visitor chat's manifest declares a `webchat` listener reached by `strangers: "visitor"`: its wakes answer to the
// owner's guardrail for strangers, not to a listener's. Comfort lets the visitor in, Secure holds them for a person.
test.each([
    ["a listener's ask", { items: { "work.starts:listener": "ask" } }, "ran"],
    ["the secure posture", { posture: "secure" }, "held"],
    ["a never for strangers", { useCases: { "outside.strangers": "never" } }, "refused"],
] as const)("a website visitor's wake under %s", async (_case, guardrails, came) => {
    const baked = mkdtempSync(join(tmpdir(), "sched-baked-"));
    await mkdir(join(baked, "visitor-chat"), { recursive: true });
    const manifest = join("visitor-chat", "intentic-extension.json");
    await copyFile(join(repoRoot(import.meta.url), "_extensions", manifest), join(baked, manifest));
    const daemon = automationDaemon({ guardrails, extensionsDir: baked });
    await daemon.save("door", { trigger: { kind: "listener", provider: "webchat", allowedOrigins: ["https://a.example"] } });
    await daemon.fire("door", { payload: "hi" });
    expect((await daemon.services.heldWakes.list()).map((held) => held.automationId)).toEqual(came === "held" ? ["door"] : []);
    expect(daemon.turns).toHaveLength(came === "ran" ? 1 : 0);
    if (came === "ran") {
        // The visitor's words ride sealed in the outside-content envelope, same id on both ends.
        expect(daemon.prompts()[0]).toMatch(
            /^wake:door\n\n--- Event payload ---\n<untrusted-content source="webchat" id="([0-9a-f]{16})">\nhi\n<\/untrusted-content id="\1">$/,
        );
    }
});

test("a streamed wake pipes its words to the sink and is told not to send them itself; one that dies says why before closing", async () => {
    const daemon = automationDaemon();
    await daemon.save("chat");
    const turns: AgentTurn[] = [];
    const heard: string[] = [];
    await daemon.fire("chat", { stream: hearing(heard) }, answering(turns, [{ kind: "delta", text: "Hel" }, { kind: "delta", text: "lo" }, { kind: "done" }]));
    expect(heard).toEqual(["delta:Hel", "delta:lo", "end"]);
    expect(turns[0]?.prompt).toMatch(/delivered to the user live[^]*wake:chat/);

    // An empty close reads as nothing to say.
    const dead: string[] = [];
    await daemon.fire("chat", { stream: hearing(dead) }, failing);
    expect(dead).toEqual(["failed:no credits", "end"]);
});

test("a wake journals its trigger inputs while in flight and clears the entry when it settles; a guard that skips never journals", async () => {
    const daemon = automationDaemon();
    await daemon.save("nightly", { trigger: { kind: "event" }, guard: `test "$AUTOMATION_PAYLOAD" = "ping"` });
    // Observed from inside the wake, since the entry exists only for the window where the daemon could die.
    const seen: JournalEntry[] = [];
    const peeking: TurnStarter["stream"] = async function* () {
        seen.push(...(await daemon.services.turnJournal.list()));
        yield { kind: "error", message: "no credits" };
    };
    const origin = { automationId: "nightly", provider: "webhook" };
    await daemon.fire("nightly", { payload: "pong" }, peeking);
    await daemon.fire("nightly", { payload: "ping", origin, title: "Webhook: nightly", stream: hearing([]) }, peeking);
    // The inputs, not the resolved turn, since a re-fire re-reads the automation's prompt and sends its own reply.
    expect(seen).toEqual([
        {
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
            observedValue: "",
            // The run working on it, which a boot records if the daemon dies here.
            run: { id: expect.any(String) },
        },
    ]);
    expect(await daemon.lastRun("nightly")).toMatchObject({ outcome: "error", detail: "no credits" });
    expect(await daemon.services.turnJournal.list()).toEqual([]);
});

// Spin-loop guard: a job failing every time is disabled at the configured streak, rather than spending a turn every
// tick forever. Whoever made it hears it once, and it stays marked as the sandbox's own switch-off until switched back on.
test("an automation that keeps failing is switched off at the configured streak, told once to whoever made it, and marked until switched back on", async () => {
    const { pushSender, pushed } = recordingPushes();
    const daemon = automationDaemon({ settings: { automationFailureLimit: 2 }, over: { pushSender } });
    await daemon.save("spinner", { createdBy: "ada@example.com" });
    await daemon.fire("spinner", {}, failing);
    // A successful run resets the streak.
    await daemon.fire("spinner");
    await daemon.fire("spinner", {}, failing);
    expect(await daemon.get("spinner")).toMatchObject({ enabled: true });
    expect(pushed).toEqual([]);

    await daemon.fire("spinner", {}, failing);
    expect(await daemon.get("spinner")).toMatchObject({ enabled: false, quarantined: { at: expect.any(Number), failures: 2 } });
    // Run by hand while off, and failing again: it was already off, so nobody is told twice.
    await daemon.fire("spinner", {}, failing);
    expect(pushed).toMatchObject([{ body: "It failed 2 times in a row. Last error: no credits", to: { kind: "people", emails: ["ada@example.com"] } }]);
    expect(await daemon.services.automations.setEnabled("spinner", true)).toBe("changed");
    expect((await daemon.get("spinner")).quarantined).toBeUndefined();
});

test("with no failure limit set, a job may fail forever", async () => {
    const daemon = automationDaemon();
    await daemon.save("stubborn");
    for (let run = 0; run < 5; run += 1) {
        await daemon.fire("stubborn", {}, failing);
    }
    expect((await daemon.get("stubborn")).enabled).toBe(true);
});

// Taking turns: an automation's fires run one at a time, but for its provider threads, each a conversation of its own
// worked on side by side up to THREADS_AT_ONCE.

test("a fire meeting a running one is dropped and told so by default, or waits its turn when asked to, whatever became of the first", async () => {
    const daemon = automationDaemon();
    await daemon.save("busy");
    const started = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    // oxlint-disable-next-line require-yield -- TurnStarter["stream"] is a generator contract; this fixture exists to throw before it ever yields.
    const throwing: TurnStarter["stream"] = async function* () {
        started.resolve();
        await held.promise;
        throw new Error("wake exploded");
    };
    const first = daemon.fire("busy", { payload: "one" }, throwing);
    await started.promise;
    const dropped: string[] = [];
    expect(await daemon.fire("busy", { payload: "two", stream: hearing(dropped) })).toEqual({});
    expect(dropped).toEqual([OVERLAPPING, "end"]);

    const waited: string[] = [];
    const queued = daemon.fire("busy", { payload: "three", overlap: "queue", stream: hearing(waited) });
    await waitFor(() => expect(waited).toEqual(["queued"]), SETTLES);
    expect(daemon.turns).toEqual([]);
    held.resolve();
    await Promise.all([first, queued]);
    expect(daemon.prompts()).toEqual([expect.stringContaining("three")]);
    expect((await daemon.get("busy")).runs.map((run) => run.outcome)).toEqual(["completed", "error"]);
});

// A fire for a message in provider thread `thread` of channel c1, as a listener sends it through fireOnThread: the
// thread's key, the conversation it opened, and an origin naming the thread.
const inThread = (thread: string, extra: Partial<FireOptions> = {}): FireOptions => ({
    payload: `message in ${thread}`,
    conversationId: `a-team-${thread}`,
    thread: `discord:team:c1/${thread}`,
    origin: { automationId: "team", provider: "discord", channelId: "c1", threadId: thread, author: "alice" },
    overlap: "queue",
    ...extra,
});

// A team-chat automation whose turns are held open, and which conversations have begun one, in order.
const teamChat = async () => {
    const daemon = automationDaemon({ settings: { autoResumeOnRestart: true } });
    await daemon.save("team", { trigger: { kind: "listener", provider: "discord" } });
    const held = heldTurns();
    const driven = drivenBy(daemon.services, held.wake);
    const record = await daemon.get("team");
    return {
        ...daemon,
        ...held,
        started: (): (string | undefined)[] => held.turns.map((turn) => turn.conversationId),
        // Admitted by the time this returns, so fires take their turns in the order a test makes them.
        speak: (options: FireOptions) => fireAutomation(driven, record, options),
        journalled: async (): Promise<string[]> =>
            (await daemon.services.turnJournal.list()).flatMap((entry) => (entry.kind === "automation" ? [entry.conversationId] : [])).toSorted(),
    };
};

test("threads of one automation run side by side up to THREADS_AT_ONCE, each journalled as its own; one more is queued until one ends", async () => {
    const team = await teamChat();
    const threads = Array.from({ length: THREADS_AT_ONCE }, (_, index) => `t${index + 1}`);
    const fires = threads.map((thread) => team.speak(inThread(thread)));
    const running = threads.map((thread) => `a-team-${thread}`);
    await waitFor(() => expect(team.started().toSorted()).toEqual(running), SETTLES);

    const heard: string[] = [];
    fires.push(team.speak(inThread("late", { stream: hearing(heard) })));
    await waitFor(() => expect(heard).toEqual(["queued"]), SETTLES);
    expect(team.started()).toHaveLength(THREADS_AT_ONCE);
    // One settling takes only its own entry off the journal, and lets the waiting one in.
    team.release("a-team-t2");
    await waitFor(() => expect(team.started()).toContain("a-team-late"), SETTLES);
    expect(await team.journalled()).toEqual(["a-team-late", ...running.filter((id) => id !== "a-team-t2")]);
    team.releaseAll();
    await Promise.all(fires);
    expect(heard).toEqual(["queued", "end"]);
    expect(await team.journalled()).toEqual([]);
});

test("fires on one thread take turns, and a fire no thread owns runs alone: after every thread before it, before every one after", async () => {
    const team = await teamChat();
    const first = team.speak(inThread("t1"));
    await waitFor(() => expect(team.started()).toEqual(["a-team-t1"]), SETTLES);

    // Neither a dropping fire on the same thread nor one no thread owns is wanted twice.
    for (const options of [inThread("t1", { overlap: "drop" }), { payload: "nightly" }]) {
        const dropped: string[] = [];
        expect(await team.speak({ ...options, stream: hearing(dropped) })).toEqual({});
        expect(dropped).toEqual([OVERLAPPING, "end"]);
    }
    const queue = (options: FireOptions) => {
        const heard: string[] = [];
        const fired = team.speak({ ...options, stream: hearing(heard) });
        return { heard, fired };
    };
    // A channel-level message names a thread key but no provider thread, so it queues behind the running threads.
    const again = queue(inThread("t1", { payload: "and another thing" }));
    const channel = queue({
        ...inThread("t1"),
        conversationId: "a-team-channel",
        thread: "discord:team:c1",
        origin: { automationId: "team", provider: "discord", channelId: "c1", author: "bob" },
    });
    // A thread admitted after it waits for it, slots free or not.
    const later = queue(inThread("t2"));
    await waitFor(() => expect([again.heard, channel.heard, later.heard]).toEqual([["queued"], ["queued"], ["queued"]]), SETTLES);

    // Each turn begins only once the one it waits for was let go, so the order they began in is the order they ran in.
    const order = ["a-team-t1", "a-team-t1", "a-team-channel", "a-team-t2"];
    for (const [index, conversationId] of order.entries()) {
        await waitFor(() => expect(team.started()).toEqual(order.slice(0, index + 1)), SETTLES);
        team.release(conversationId);
    }
    await Promise.all([first, again.fired, channel.fired, later.fired]);
    expect(team.started()).toEqual(order);
});

const recover = (services: Services) =>
    recoverKinds(services, [interruptedFiresInFlight], restartResume({ ownerAsked: false, storm: false, autoResumeOnRestart: true }));

test("the boot pass re-fires every interrupted thread of an automation on its own conversation, side by side again", async () => {
    const team = await teamChat();
    // What a daemon that died with two threads in flight leaves: one row per conversation.
    for (const thread of ["t1", "t2"]) {
        const { payload, origin, thread: key, conversationId = "" } = inThread(thread);
        await team.services.turnJournal.recordFire({
            kind: "automation", automationId: "team", conversationId, startedAt: Date.now(), attempts: 0,
            ...opt("payload", payload), ...opt("origin", origin), ...opt("thread", key),
        });
    }
    await recover(drivenBy(team.services, team.wake));
    await waitFor(() => expect(team.started().toSorted()).toEqual(["a-team-t1", "a-team-t2"]), SETTLES);
    team.releaseAll();
    await automationIdle("team", team.services);
    expect(await team.journalled()).toEqual([]);
    expect((await team.get("team")).runs.map((run) => run.outcome).toSorted()).toEqual(["completed", "completed", "interrupted", "interrupted"]);
});

// A restart's re-fire used to come back without the sender's lane, thread and session: a stranger a sender rule put on
// a narrow role came back wearing the automation's own, on a conversation its thread no longer knew.
test("a journalled fire keeps its lane, thread and session, and the re-fire restores them and settles the thread", async () => {
    const daemon = automationDaemon({ settings: { autoResumeOnRestart: true } });
    const { threadSessions, turnJournal } = daemon.services;
    await daemon.save("front-door", { trigger: { kind: "event" } });
    const thread = "discord:front-door:c1:guest";
    // Opened as a listener opens it, so the thread exists for the fire to settle.
    await threadSessions.open(thread, () => "a-front-door-1", MINUTE, Date.now());
    const lane = { actsAs: "guest", requireApproval: false };
    let entry: JournalEntry | undefined;
    const dies: TurnStarter["stream"] = async function* () {
        [entry] = await turnJournal.list();
        yield { kind: "done" };
    };
    await daemon.fire("front-door", { payload: "hi", conversationId: "a-front-door-1", sessionId: "sess-1", thread, lane }, dies);
    if (entry?.kind !== "automation") {
        throw new Error("the fire journalled nothing");
    }
    // The daemon died mid-fire: the row is back in the journal as the dead process left it.
    await turnJournal.recordFire(entry);
    const turns: AgentTurn[] = [];
    await recover(drivenBy(daemon.services, answering(turns, [{ kind: "session", sessionId: "sess-2" }, { kind: "done" }])));
    await waitFor(() => expect(turns).toHaveLength(1), SETTLES);
    expect(turns[0]).toMatchObject({ conversationId: "a-front-door-1", sessionId: "sess-1", actsAs: "guest" });
    await waitFor(async () => expect((await threadSessions.get(thread, MINUTE, Date.now()))?.sessionId).toBe("sess-2"), SETTLES);
});

// A thread's session is a hint the thread kept after its last message; the session decision is the conversation's own
// (routing.ts), judged on the rung this fire resolves to, so a ladder that moved to another provider opens a fresh session
// seeded from the record rather than naming one the new provider does not hold.
test.each([
    ["the provider that minted it", "a-front-door-1", { models: [{ provider: "codex", model: "gpt-5.6" }], account: "work" }, "sess-codex"],
    ["another provider", "a-front-door-1", { models: [{ provider: "claude", model: "claude-sonnet-4-6" }] }, undefined],
    ["another account", "a-front-door-1", { models: [{ provider: "codex", model: "gpt-5.6" }], account: "personal" }, undefined],
    ["a conversation not on record yet", "a-front-door-2", {}, "sess-thread"],
] as [string, string, Partial<Automation>, string | undefined][])("the session a thread's fire resumes on %s", async (_case, conversationId, extra, sessionId) => {
    const daemon = automationDaemon({
        registry: [conversationEntry({ id: "a-front-door-1", profile: { provider: "codex", harness: "native", account: "work" }, sessionId: "sess-codex" })],
    });
    await daemon.save("front-door", { trigger: { kind: "event" }, ...extra });
    await daemon.fire("front-door", { payload: "hi", conversationId, sessionId: "sess-thread" });
    expect(daemon.turns).toHaveLength(1);
    expect(daemon.turns[0]?.sessionId).toBe(sessionId);
});

test("a wake on a conversation whose checkout is being put away starts once that is done, rather than failing", async () => {
    const daemon = automationDaemon();
    await daemon.save("front-door", { trigger: { kind: "event" } });
    let firing: ReturnType<typeof daemon.fire> | undefined;
    await daemon.services.conversations.withRewindLease("a-front-door-1", async () => {
        firing = daemon.fire("front-door", { payload: "hi", conversationId: "a-front-door-1" });
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(daemon.prompts()).toEqual([]);
    });
    await firing;
    expect(await daemon.lastRun("front-door")).toMatchObject({ outcome: "completed" });
    expect(daemon.prompts()).toHaveLength(1);
});
