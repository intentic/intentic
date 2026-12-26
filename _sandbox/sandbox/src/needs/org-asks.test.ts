import type { Need, NeedKind, NeedTold } from "@intentic/sandbox-contract/schemas/needs";
import type { OrgAsk, OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import type { Answered, NeedKindHandler, NeedKinds } from "./need-kinds.js";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { createNeeds } from "./needs.js";
import { memoryNeedsStore } from "./needs-store.testing.js";

/* WHAT AN AGENT ASKS FOR AND THE ORGANISATION HOLDS: the card waits for the organisation's admins, their answer arrives with
 * the policy and does what it says, and nobody here can say yes in their place. */

const ORG = "Urząd Gminy";
const CLERK = "clerk@gmina.test";
const IT = "it@gmina.test";

const ASKS = {
    environment: { kind: "environment", tool: "ffmpeg", steps: "RUN true" },
    secret: { kind: "secret", name: "OPENAI_API_KEY" },
} as const;

const policyWith = (asks: readonly OrgAsk[], sections: OrgPolicy["sections"] = { environment: "locked", secrets: "locked" }): OrgPolicy => ({
    orgId: "org-1",
    orgName: ORG,
    version: 1,
    sections,
    admins: [IT],
    asks: [...asks],
});

const askOf = (need: string, answer: Partial<OrgAsk> = {}): OrgAsk => ({
    id: `ask-${need}`,
    section: "environment",
    need,
    title: "Add ffmpeg",
    by: CLERK,
    at: "2026-12-26T10:00:00.000Z",
    ...answer,
});

const harness = () => {
    const state = { policy: policyWith([]), refuses: undefined as string | undefined, breaks: false, live: false, away: false };
    const asked: string[] = [];
    const withdrawn: string[] = [];
    const back = Promise.withResolvers<void>();
    const done: string[] = [];
    const notified: string[] = [];
    const told: string[] = [];
    const handler = (kind: "environment" | "secret"): NeedKindHandler => ({
        resolve: async () => ({ kind: "raise", subject: ASKS[kind], title: kind === "environment" ? "Add ffmpeg" : "Set OPENAI_API_KEY" }),
        check: async () => undefined,
        answer: async (need): Promise<Answered> => {
            if (state.breaks) {
                throw new Error("the overlay is unreadable");
            }
            done.push(`approve ${need.id}`);
            return { status: "met", result: "ffmpeg is in", use: [] };
        },
        nextTurn: () => false,
        key: (subject) => JSON.stringify(subject),
    });
    // SAFETY: the two kinds an organisation can hold are the only ones these tests raise.
    const kinds = { environment: handler("environment"), secret: handler("secret") } as unknown as NeedKinds;
    const store = memoryNeedsStore();
    let next = 0;
    const holds = (kind: NeedKind) => (kind === "secret" ? "secrets" : "environment");
    const needs = createNeeds({
        store,
        kinds,
        logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
        raisingConversation: (named) => named,
        standingOf: () => undefined,
        isLive: () => state.live,
        draw: () => undefined,
        show: () => undefined,
        notify: (need) => notified.push(need.id),
        settled: () => undefined,
        steer: async (_id, prompt) => {
            if (state.live) {
                told.push(prompt);
            }
            return state.live;
        },
        wake: async (_id, prompt): Promise<NeedTold> => {
            told.push(prompt);
            return "turn";
        },
        continueWhenMet: async () => true,
        provideSecret: async () => ({ result: "OPENAI_API_KEY is set", use: [] }),
        approvesUnasked: () => true,
        org: {
            holder: async (kind) => (state.policy.sections[holds(kind)] === "locked" ? { org: ORG, section: holds(kind) } : undefined),
            administers: async (email) => email === IT,
            ask: async (need, section) => {
                asked.push(`${section}: ${need.title} (${need.id})`);
                return state.refuses === undefined ? undefined : { refused: state.refuses };
            },
            withdraw: async (id) => {
                withdrawn.push(id);
                return state.away ? { refused: "ECONNREFUSED", unheard: true } : undefined;
            },
            heard: () => back.promise,
        },
        onTurnEnded: () => () => undefined,
        pollMs: 60_000,
        newId: () => `need-${(next += 1)}`,
    });
    const arrives = async (policy: OrgPolicy): Promise<void> => {
        state.policy = policy;
        await needs.orgAnswered(policy);
    };
    const ask = (kind: keyof typeof ASKS) => needs.ask({ raise: { ask: ASKS[kind] }, conversationId: "conv-1", signal: new AbortController().signal });
    return { state, needs, store, ask, arrives, asked, withdrawn, back, done, notified, told };
};

const statusOf = async ({ store }: ReturnType<typeof harness>, id = "need-1"): Promise<Need | undefined> => store.get(id);

it("puts the card before the admins at once, holding no call open and telling nobody here to answer", async () => {
    const world = harness();
    // No `wait`: a person is waited for by default, an organisation's admins are not.
    expect(await world.ask("environment")).toMatchObject({ state: "open", need: { org: ORG }, message: expect.stringContaining("do not wait for them") });
    expect(world.asked).toEqual(["environment: Add ffmpeg (need-1)"]);
    expect([world.done, world.notified]).toEqual([[], []]);
});

it("carries an admin's yes to a tool out as theirs, once", async () => {
    const world = harness();
    await world.ask("environment");
    const answered = policyWith([askOf("need-1", { answer: "once", answeredBy: IT })]);
    await world.arrives(policyWith([askOf("need-1")]));
    expect((await statusOf(world))?.status).toBe("open");
    await world.arrives(answered);
    await world.arrives(answered);
    expect(world.done).toEqual(["approve need-1"]);
    expect(await statusOf(world)).toMatchObject({ status: "met", answeredBy: IT });
    expect(world.told).toHaveLength(1);
});

it("hands a secret an admin allowed to the people here, whose value never leaves the sandbox", async () => {
    const world = harness();
    await world.ask("secret");
    await expect(world.needs.provide("need-1", "sk-1", { email: CLERK })).rejects.toMatchObject({ code: "forbidden", message: expect.stringContaining(ORG) });
    await world.arrives(policyWith([askOf("need-1", { section: "secrets", answer: "once", answeredBy: IT })]));
    const freed = await statusOf(world);
    expect([freed?.status, freed?.org, freed?.orgAllowed, world.notified]).toEqual(["open", undefined, true, ["need-1"]]);
    // The section is as locked as it was, and this one goes through.
    expect(await world.needs.provide("need-1", "sk-1", { email: CLERK })).toMatchObject({ status: "met", answeredBy: CLERK });
});

// The agent was told the answer reaches it by itself. In the lab it did not (2026-12-26): a turn that had ended was left
// as it was, and an admin's no given an hour later on the organisation's page was heard by nobody.
it.each([
    ["while its turn runs", true],
    ["after its turn has ended", false],
])("declines with the admin's own words, which the agent hears %s", async (_when, live) => {
    const world = harness();
    world.state.live = live;
    await world.ask("environment");
    await world.arrives(policyWith([askOf("need-1", { answer: "declined", answeredBy: IT, note: "use the one on the server" })]));
    expect(await statusOf(world)).toMatchObject({ status: "declined", answeredBy: IT, outcome: expect.stringContaining("use the one on the server") });
    expect(world.told).toEqual([expect.stringContaining("use the one on the server")]);
});

it("wakes nobody for a no pressed on the card itself, by whoever is looking at it", async () => {
    const world = harness();
    await world.ask("environment");
    await world.needs.answer("need-1", { kind: "decline" }, { email: CLERK });
    expect([(await statusOf(world))?.status, world.told, world.withdrawn]).toEqual(["declined", [], ["need-1"]]);
});

it("frees the card when the section opens for any other reason", async () => {
    const world = harness();
    await world.ask("environment");
    await world.arrives(policyWith([], {}));
    const freed = await statusOf(world);
    expect([freed?.status, freed?.org, world.done]).toEqual(["open", undefined, []]);
    expect(await world.needs.answer("need-1", { kind: "approve" }, { email: CLERK })).toMatchObject({ status: "met" });
});

it("lets an admin who works here answer on the card, and takes the ask back from the others", async () => {
    const world = harness();
    await world.ask("environment");
    await expect(world.needs.answer("need-1", { kind: "approve" }, { email: CLERK })).rejects.toMatchObject({ code: "forbidden" });
    expect(await world.needs.answer("need-1", { kind: "approve" }, { email: IT })).toMatchObject({ status: "met", answeredBy: IT });
    expect(world.withdrawn).toEqual(["need-1"]);
});

it("takes the ask back when the agent no longer needs it", async () => {
    const world = harness();
    await world.ask("environment");
    await world.needs.withdraw("need-1", "conv-1");
    expect(world.withdrawn).toEqual(["need-1"]);
});

describe("an ask the platform did not hear is over", () => {
    beforeEach(() => void jest.useFakeTimers());
    afterEach(() => void jest.useRealTimers());

    it("is taken back again once the platform answers, and no more after", async () => {
        const world = harness();
        await world.ask("environment");
        world.state.away = true;
        await world.needs.withdraw("need-1", "conv-1");
        await advanceTimersByTimeAsync(600_000);
        expect(world.withdrawn).toEqual(["need-1"]);
        world.state.away = false;
        world.back.resolve();
        await advanceTimersByTimeAsync(600_000);
        expect(world.withdrawn).toEqual(["need-1", "need-1"]);
    });

    // A platform that hung keeps the ask it was sent, and here nothing was raised: an admin would answer nobody (lab, 2026-12-26).
    it("is taken back when the organisation's page still carries it with no card here, once a card on its way would be kept", async () => {
        const world = harness();
        const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
        const said = (need: string, ms: number, answer: Partial<OrgAsk> = {}): OrgAsk => askOf(need, { at: ago(ms), ...answer });
        await world.arrives(policyWith([said("need-old", 3_600_000), said("need-kept", 1_000), said("need-1", 1_000), said("need-no", 3_600_000, { answer: "declined", answeredBy: IT })]));
        await advanceTimersByTimeAsync(0);
        expect(world.withdrawn).toEqual(["need-old"]);
        // The card that was on its way.
        await world.ask("environment");
        await advanceTimersByTimeAsync(60_000);
        expect(world.withdrawn).toEqual(["need-old", "need-kept"]);
    });
});

it("raises no card its admins could not be asked about, and says so", async () => {
    const world = harness();
    world.state.refuses = "ECONNREFUSED";
    expect(await world.ask("environment")).toMatchObject({ state: "refused", code: "org_held", message: expect.stringContaining("could not be asked (ECONNREFUSED)") });
    expect(await world.store.all()).toEqual([]);
});

it("asks for a card raised before the organisation took the section, once", async () => {
    const world = harness();
    world.state.policy = policyWith([], {});
    // Open to the people here: the guardrails would have said yes, so it is raised by hand.
    await world.store.put({ id: "need-9", conversationId: "conv-1", subject: ASKS.environment, title: "Add ffmpeg", status: "open", createdAt: 1, updatedAt: 1 });
    await world.arrives(policyWith([]));
    expect(await statusOf(world, "need-9")).toMatchObject({ org: ORG });
    await world.arrives(policyWith([askOf("need-9")]));
    expect(world.asked).toEqual(["environment: Add ffmpeg (need-9)"]);
});

it("leaves the card to the people here when an admin's yes could not be carried out", async () => {
    const world = harness();
    await world.ask("environment");
    world.state.breaks = true;
    await world.arrives(policyWith([askOf("need-1", { answer: "once", answeredBy: IT })]));
    expect(await statusOf(world)).toMatchObject({ status: "open", orgAllowed: true });
    world.state.breaks = false;
    expect(await world.needs.answer("need-1", { kind: "approve" }, { email: CLERK })).toMatchObject({ status: "met" });
});
