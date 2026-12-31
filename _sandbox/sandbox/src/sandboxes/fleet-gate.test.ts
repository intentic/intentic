import type { DeviceFlowLine, DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";
import { type CreateAsk, createSandboxThroughFleet, type FleetGateDeps, type RemoveAsk, removeSandboxThroughFleet } from "./fleet-gate.js";
import { ASKED_IN, type AskHarness, askHarness, personGateCases, raisedCard } from "../guard/person-gate.testing.js";
import { opt } from "../opt.js";

// The gate's whole job is ORDER: the owner's card comes before the account is touched, so a no costs nothing at all —
// no row, no claim, nothing left to expire. Everything else here is what each way of not saying yes answers with.

const PROVISIONED = {
    sandboxId: "sbx-new",
    name: "reviewer",
    hostname: "sandbox-abc123def456.sbx.test",
    setupCode: "CODE123",
    expiresAt: "2026-09-21T12:30:00.000Z",
};

const ok = (payload: unknown) => ({ status: 200, body: JSON.stringify(payload), contentType: "application/json" });

interface Fake {
    readonly deps: FleetGateDeps;
    readonly h: AskHarness;
    readonly provision: ReturnType<typeof jest.fn>;
    readonly flows: DeviceSandboxFlow[];
}

const fake = (
    over: Partial<FleetGateDeps> = {},
    lines: DeviceFlowLine[] = [{ kind: "result", message: `Created sandbox "sandbox-abc123def456".` }],
): Fake => {
    const h = askHarness();
    const flows: DeviceSandboxFlow[] = [];
    const provision = jest.fn(async () => ok(PROVISIONED));
    const deps: FleetGateDeps = {
        ...h.deps,
        token: async () => "itk_test",
        list: async () => ok({ sandboxes: [] }),
        createRule: async () => ({ rule: "ask", source: "posture" }),
        created: jest.fn(async () => undefined),
        removed: jest.fn(async () => undefined),
        provision,
        devices: async () => ({ ids: ["radarsu-rog"], self: "radarsu-rog" }),
        async *runFlow(id, flow) {
            flows.push(flow);
                    yield* lines;
        },
        remove: async () => ok({ name: "trashed", recoverableUntil: "2026-10-22T19:00:00.000Z" }),
        lacks: async () => undefined,
        runsOn: async () => undefined,
        selfUrl: () => "https://sandbox-82789f4106b4.sbx.test",
        ...over,
    };
    return { deps, h, provision, flows };
};

const ask = (over: Partial<CreateAsk> = {}): CreateAsk => ({
    name: "reviewer",
    on: undefined,
    definition: undefined,
    why: "somewhere to run the nightly review without competing for this box's cores",
    conversationId: ASKED_IN,
    signal: new AbortController().signal,
    ...over,
});

// The requestId only exists inside the pushed frame: wait for it, then answer as POST /agent/reply would.
const answerCard = async (h: AskHarness, label: string): Promise<void> => {
    const raised = await raisedCard(h);
    if (raised.kind !== "question") {
        throw new Error(`expected a question frame, got ${raised.kind}`);
    }
    await h.reply({ kind: "question", requestId: raised.requestId, answers: { [raised.questions[0]!.question]: [label] } });
};

it("asks first, then provisions and builds, reporting where it landed", async () => {
    const { deps, h, provision, flows } = fake();
    const pending = createSandboxThroughFleet(deps, ask());
    await answerCard(h, "Create it");
    const answer = await pending;
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toMatchObject({
        sandboxId: "sbx-new",
        name: "reviewer",
        on: "radarsu-rog",
        url: "https://sandbox-abc123def456.sbx.test",
    });
    // The claim reached the machine as a `create`, under the slug the hostname names.
    expect(deps.created).toHaveBeenCalledWith(PROVISIONED.sandboxId, ASKED_IN);
    expect(flows[0]).toEqual({ op: "create", slug: "sandbox-abc123def456", setupCode: "CODE123" });
    expect(provision).toHaveBeenCalledTimes(1);
    expect(h.frames.map((frame) => frame.kind)).toEqual(["question", "resolved"]);
});

// (2026-12-28) Every new sandbox asked for was a card, under Comfort too.
it("creates one without a card where the owner's guardrails allow it, and never removes one that way", async () => {
    const { deps, h, provision } = fake({
        createRule: async () => ({ rule: "allow", source: "posture" }),
        list: async () => ok({ sandboxes: [{ id: "sbx-old", name: "old" }] }),
    });
    expect((await createSandboxThroughFleet(deps, ask())).status).toBe(200);
    expect(provision).toHaveBeenCalledTimes(1);
    expect(h.frames).toEqual([]);
    const removing = removeSandboxThroughFleet(deps, { name: "old", why: undefined, conversationId: ASKED_IN, signal: new AbortController().signal });
    await answerCard(h, "Keep it");
    expect((await removing).status).toBe(403);
});

// The question card draws an option's label, description and preview and nothing else, so the agent's case goes where the
// owner reads it: a `why` riding beside those fields would be drawn by no card.
it("shows the owner the agent's case, on the create it argues for, and says nothing of a case it did not make", async () => {
    for (const why of ["somewhere to run the nightly review", ""]) {
        const { deps, h } = fake();
        const pending = createSandboxThroughFleet(deps, ask({ why }));
        await answerCard(h, "Not now");
        await pending;
        const raised = h.frames[0];
        const offered = raised?.kind === "question" ? raised.questions[0]?.options[0] : undefined;
        expect(Object.keys(offered ?? {})).toEqual(["label", "description"]);
        expect(offered?.description).toMatch(why === "" ? /outlives this conversation\.$/ : /The agent's case: somewhere to run the nightly review$/);
    }
});

it("a no touches the account at all: nothing is minted, so there is nothing to expire", async () => {
    const { deps, h, provision, flows } = fake();
    const pending = createSandboxThroughFleet(deps, ask());
    await answerCard(h, "Not now");
    const answer = await pending;
    expect(answer.status).toBe(403);
    expect(JSON.parse(answer.body)).toMatchObject({ error: { type: "declined" } });
    expect(provision).not.toHaveBeenCalled();
    expect(flows).toHaveLength(0);
});

describe("the create's card", () => {
    const h = askHarness();
    beforeEach(() => h.reset());
    personGateCases({
        harness: h,
        call: (signal) => createSandboxThroughFleet(fake({ ...h.deps }).deps, ask(opt("signal", signal))),
        ran: (answer) => answer.status === 200,
        said: (answer) => answer.body,
        standing: "none",
    });
});

it.each([
    ["no account is connected", { token: async () => undefined }, undefined, "no_fleet"],
    ["the machine named is not connected, rather than building somewhere else", {}, "someone-elses-laptop", "no_such_device"],
    ["several machines are connected and none is known to run this sandbox", { devices: async () => ({ ids: ["rog", "omen"], self: undefined }) }, undefined, "no_device"],
])("refuses before the card when %s", async (_name, over: Partial<FleetGateDeps>, on, type) => {
    const { deps, h } = fake(over);
    expect(JSON.parse((await createSandboxThroughFleet(deps, ask({ on }))).body)).toMatchObject({ error: { type } });
    expect(h.frames).toHaveLength(0);
});

it("reports a failed build as a name that now exists, with ic's own lines", async () => {
    const { deps, h } = fake({}, [
        { kind: "line", text: "pulling ghcr.io/intentic/sandbox…" },
        { kind: "error", message: "no space left on device" },
    ]);
    const pending = createSandboxThroughFleet(deps, ask());
    await answerCard(h, "Create it");
    const answer = await pending;
    expect(answer.status).toBe(502);
    const body = JSON.parse(answer.body) as { error: { type: string; message: string }; lines: string[] };
    expect(body.error.type).toBe("build_failed");
    expect(deps.created).not.toHaveBeenCalled();
    // The row survives the failure, so the report has to say the name is taken rather than that nothing happened.
    expect(body.error.message).toMatch(/created on the account/);
    expect(body.lines).toEqual(["pulling ghcr.io/intentic/sandbox…", "no space left on device"]);
});

// 2026-10-15: after a link check, the two test sandboxes could only be removed by a person, in the app and on the
// machine. A removal now goes the create's way: the owner's card first, then the machine, else the account row.
describe("removing a sandbox", () => {
    const ACCOUNT = {
        sandboxes: [
            { id: "sbx-self", name: "intentic", url: "https://sandbox-82789f4106b4.sbx.test", lastSeenAt: "2026-10-15T19:00:00.000Z" },
            { id: "sbx-linktest", name: "linktest", url: "https://sandbox-7e8d0ffa8bed.sbx.test", lastSeenAt: "2026-10-15T19:00:00.000Z" },
            { id: "sbx-omen", name: "linktest-omen" },
            { id: "sbx-a", name: "twin" },
            { id: "sbx-b", name: "Twin" },
        ],
    };
    const removing = (over: Partial<RemoveAsk> = {}): RemoveAsk => ({
        name: "linktest",
        why: "the link check is done",
        conversationId: ASKED_IN,
        signal: new AbortController().signal,
        ...over,
    });
    const listed = { list: async () => ok(ACCOUNT) };

    it("asks first, then removes it on the machine that runs it, which keeps its files there", async () => {
        const remove = jest.fn(async () => ok({}));
        const { deps, h, flows } = fake({ ...listed, remove, runsOn: async (slug) => (slug === "sandbox-7e8d0ffa8bed" ? "rog" : undefined) }, [
            { kind: "result", message: "Removed sandbox-7e8d0ffa8bed." },
        ]);
        const pending = removeSandboxThroughFleet(deps, removing());
        await answerCard(h, "Remove it");
        const answer = await pending;
        expect(answer.status).toBe(200);
        expect(JSON.parse(answer.body)).toMatchObject({ name: "linktest", removed: "machine", on: "rog" });
        expect(flows).toEqual([{ op: "remove", slug: "sandbox-7e8d0ffa8bed" }]);
        expect(deps.removed).toHaveBeenCalledWith("sbx-linktest");
        // The machine's own removal takes it off the account: the row is not trashed a second time.
        expect(remove).not.toHaveBeenCalled();
    });

    it("takes a sandbox that never came up off the account alone, saying until when it can come back", async () => {
        const remove = jest.fn(async () => ok({ name: "linktest-omen", recoverableUntil: "2026-10-22T19:00:00.000Z" }));
        const { deps, h, flows } = fake({ ...listed, remove });
        const pending = removeSandboxThroughFleet(deps, removing({ name: "linktest-omen" }));
        await answerCard(h, "Remove it");
        const answer = await pending;
        expect(JSON.parse(answer.body)).toEqual({ name: "linktest-omen", removed: "account", recoverableUntil: "2026-10-22T19:00:00.000Z" });
        expect(remove).toHaveBeenCalledWith("itk_test", "sbx-omen");
        expect(deps.removed).toHaveBeenCalledWith("sbx-omen");
        expect(flows).toHaveLength(0);
    });

    it("a no removes nothing anywhere", async () => {
        const remove = jest.fn(async () => ok({}));
        const { deps, h, flows } = fake({ ...listed, remove, runsOn: async () => "rog" });
        const pending = removeSandboxThroughFleet(deps, removing());
        await answerCard(h, "Keep it");
        expect(JSON.parse((await pending).body)).toMatchObject({ error: { type: "declined" } });
        expect(remove).not.toHaveBeenCalled();
        expect(flows).toHaveLength(0);
    });

    describe("the removal's card", () => {
        const h = askHarness();
        beforeEach(() => h.reset());
        personGateCases({
            harness: h,
            call: (signal) => removeSandboxThroughFleet(fake({ ...listed, ...h.deps }).deps, removing(opt("signal", signal))),
            ran: (answer) => answer.status === 200,
            said: (answer) => answer.body,
            standing: "none",
        });
    });

    it("refuses before any card: this sandbox itself, a name nobody has, and a name two share", async () => {
        const { deps, h } = fake(listed);
        const self = await removeSandboxThroughFleet(deps, removing({ name: "intentic" }));
        expect(JSON.parse(self.body)).toMatchObject({ error: { type: "self" } });
        const none = await removeSandboxThroughFleet(deps, removing({ name: "staging" }));
        expect(JSON.parse(none.body)).toMatchObject({ error: { type: "no_such_sandbox" } });
        const twins = await removeSandboxThroughFleet(deps, removing({ name: "twin" }));
        expect(JSON.parse(twins.body)).toMatchObject({ error: { type: "ambiguous", message: expect.stringContaining("sbx-a, sbx-b") } });
        expect(h.frames).toHaveLength(0);
    });
});

it("asks nobody about a sandbox whose environment needs what that computer lacks", async () => {
    const asked: string[] = [];
    const { deps, provision, flows } = fake({
        lacks: async (machineId, definition) => {
            asked.push(`${machineId}: ${definition}`);
            return "a GPU";
        },
    });
    const answer = await createSandboxThroughFleet(deps, ask({ definition: "schemaVersion = 1" }));
    expect(answer.status).toBe(409);
    expect(answer.body).toContain("radarsu-rog lacks hardware that definition's environment needs: a GPU.");
    expect(asked).toEqual(["radarsu-rog: schemaVersion = 1"]);
    expect(provision).not.toHaveBeenCalled();
    expect(flows).toEqual([]);
});
