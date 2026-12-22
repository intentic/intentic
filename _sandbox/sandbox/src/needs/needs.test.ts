import type { AgentNeed, Need, NeedRaise, NeedSubject, NeedTold } from "@intentic/sandbox-contract/schemas/needs";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { memoryNeedsStore } from "./needs-store.testing.js";
import type { TurnStanding } from "../conversations/actor/turn-standing.js";
import type { Answered, Met, NeedKindHandler, NeedKinds, Resolved } from "./need-kinds.js";
import { createNeeds, type NeedsDeps, onePassAtATime } from "./needs.js";

// The lifecycle every kind shares, driven through a fake kind: an ask is answered on its call when a person is quick,
// kept when they are not, and its answer reaches the conversation by itself, however the turn stands by then.

const SUBJECT: NeedSubject = { kind: "secret", name: "OPENAI_API_KEY" };
const STANDING: TurnStanding = {
    at: 0,
    unattended: false,
    role: undefined,
    granted: [],
    withheldByRole: [],
    withheldByGate: [],
    withheldByReach: [],
    fence: undefined,
    powers: { files: "write", shell: true, code: true, web: true, browser: true, delegate: true, sandbox: true },
    runtime: "claude-code",
    secrets: "masked",
};

interface FakeKind {
    resolved: Resolved;
    // What check() answers; set it to meet an open need at the next check.
    met: Met | undefined;
    answered: Answered;
    nextTurn: boolean;
    agentMayClose: boolean;
    declinedCalls: string[];
}

const fakeKind = (state: FakeKind): NeedKindHandler => ({
    resolve: async () => state.resolved,
    check: async () => state.met,
    answer: async () => state.answered,
    declined: async (need) => {
        state.declinedCalls.push(need.id);
    },
    agentMayClose: () => state.agentMayClose,
    nextTurn: () => state.nextTurn,
    key: (subject) => JSON.stringify(subject),
});

interface Harness {
    readonly deps: NeedsDeps;
    readonly kind: FakeKind;
    readonly drawn: Need[];
    readonly shown: { conversationId: string; needs: readonly AgentNeed[] }[];
    readonly notified: Need[];
    readonly settled: Need[];
    readonly steered: { conversationId: string; prompt: string }[];
    readonly woken: { conversationId: string; prompt: string }[];
    readonly settings: { continueWhenMet: boolean; live: boolean; steerable: boolean; standing: TurnStanding | undefined };
    readonly endTurn: (conversationId: string) => void;
}

const harness = (): Harness => {
    const kind: FakeKind = {
        resolved: { kind: "raise", subject: SUBJECT, title: "The OPENAI_API_KEY secret" },
        met: undefined,
        answered: { status: "met", result: "Stored under OPENAI_API_KEY.", use: ["Write {{secret:OPENAI_API_KEY}} in a command."] },
        nextTurn: false,
        agentMayClose: false,
        declinedCalls: [],
    };
    const drawn: Need[] = [];
    const shown: Harness["shown"] = [];
    const notified: Need[] = [];
    const settled: Need[] = [];
    const steered: Harness["steered"] = [];
    const woken: Harness["woken"] = [];
    const settings: Harness["settings"] = { continueWhenMet: true, live: true, steerable: true, standing: STANDING };
    const ended = new Set<(conversationId: string) => void>();
    const handler = fakeKind(kind);
    const kinds: NeedKinds = {
        capability: handler,
        secret: handler,
        grant: handler,
        release: handler,
        environment: handler,
        automation: handler,
        instruction: handler,
        "host-power": { ...handler, tellsAgent: false },
        "wsl-memory": { ...handler, tellsAgent: false },
        "phone-rules": handler,
        claim: handler,
        route: handler,
        redirect: { ...handler, wakesOn: "declined" },
        deploy: handler,
        contact: handler,
        "contact-pair": handler,
        queued: handler,
        asked: handler,
    };
    let next = 0;
    const deps: NeedsDeps = {
        store: memoryNeedsStore(),
        kinds,
        logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
        raisingConversation: (named) => named ?? "conv-sole",
        standingOf: () => settings.standing,
        isLive: () => settings.live,
        draw: (need) => drawn.push(need),
        show: (conversationId, needs) => shown.push({ conversationId, needs }),
        notify: (need) => notified.push(need),
        settled: (need) => settled.push(need),
        steer: async (conversationId, prompt) => {
            if (!settings.steerable) {
                return false;
            }
            steered.push({ conversationId, prompt });
            return true;
        },
        wake: async (conversationId, prompt): Promise<NeedTold> => {
            woken.push({ conversationId, prompt });
            return settings.live ? "turn" : "queued";
        },
        continueWhenMet: async () => settings.continueWhenMet,
        provideSecret: async (need) => ({ result: `${need.title} is stored.`, use: [] }),
        onTurnEnded: (listener) => {
            ended.add(listener);
            return () => ended.delete(listener);
        },
        pollMs: 60_000,
        newId: () => `need-${(next += 1)}`,
    };
    return {
        deps,
        kind,
        drawn,
        shown,
        notified,
        settled,
        steered,
        woken,
        settings,
        endTurn: (conversationId) => {
            for (const listener of ended) {
                listener(conversationId);
            }
        },
    };
};

const raise = (wait = 0): NeedRaise => ({ ask: { kind: "secret", name: "OPENAI_API_KEY" }, why: "to call the model in the eval script", wait });
const signal = (): AbortSignal => new AbortController().signal;
const settleSoon = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

describe("needs", () => {
    it("answers at once, raising nothing, when the kind says it is already usable", async () => {
        const { deps, kind, drawn } = harness();
        kind.resolved = { kind: "met", message: "OPENAI_API_KEY is stored: write {{secret:OPENAI_API_KEY}}." };
        const needs = createNeeds(deps);
        const answer = await needs.ask({ raise: raise(), conversationId: "conv-1", signal: signal() });
        expect(answer).toEqual({ state: "met", message: "OPENAI_API_KEY is stored: write {{secret:OPENAI_API_KEY}}." });
        expect(drawn).toEqual([]);
        expect(await deps.store.all()).toEqual([]);
    });

    it("refuses with the kind's sentence and raises nothing", async () => {
        const { deps, kind } = harness();
        kind.resolved = { kind: "refused", code: "unknown_capability", message: "No catalog entry is named notion." };
        const answer = await createNeeds(deps).ask({ raise: raise(), conversationId: "conv-1", signal: signal() });
        expect(answer).toEqual({ state: "refused", code: "unknown_capability", message: "No catalog entry is named notion." });
    });

    it("refuses when no conversation can be found to ask in", async () => {
        const { deps } = harness();
        const needs = createNeeds({ ...deps, raisingConversation: () => undefined });
        const answer = await needs.ask({ raise: raise(), conversationId: undefined, signal: signal() });
        expect(answer.state).toBe("refused");
        expect(answer.code).toBe("no_conversation");
    });

    it("keeps an unanswered ask open, draws its card, shows it on the board and tells the devices", async () => {
        const { deps, drawn, shown, notified } = harness();
        const answer = await createNeeds(deps).ask({ raise: raise(0), conversationId: "conv-1", signal: signal() });
        expect(answer.state).toBe("open");
        expect(answer.message).toContain("need need-1");
        expect(answer.message).toContain("The answer reaches this conversation by itself.");
        expect(drawn.map((need) => need.id)).toEqual(["need-1"]);
        expect(notified.map((need) => need.id)).toEqual(["need-1"]);
        expect(shown.at(-1)).toEqual({
            conversationId: "conv-1",
            needs: [{ id: "need-1", kind: "secret", title: "The OPENAI_API_KEY secret", status: "open" }],
        });
        expect(answer.need).toMatchObject({ status: "open", why: "to call the model in the eval script", conversationId: "conv-1" });
    });

    it("answers on the call when a person is quick, and wakes nothing", async () => {
        const { deps, woken, steered } = harness();
        const needs = createNeeds(deps);
        const asking = needs.ask({ raise: raise(30), conversationId: "conv-1", signal: signal() });
        await settleSoon();
        await needs.answer("need-1", { kind: "approve" }, { email: "owner@example.com" });
        const answer = await asking;
        expect(answer.state).toBe("met");
        expect(answer.message).toBe("Stored under OPENAI_API_KEY. Write {{secret:OPENAI_API_KEY}} in a command.");
        expect(woken).toEqual([]);
        expect(steered).toEqual([]);
        expect(await deps.store.get("need-1")).toMatchObject({ status: "met", told: "call", answeredBy: "owner@example.com" });
    });

    it("wakes the conversation with the outcome when the answer comes after the call let go", async () => {
        const { deps, woken, shown } = harness();
        const needs = createNeeds(deps);
        await needs.ask({ raise: raise(0), conversationId: "conv-1", signal: signal() });
        await needs.answer("need-1", { kind: "approve" }, { email: "owner@example.com" });
        expect(woken).toHaveLength(1);
        expect(woken[0]?.conversationId).toBe("conv-1");
        expect(woken[0]?.prompt).toContain("Need met: a person gave you what you asked for.");
        expect(woken[0]?.prompt).toContain("Need id: need-1");
        expect(woken[0]?.prompt).toContain("Write {{secret:OPENAI_API_KEY}} in a command.");
        expect(await deps.store.get("need-1")).toMatchObject({ status: "met", told: "turn" });
        expect(shown.at(-1)).toEqual({ conversationId: "conv-1", needs: [] });
    });

    it("leaves a met need on the card, not in a new turn, when the owner turned continuing off", async () => {
        const { deps, woken, settings } = harness();
        settings.continueWhenMet = false;
        const needs = createNeeds(deps);
        await needs.ask({ raise: raise(0), conversationId: "conv-1", signal: signal() });
        await needs.answer("need-1", { kind: "approve" }, { email: undefined });
        expect(woken).toEqual([]);
        expect((await deps.store.get("need-1"))?.told).toBeUndefined();
    });

    it("tells a live turn about a decline, and wakes a finished conversation for nothing", async () => {
        const { deps, steered, woken, settings, kind } = harness();
        const needs = createNeeds(deps);
        await needs.ask({ raise: raise(0), conversationId: "conv-1", signal: signal() });
        await needs.answer("need-1", { kind: "decline", note: "use the staging key instead" }, { email: "owner@example.com" });
        expect(steered[0]?.prompt).toContain("Need declined");
        expect(steered[0]?.prompt).toContain("They said: use the staging key instead");
        expect(kind.declinedCalls).toEqual(["need-1"]);
        settings.steerable = false;
        kind.resolved = { kind: "raise", subject: { kind: "secret", name: "OTHER_KEY" }, title: "The OTHER_KEY secret" };
        await needs.ask({ raise: { ...raise(0), ask: { kind: "secret", name: "OTHER_KEY" } }, conversationId: "conv-1", signal: signal() });
        await needs.answer("need-2", { kind: "decline" }, { email: undefined });
        expect(woken).toEqual([]);
        expect((await deps.store.get("need-2"))?.told).toBeUndefined();
    });

    it("finds the first need when the same thing is asked again, rather than raising a second", async () => {
        const { deps, drawn } = harness();
        const needs = createNeeds(deps);
        await needs.ask({ raise: raise(0), conversationId: "conv-1", signal: signal() });
        const again = await needs.ask({ raise: raise(0), conversationId: "conv-1", signal: signal() });
        expect(again.need?.id).toBe("need-1");
        expect(drawn).toHaveLength(1);
    });

    it("holds every call waiting on one need, and answers them all when it settles", async () => {
        const { deps } = harness();
        const needs = createNeeds(deps);
        const first = needs.ask({ raise: raise(30), conversationId: "conv-1", signal: signal() });
        await settleSoon();
        const second = needs.ask({ raise: raise(30), conversationId: "conv-1", signal: signal() });
        await settleSoon();
        await needs.answer("need-1", { kind: "approve" }, { email: undefined });
        expect((await first).state).toBe("met");
        expect((await second).state).toBe("met");
    });

    it("answers a declined ask with the decline, not a fresh card", async () => {
        const { deps, drawn } = harness();
        const needs = createNeeds(deps);
        await needs.ask({ raise: raise(0), conversationId: "conv-1", signal: signal() });
        await needs.answer("need-1", { kind: "decline" }, { email: undefined });
        const again = await needs.ask({ raise: raise(0), conversationId: "conv-1", signal: signal() });
        expect(again).toMatchObject({ state: "refused", code: "declined" });
        expect(again.message).toContain("A person declined");
        expect(drawn).toHaveLength(1);
    });

    it("never holds an unattended turn's call, since nobody answers while it runs", async () => {
        const { deps, settings } = harness();
        settings.standing = { ...STANDING, unattended: true };
        const answer = await createNeeds(deps).ask({ raise: raise(60), conversationId: "conv-1", signal: signal() });
        expect(answer.state).toBe("open");
        expect(answer.message).toContain("This turn is unattended");
        expect(answer.need?.unattended).toBe(true);
    });

    it("lets a call go when its shell goes away, and keeps the need", async () => {
        const { deps } = harness();
        const controller = new AbortController();
        const asking = createNeeds(deps).ask({ raise: raise(60), conversationId: "conv-1", signal: controller.signal });
        await settleSoon();
        controller.abort();
        expect((await asking).state).toBe("open");
        expect((await deps.store.get("need-1"))?.status).toBe("open");
    });

    it("continues a conversation once its turn ends, for a need that only mounts on a next turn", async () => {
        const { deps, woken, kind, endTurn, settings } = harness();
        kind.nextTurn = true;
        const needs = createNeeds(deps);
        const stop = needs.start();
        await needs.ask({ raise: raise(0), conversationId: "conv-1", signal: signal() });
        await needs.answer("need-1", { kind: "grant", role: "writer" }, { email: undefined });
        expect(woken).toEqual([]);
        settings.live = false;
        endTurn("conv-1");
        await settleSoon();
        expect(woken.map((wake) => wake.conversationId)).toEqual(["conv-1"]);
        expect((await deps.store.get("need-1"))?.told).toBe("queued");
        stop();
    });

    it("meets an open need the moment the world does, and says so to a call still holding", async () => {
        const { deps, kind } = harness();
        const needs = createNeeds(deps);
        const asking = needs.ask({ raise: raise(30), conversationId: "conv-1", signal: signal() });
        await settleSoon();
        kind.met = { result: 'GitHub is connected as "github".', use: [] };
        needs.recheck();
        const answer = await asking;
        expect(answer).toMatchObject({ state: "met", message: 'GitHub is connected as "github".' });
    });

    it("moves a need to working on a yes still being carried out, and keeps it open", async () => {
        const { deps, kind, shown } = harness();
        kind.answered = { status: "working" };
        const needs = createNeeds(deps);
        await needs.ask({ raise: raise(0), conversationId: "conv-1", signal: signal() });
        const need = await needs.answer("need-1", { kind: "accept" }, { email: "owner@example.com" });
        expect(need.status).toBe("working");
        expect(shown.at(-1)?.needs.map((entry) => entry.status)).toEqual(["working"]);
    });

    it("refuses an answer the kind will not take, and leaves the need waiting", async () => {
        const { deps, kind } = harness();
        kind.answered = { refused: "Only bob@example.com can release this." };
        const needs = createNeeds(deps);
        await needs.ask({ raise: raise(0), conversationId: "conv-1", signal: signal() });
        await expect(needs.answer("need-1", { kind: "release" }, { email: "eve@example.com" })).rejects.toThrow("Only bob@example.com can release this.");
        expect((await deps.store.get("need-1"))?.status).toBe("open");
    });

    it("withdraws a need without telling anyone, and refuses another conversation's", async () => {
        const { deps, woken, steered } = harness();
        const needs = createNeeds(deps);
        await needs.ask({ raise: raise(0), conversationId: "conv-1", signal: signal() });
        await expect(needs.withdraw("need-1", "conv-2")).rejects.toThrow("raised by another conversation");
        const withdrawn = await needs.withdraw("need-1", "conv-1");
        expect(withdrawn.status).toBe("cancelled");
        expect(woken).toEqual([]);
        expect(steered).toEqual([]);
    });

    it("lets the agent close a need as met on its own word only where its kind allows, telling nobody and never again at boot", async () => {
        const { deps, kind, woken, steered, shown } = harness();
        const needs = createNeeds(deps);
        const open = await needs.ask({ raise: raise(0), conversationId: "conv-1", signal: signal() });
        expect(open.message).not.toContain("needs done");
        await expect(needs.done("need-1", "conv-1", "retried")).rejects.toThrow("`needs cancel need-1` withdraws it");
        kind.agentMayClose = true;
        expect((await needs.ask({ raise: raise(0), conversationId: "conv-1", signal: signal() })).message).toContain('`needs done need-1 --how "');
        await expect(needs.done("need-1", "conv-2", "retried")).rejects.toThrow("raised by another conversation");
        const done = await needs.done("need-1", "conv-1", "  the purge   answered 200 ");
        expect(done).toMatchObject({ status: "met", byAgent: true, told: "call", outcome: "The agent confirmed it works: the purge answered 200" });
        expect(done.answeredBy).toBeUndefined();
        expect(shown.at(-1)?.needs).toEqual([]);
        createNeeds(deps).start()();
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(woken).toEqual([]);
        expect(steered).toEqual([]);
    });

    it("stores a secret need's value through its kind and meets it, never echoing the value", async () => {
        const { deps, woken } = harness();
        const needs = createNeeds(deps);
        await needs.ask({ raise: raise(0), conversationId: "conv-1", signal: signal() });
        const met = await needs.provide("need-1", "sk-live-value-never-echoed", { email: "owner@example.com" });
        expect(met).toMatchObject({ status: "met", outcome: "The OPENAI_API_KEY secret is stored.", answeredBy: "owner@example.com" });
        expect(JSON.stringify(await deps.store.all())).not.toContain("sk-live-value-never-echoed");
        expect(woken[0]?.prompt).not.toContain("sk-live-value-never-echoed");
    });

    it("says at boot what a restart interrupted: a met need nobody was told of", async () => {
        const { deps, woken, settings } = harness();
        settings.live = false;
        await deps.store.put({
            id: "need-9",
            conversationId: "conv-3",
            subject: SUBJECT,
            title: "The OPENAI_API_KEY secret",
            status: "met",
            outcome: "Stored under OPENAI_API_KEY.",
            createdAt: Date.now() - 2_000,
            updatedAt: Date.now() - 1_000,
        });
        const stop = createNeeds(deps).start();
        await settleSoon();
        expect(woken.map((wake) => wake.conversationId)).toEqual(["conv-3"]);
        expect((await deps.store.get("need-9"))?.told).toBe("queued");
        stop();
    });
});

// Seen rather than asked: the person's own browser's `ask_access` (webext-peer.ts) puts its card up through here.
test("a need the harness saw asked is drawn like any other and never held, and the same ask again is the card already up", async () => {
    const { deps, drawn, shown, notified, kind, woken } = harness();
    const needs = createNeeds(deps);
    const site: NeedSubject = { kind: "grant", subject: "site", what: "github.com", label: "github.com" };
    const first = await needs.observe("conv-web", site, "Allow github.com in your browser", "to read the PR checks");
    expect(first).toEqual({
        id: "need-1",
        conversationId: "conv-web",
        subject: site,
        title: "Allow github.com in your browser",
        why: "to read the PR checks",
        status: "open",
        createdAt: first.createdAt,
        updatedAt: first.createdAt,
    });
    expect(drawn.map((need) => need.id)).toEqual(["need-1"]);
    expect(notified.map((need) => need.id)).toEqual(["need-1"]);
    expect(shown.at(-1)).toEqual({ conversationId: "conv-web", needs: [{ id: "need-1", kind: "grant", title: "Allow github.com in your browser", status: "open" }] });
    expect((await needs.observe("conv-web", site, "Allow github.com in your browser")).id).toBe("need-1");
    expect(drawn).toHaveLength(1);
    // Met by the world (the browser allowed it): the conversation hears it, as for any need nobody's call held.
    kind.met = { result: "github.com is allowed in the person's browser.", use: [] };
    needs.recheck();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await needs.get("need-1"))?.status).toBe("met");
    expect(woken.map((wake) => wake.conversationId)).toEqual(["conv-web"]);
});

// Polls `done` on short ticks until it holds; the passes under test run on the event loop, not on a clock.
const until = async (done: () => Promise<boolean>): Promise<void> => {
    for (let tick = 0; tick < 200; tick += 1) {
        if (await done()) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("never held");
};

test("a world change checks open needs at once, reading what it brought rather than asking afresh", async () => {
    const h = harness();
    const passes: boolean[] = [];
    let worldMoved: (() => void) | undefined;
    const needs = createNeeds({
        ...h.deps,
        beginCheckPass: (fresh) => void passes.push(fresh),
        subscribeWorldChanges: (recheck) => {
            worldMoved = recheck;
            return () => undefined;
        },
    });
    const stop = needs.start();
    await needs.ask({ raise: raise(), conversationId: "conv-1", signal: signal() });
    await until(async () => passes.length >= 2);
    // The first pass asks the world afresh; the timer (a minute here) has not fired.
    expect(passes[0]).toBe(true);
    const before = passes.length;
    h.kind.met = { result: "Done.", use: [] };
    worldMoved?.();
    await until(async () => (await h.deps.store.get("need-1"))?.status === "met");
    expect(passes.slice(before)).toEqual([false]);
    stop();
});

describe("the fallback timer", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test("its pass asks the world afresh, while a need is open", async () => {
        const h = harness();
        const passes: boolean[] = [];
        const needs = createNeeds({ ...h.deps, pollMs: 1_000, beginCheckPass: (fresh) => void passes.push(fresh) });
        const stop = needs.start();
        await needs.ask({ raise: raise(), conversationId: "conv-1", signal: signal() });
        await advanceTimersByTimeAsync(0);
        const before = passes.length;
        await advanceTimersByTimeAsync(3_000);
        stop();
        expect(passes.slice(before)).toEqual([true, true, true]);
    });

    test("with no need open it never wakes, and it stops once the last one closes", async () => {
        const h = harness();
        const passes: boolean[] = [];
        const needs = createNeeds({ ...h.deps, pollMs: 1_000, beginCheckPass: (fresh) => void passes.push(fresh) });
        const stop = needs.start();
        await advanceTimersByTimeAsync(10_000);
        // The boot pass alone: nothing is open, so nothing is asked again.
        expect(passes).toEqual([true]);

        await needs.ask({ raise: raise(), conversationId: "conv-1", signal: signal() });
        await advanceTimersByTimeAsync(1_000);
        const raised = passes.length;
        expect(raised).toBeGreaterThan(1);

        await needs.withdraw("need-1", "conv-1");
        // One more tick finds nothing open and stops the timer.
        await advanceTimersByTimeAsync(1_000);
        const closed = passes.length;
        await advanceTimersByTimeAsync(10_000);
        stop();
        expect(passes.length).toBe(closed);
    });
});

test("a pass a stored value starts never settles the need being provided, so who answered it is kept", async () => {
    const h = harness();
    let worldMoved: (() => void) | undefined;
    let storing: (() => void) | undefined;
    const stored = new Promise<void>((resolve) => {
        storing = resolve;
    });
    const needs = createNeeds({
        ...h.deps,
        subscribeWorldChanges: (recheck) => {
            worldMoved = recheck;
            return () => undefined;
        },
        // The store's change event fires mid-provide, as the real store's does on its write.
        provideSecret: async (need) => {
            h.kind.met = { result: "Stored.", use: [] };
            worldMoved?.();
            await stored;
            return { result: `${need.title} is stored.`, use: [] };
        },
    });
    const stop = needs.start();
    await needs.ask({ raise: raise(), conversationId: "conv-1", signal: signal() });
    const provided = needs.provide("need-1", "***", { email: "owner@example.com" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await h.deps.store.get("need-1"))?.status).toBe("open");
    storing?.();
    await provided;
    expect((await h.deps.store.get("need-1"))?.answeredBy).toBe("owner@example.com");
    stop();
});

test("a need answered is said settled once, as it stops waiting", async () => {
    const { deps, settled } = harness();
    const needs = createNeeds(deps);
    const { state } = await needs.ask({ raise: raise(0), conversationId: "conv-1", signal: signal() });
    expect(state).toBe("open");
    expect(settled).toEqual([]);

    await needs.answer("need-1", { kind: "accept" }, { email: "user@example.com" });
    expect(settled.map((need) => [need.id, need.status])).toEqual([["need-1", "met"]]);
});

// The failure this guards: a recheck asked for while a pass was reading was dropped, so a card raised after that pass
// listed the needs, or whose world changed after it was read, stayed open until the next tick.
test("a check asked for while one runs is not dropped: one more pass follows, shared by every call made meanwhile", async () => {
    const gates: (() => void)[] = [];
    let passes = 0;
    const check = onePassAtATime(async () => {
        passes += 1;
        await new Promise<void>((resolve) => gates.push(resolve));
    });
    const first = check();
    const during = [check(), check()];
    expect(passes).toBe(1);
    gates.shift()?.();
    await first;
    // The pass the calls made during the first one wait on has started, and only one.
    await Promise.resolve();
    expect(passes).toBe(2);
    gates.shift()?.();
    await Promise.all(during);
    expect(passes).toBe(2);
});

test("a pass that fails answers its own calls with the failure, and the pass queued behind it still runs", async () => {
    let passes = 0;
    let fail = true;
    let release: () => void = () => undefined;
    const check = onePassAtATime(async () => {
        passes += 1;
        await new Promise<void>((resolve) => {
            release = resolve;
        });
        if (fail) {
            fail = false;
            throw new Error("store unreadable");
        }
    });
    const first = check();
    const after = check();
    release();
    expect(await first.then(() => "resolved", (error: unknown) => (error instanceof Error ? error.message : String(error)))).toBe("store unreadable");
    await Promise.resolve();
    release();
    await after;
    expect(passes).toBe(2);
});

// (2026-11-22) A need the sandbox raises for a person about the conversation, never for its agent (`tellsAgent`: a
// host-power card): however it ends, no turn is steered or woken, since a woken turn would run the booked work early.
describe("a need the agent never hears of", () => {
    const POWER: NeedSubject = { kind: "host-power", device: "rog", findings: [{ id: "lid-close", fixable: true, text: "Closing the lid sleeps it." }], dueAt: 1 };

    it("wakes nothing and steers nothing when it is met, declined or met by the world, and leaves it untold", async () => {
        const { deps, woken, steered, notified, drawn, kind } = harness();
        const needs = createNeeds(deps);
        const approved = await needs.observe("conv-1", POWER, "rog would sleep through work booked here");
        expect(drawn).toHaveLength(1);
        expect(notified).toHaveLength(1);
        await needs.answer(approved.id, { kind: "approve" }, { email: "owner@example.com", maintainer: true });
        const declined = await needs.observe("conv-2", POWER, "rog would sleep through work booked here");
        await needs.answer(declined.id, { kind: "decline" }, { email: "owner@example.com", maintainer: true });
        const fixed = await needs.observe("conv-3", POWER, "rog would sleep through work booked here");
        kind.met = { result: "rog's settings no longer stop work left running on it.", use: [] };
        await needs.recheck();
        expect(woken).toEqual([]);
        expect(steered).toEqual([]);
        // By id, not as listed: the store lists newest first, and the three are a millisecond apart only on a slow run.
        const ended = (await deps.store.all()).map((need) => [need.id, need.status, need.told]);
        expect(ended.toSorted(([left], [right]) => String(left).localeCompare(String(right)))).toEqual([
            [approved.id, "met", undefined],
            [declined.id, "declined", undefined],
            [fixed.id, "met", undefined],
        ]);
    });

    it("is passed over at boot rather than told, and waits for no turn to end", async () => {
        const { deps, woken, kind, endTurn } = harness();
        kind.nextTurn = true;
        await deps.store.put({ id: "need-9", conversationId: "conv-3", subject: POWER, title: "rog would sleep", status: "met", createdAt: 1, updatedAt: 2 });
        const stop = createNeeds(deps).start();
        await settleSoon();
        endTurn("conv-3");
        await settleSoon();
        expect(woken).toEqual([]);
        stop();
    });

    it("is left out of what the agent lists, and is not the agent's to withdraw or close", async () => {
        const { deps } = harness();
        const needs = createNeeds(deps);
        const card = await needs.observe("conv-1", POWER, "rog would sleep through work booked here");
        expect(await needs.mine("conv-1")).toEqual([]);
        expect(await needs.list({ conversationId: "conv-1" })).toHaveLength(1);
        await expect(needs.withdraw(card.id, "conv-1")).rejects.toThrow("not one this conversation asked");
        await expect(needs.done(card.id, "conv-1", "it works")).rejects.toThrow("not one this conversation asked");
        expect((await deps.store.get(card.id))?.status).toBe("open");
    });
});

// (2026-11-25) A need whose no is what sets the conversation going (`wakesOn: "declined"`, a redirect): kept here, the
// person wants the agent to get on with their message, so a finished conversation is woken for it; sent on to another
// sandbox, nothing is left to do here, so a yes wakes nothing, at the answer or at boot.
describe("a need that wakes on a decline", () => {
    const REDIRECT: NeedSubject = { kind: "redirect", target: "bbbbbbbbbbbb", targetName: "ops", person: "ada@acme.test", words: "fix the login bug" };

    it("wakes the conversation for a no, live turn or not, with the decline's words", async () => {
        const { deps, woken, steered, settings } = harness();
        settings.live = false;
        const needs = createNeeds(deps);
        const kept = await needs.observe("conv-1", REDIRECT, "Send this message on to ops");
        await needs.answer(kept.id, { kind: "decline", note: "do it here" }, { email: "ada@acme.test" });
        expect(steered).toEqual([]);
        expect(woken).toHaveLength(1);
        expect(woken[0]?.prompt).toContain("Need declined");
        expect(woken[0]?.prompt).toContain("They said: do it here");
        expect((await deps.store.get(kept.id))?.told).toBe("queued");
    });

    it("wakes nothing for a yes, and passes it over at boot", async () => {
        const { deps, woken, steered } = harness();
        const needs = createNeeds(deps);
        const sent = await needs.observe("conv-1", REDIRECT, "Send this message on to ops");
        await needs.answer(sent.id, { kind: "approve" }, { email: "ada@acme.test" });
        expect((await deps.store.get(sent.id))?.status).toBe("met");
        await deps.store.put({ id: "need-9", conversationId: "conv-2", subject: REDIRECT, title: "Send this message on to ops", status: "met", createdAt: 1, updatedAt: 2 });
        const stop = createNeeds(deps).start();
        await settleSoon();
        expect(woken).toEqual([]);
        expect(steered).toEqual([]);
        stop();
    });
});
