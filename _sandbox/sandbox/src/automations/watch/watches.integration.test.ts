import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { watchWakeRow } from "@intentic/sandbox-contract/events/watch-wake";
import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { conversationEntry } from "../../conversations/registry/agents-store.testing.js";
import { type FakeTurns, fakeTurns } from "../../seams/turn-starter.testing.js";
import { automationDaemon, type DaemonSetup, recordingPushes, savedAutomation } from "../automation-daemon.testing.js";
import { type AutomationRecord, WATCH_VALUE_MAX } from "../automations-store.js";
import { automationIdle, fireAutomation, runHeldWake } from "../fire/automation-fire.js";
import type { FireOptions } from "../fire/fire-options.js";
import { createAutomationsScheduler } from "../scheduler.js";
import { guardStateFile } from "./watch-condition.js";

// Watches: an automation whose check decides, with no model, whether anything happened, remembers what it saw, retires
// when it has done its job, and goes where it was pointed. Every check here is a guard command, so nothing reaches the
// network; the ready-made sources are covered on their own (watch-sources.test.ts).

const MINUTE = 60_000;

// A daemon and one watch on it, fired by hand; `see` changes what its `cat $page` check reads.
const watching = async (id: string, extra: Partial<Automation>, setup: DaemonSetup = {}) => {
    const root = mkdtempSync(join(tmpdir(), "watch-"));
    const page = join(root, "page.txt");
    const { pushSender, pushed } = recordingPushes();
    const daemon = automationDaemon({ root, ...setup, over: { pushSender, ...setup.over } });
    await daemon.save(id, { guard: `cat ${page}`, ...extra });
    return {
        ...daemon,
        root,
        pushed,
        see: (value: string) => Bun.write(page, value),
        fired: async (options?: FireOptions): Promise<AutomationRecord> => {
            await daemon.fire(id, options);
            return daemon.get(id);
        },
    };
};

test("what a passing check prints goes with the wake; one that fails says what it is waiting for, on the run and on the watch", async () => {
    const watch = await watching("release", { guard: "echo bun@1.4.3" });
    expect((await watch.fired()).watch?.value).toBe("bun@1.4.3");
    expect(watch.prompts()).toEqual(["wake:release\n\n--- What the check saw ---\nbun@1.4.3"]);

    await watch.save("release", { guard: "echo 'no 1.4.4 yet'; exit 1" });
    const waiting = await watch.fired();
    expect(waiting.runs[0]).toMatchObject({ outcome: "skipped", detail: "no 1.4.4 yet" });
    expect(waiting.watch?.waiting).toBe("no 1.4.4 yet");
});

test("a guard keeps a file of its own between runs, and reads what it printed last time", async () => {
    // Counts its own runs in $AUTOMATION_STATE and prints what $AUTOMATION_LAST held.
    const guard = `n=$(cat "$AUTOMATION_STATE" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$AUTOMATION_STATE"; echo "run $n after [\${AUTOMATION_LAST:-none}]"`;
    const watch = await watching("counter", { guard });
    await watch.fired();
    await watch.fired();
    expect(watch.prompts().map((prompt) => prompt.split("\n").at(-1))).toEqual(["run 1 after [none]", "run 2 after [run 1 after [none]]"]);
    expect(readFileSync(guardStateFile(watch.root, "counter"), "utf8").trim()).toBe("2");
});

test("firing on a change notes the first value, stays quiet while it holds, fires with what moved, and starts over when it is pointed elsewhere", async () => {
    const watch = await watching("bun-release", { fireOn: "change" });
    await watch.see("1.4.2\n");
    const first = await watch.fired();
    expect(first.runs[0]).toMatchObject({ outcome: "skipped", detail: expect.stringContaining('noted "1.4.2"') });

    // Unchanged: no wake, and nothing written into the history, unless a person pressed for the answer.
    expect((await watch.fired()).runs).toHaveLength(1);
    expect((await watch.fired({ cleared: "approval" })).runs[0]?.detail).toBe('Unchanged: still "1.4.2".');

    await watch.see("1.4.3\n");
    expect((await watch.fired()).watch).toMatchObject({ value: "1.4.3", firedAt: expect.any(Number) });
    expect(watch.prompts()).toEqual(["wake:bun-release\n\n--- What the check saw ---\nIt was: 1.4.2\nIt is now: 1.4.3"]);

    // Edited under the same id to look at something else: what the old check saw is nothing to compare against.
    await watch.save("bun-release", { guard: "echo v25.0.0", fireOn: "change" });
    expect((await watch.fired()).runs[0]?.detail).toContain("First check");
    expect(watch.turns).toHaveLength(1);
});

test("a change watch whose check prints more than is kept stays quiet while nothing changes, and fires on a change past the kept part", async () => {
    const watch = await watching("page-watch", { fireOn: "change" });
    // A status page or changelog easily passes 16k characters of text.
    const long = "x".repeat(WATCH_VALUE_MAX + 4_000);
    await watch.see(long);
    await watch.fired();
    await watch.fired();
    expect(watch.turns).toEqual([]);
    await watch.see(`${long}y`);
    await watch.fired();
    expect(watch.prompts()).toEqual([expect.stringContaining("the change lies past the first")]);
});

test("waiting for one thing retires as it fires, so the next due tick does nothing, and the owner hears it", async () => {
    const watch = await watching("once-shipped", { guard: "echo shipped", until: "first-fire", note: "Bun 1.4.3 is published" });
    const scheduler = createAutomationsScheduler(watch.services);
    for (const minutes of [1.1, 2.2]) {
        await scheduler.tick(Date.now() + minutes * MINUTE);
        await watch.lastRun("once-shipped");
    }
    expect(await watch.get("once-shipped")).toMatchObject({ enabled: false, runs: [{ outcome: "completed" }] });
    expect(watch.turns).toHaveLength(1);
    expect(watch.pushed).toMatchObject([{ body: "Bun 1.4.3 is published", ifAway: true }]);
});

test("past its end date a watch switches off and tells the owner once that it never fired; a later Run now is only answered in its history", async () => {
    const watch = await watching("too-late", { guard: "exit 1", expiresAt: Date.now() - 1, note: "Bun 1.4.3" });
    await createAutomationsScheduler(watch.services).tick();
    const ended = await watch.get("too-late");
    expect(ended).toMatchObject({ enabled: false, runs: [{ detail: expect.stringContaining("without firing") }] });
    // Run now works on one switched off (automations.routes.ts `run`: cleared "approval").
    const after = await watch.fired({ cleared: "approval" });
    expect(after.runs).toHaveLength(2);
    expect(after.runs[0]?.detail).toContain("move the end date to run it again");
    expect(watch.pushed.map((push) => push.title)).toEqual(["Watch gave up"]);
    expect(watch.turns).toEqual([]);
});

// Where it goes when that is not a new agent: the owner's phone, a conversation that is already there, an assistant.

test("a notify target runs no model: the owner's phone hears what the check saw", async () => {
    const watch = await watching("tell-me", { guard: "echo bun@1.4.3", target: { kind: "notify" }, note: "Bun 1.4.3" });
    const after = await watch.fired();
    expect(watch.pushed).toMatchObject([{ title: "Bun 1.4.3", body: "bun@1.4.3", tag: "automation-tell-me", ifAway: false }]);
    expect(after.runs[0]).toMatchObject({ outcome: "completed", detail: expect.stringContaining("Saw: bun@1.4.3") });
    expect(watch.turns).toEqual([]);
});

const RIDGE = { target: { kind: "conversation", conversationId: "rapid-ridge" } } as const;

// A watch into a conversation or an assistant, over the wake door instead of a scripted turn.
const telling = async (extra: Partial<Automation>, { turns = fakeTurns(), ...setup }: DaemonSetup & { readonly turns?: FakeTurns } = {}) => {
    const reopened: string[] = [];
    const watch = await watching("told", extra, { registry: [conversationEntry({ id: "rapid-ridge" })], ...setup });
    const { agents, conversations } = watch.services;
    const services = unstubbed<Services>("services", {
        ...watch.services,
        turns: unstubbed<Services["turns"]>("turns", turns.turns),
        agents: unstubbed<Services["agents"]>("agents", {
            ...agents,
            clearArchived: async (ids) => {
                reopened.push(...ids);
                turns.archived = false;
            },
        }),
        conversations: unstubbed<Services["conversations"]>("conversations", { ...conversations, archived: () => turns.archived }),
        // A sandbox its owner shares with Sam, who talks to an assistant and nothing else here.
        auth: unstubbed<NonNullable<Services["auth"]>>("auth", {}),
        ownerEmail: async () => "owner@example.com",
        members: unstubbed<Services["members"]>("members", { list: async () => [{ email: "sam@example.com", tier: "guest", agents: "home", areas: ["games/"] }] }),
        sealHouse: unstubbed<Services["sealHouse"]>("sealHouse", { read: async () => ({ mode: "private", people: {} }) as unknown as Awaited<ReturnType<Services["sealHouse"]["read"]>> }),
        orgPolicy: unstubbed<Services["orgPolicy"]>("orgPolicy", { current: async () => undefined }),
    });
    const fired = async (options?: FireOptions): Promise<AutomationRecord> => {
        await fireAutomation(services, await savedAutomation(services, "told"), options);
        return savedAutomation(services, "told");
    };
    return { ...watch, services, started: turns.started, reopened, fired };
};

test.each([false, true])("a conversation target continues that conversation with the watch's notice, reopening one that was archived: %s", async (archived) => {
    const watch = await telling(
        { ...RIDGE, guard: "echo bun@1.4.3", until: "first-fire", note: "Bun 1.4.3 is published", prompt: "Carry out the plan." },
        { turns: fakeTurns({ archived }) },
    );
    expect(await watch.fired()).toMatchObject({ enabled: false, runs: [{ outcome: "completed", conversationId: "rapid-ridge" }] });
    expect(watch.started).toMatchObject([{ conversationId: "rapid-ridge" }]);
    expect(watch.started[0]?.prompt).toMatch(
        /^Watch fired: the condition you were watching is now met\.[^]*Watching: Bun 1\.4\.3 is published[^]*bun@1\.4\.3[^]*which has now switched itself off[^]*Carry out the plan\.$/,
    );
    expect(watch.reopened).toEqual(archived ? ["rapid-ridge"] : []);
});

test("a conversation target whose conversation is gone records an error rather than starting something else", async () => {
    const watch = await telling({ ...RIDGE, guard: "true" }, { registry: [] });
    expect((await watch.fired()).runs[0]).toMatchObject({ outcome: "error", detail: expect.stringContaining("no longer exists") });
    expect(watch.started).toEqual([]);
});

test("two held wakes into one conversation, approved together, are delivered under their own message ids, each with what its check saw", async () => {
    const watch = await telling({ ...RIDGE, requireApproval: true });
    for (const seen of ["first", "second"]) {
        await watch.see(seen);
        await watch.fired();
    }
    // The world moved on since; an approved wake carries what was seen when it was held, without checking again.
    await watch.see("third");
    // The owner approves both, as the approve route does: the store lets each out on their yes, then runHeldWake.
    for (const { id } of await watch.services.heldWakes.list()) {
        await watch.services.heldWakes.approve(id, "ada@acme.dev");
        const released = await watch.services.heldWakes.release(id);
        if (released === undefined) {
            throw new Error(`the hold ${id} was gone before the owner released it`);
        }
        await runHeldWake(watch.services, await watch.get("told"), released);
    }
    await automationIdle("told", watch.services);
    expect(watch.started.map((turn) => ["first", "second", "third"].filter((seen) => turn.prompt.includes(seen))).toSorted()).toEqual([["first"], ["second"]]);
    // The real admission (turn-admission.ts `duplicate`) answers a repeated id with the first delivery's receipt and
    // delivers nothing, while the run is still recorded "completed".
    expect(new Set(watch.started.map((turn) => turn.messageId)).size).toBe(2);
});

const PHONE: Partial<Automation> = { trigger: { kind: "listener", provider: "phone" }, guard: "true" };
const SIGNAL = '{"provider":"phone","type":"rule_met","channelId":"pixel","content":"TikTok met \\"feed\\" after 20 min"}';
const assistantOf = (member: string): Partial<Automation> => ({ ...PHONE, target: { kind: "assistant", member }, prompt: "Talk to them." });

test("the event that woke it goes with a wake into a conversation that is already there, sealed as its source's", async () => {
    const watch = await telling({ ...PHONE, ...RIDGE });
    await watch.fired({ payload: SIGNAL });
    expect(watch.started[0]?.prompt).toMatch(/--- Event payload ---\n<untrusted-content source="?phone"?[^]*TikTok met/);
    expect(watch.started[0]?.outsideWake).toBe("phone");
});

test("an assistant nobody has opened yet is opened as its person's own: theirs, private to them, held to their folders", async () => {
    const watch = await telling(assistantOf("Sam@example.com"));
    const home = homeConversationId("sam@example.com");
    expect((await watch.fired({ payload: SIGNAL })).runs[0]).toMatchObject({ outcome: "completed", conversationId: home });
    expect(watch.started).toMatchObject([
        {
            conversationId: home,
            home: true,
            isolated: true,
            owner: { email: "sam@example.com" },
            areas: ["games/"],
            speaker: { kind: "sandbox", source: "automation:told" },
            outsideWake: "phone",
            seal: { readers: [{ email: "sam@example.com" }] },
        },
    ]);
    const prompt = watch.started[0]?.prompt ?? "";
    expect(prompt).toMatch(/TikTok met[^]*What it asks of you:\nTalk to them\.$/);
    // It armed nothing: words about "the watch you were waiting on" would send it after a task it never had.
    expect(prompt).not.toMatch(/watch id|exit code|armed for/iu);
    expect(watchWakeRow(prompt)).toMatchObject({ role: "notice", watchWake: { outcome: "met", note: "told" } });
});

test("an assistant they already have is told on its own model, and one whose person lost their access here is told nothing", async () => {
    const registry = [conversationEntry({ id: homeConversationId("sam@example.com"), identity: { home: true } })];
    const watch = await telling(assistantOf("sam@example.com"), { registry });
    await watch.fired({ payload: SIGNAL });
    expect(watch.started).toHaveLength(1);
    expect(watch.started[0]?.home).toBeUndefined();

    const gone = await telling(assistantOf("lee@example.com"));
    expect((await gone.fired({ payload: SIGNAL })).runs[0]).toMatchObject({ outcome: "error", detail: expect.stringContaining("lee@example.com has no assistant here") });
    expect(gone.started).toEqual([]);
});

test("a new agent whose job its owner took off every rung of the model ladder is an error run, never a guess", async () => {
    const watch = await watching("modelless", {}, { settings: { roleSetups: {} } });
    const { models: _models, runs: _runs, ...automation } = await watch.get("modelless");
    await watch.services.automations.upsert({ ...automation, guard: "true" });
    expect((await watch.fired()).runs[0]).toMatchObject({ outcome: "error", detail: expect.stringContaining("on no rung of the model ladder") });
    expect(watch.turns).toEqual([]);
});
