import { z } from "zod";
import { type AskHarness, ASKED_IN, askHarness, personGateCases, raisedCard } from "../guard/person-gate.testing.js";
import type { CliAnswer } from "../http/cli-answer.js";
import { opt } from "../opt.js";
import { approveMove, type MoveAsk, type MoveCardDeps } from "./move-gate.js";
import { moveCliAnswer, type MoveProgress, runMove as runOutcome } from "./move-run.js";
import { device, facts, fakeMoves, type Flows, MOVE, MOVED, PLAN, READY, ROG, ROUTE, sendOf, SLUG, SOURCE_KEY, TARGET_KEY, WARM, Z440 } from "./move.testing.js";

// The gate's job is to refuse before anything moves, to show the owner the size on the card, and, after a yes, to
// carry the two computers' public keys between their flows and relay their bytes when they cannot meet, without ever
// handing a key back to the CLI. Each computer's ic does the copy and rolls itself back; that is ic's own suite.

const fake = (over: Partial<MoveCardDeps> = {}, flows: Flows = {}) => {
    const h = askHarness();
    const { deps, ...seen } = fakeMoves(over, flows);
    return { ...seen, h, deps: { ...h.deps, ...deps, ...over } };
};

const ask = (over: Partial<MoveAsk> = {}): MoveAsk => ({
    name: "translations",
    to: "z440",
    manager: undefined,
    why: "z440 has the disk and stays on",
    conversationId: ASKED_IN,
    signal: new AbortController().signal,
    ...over,
});

const answerCard = async (h: AskHarness, label: string): Promise<string> => {
    const raised = await raisedCard(h);
    if (raised.kind !== "question") {
        throw new Error(`expected a question frame, got ${raised.kind}`);
    }
    const question = raised.questions[0]!;
    await h.reply({ kind: "question", requestId: raised.requestId, answers: { [question.question]: [label] } });
    return `${question.question}\n${question.options.map((option) => option.description).join("\n")}`;
};

// A refusal's status and its error's type and sentence; anything else (an approval) fails the test that expected one.
const RefusalBodySchema = z.object({ error: z.object({ type: z.string(), message: z.string() }) });
const refusalOf = (answer: CliAnswer | object) => {
    if (!("status" in answer && "body" in answer)) {
        throw new Error(`expected a refusal, got ${JSON.stringify(answer)}`);
    }
    return { status: answer.status, ...RefusalBodySchema.parse(JSON.parse(answer.body)).error };
};

const refusals: [string, string, Partial<MoveAsk>, Partial<MoveCardDeps>][] = [
    ["a sandbox no linked computer runs", "no_such_sandbox", { name: "nope" }, {}],
    ["the sandbox it runs in, whose daemon would stop halfway", "self", {}, { selfSlug: () => SLUG }],
    ["a target this sandbox does not reach", "no_such_device", { to: "omen" }, {}],
    ["a move onto the computer that already runs it, by another door of one machine", "same_device", { to: "rog::wsl:archlinux" }, { devices: async () => [ROG, device("rog::wsl:archlinux", { machineId: "rog-machine", card: "rog-wsl" })] }],
    ["an agent too old to move sandboxes", "unsupported", {}, { devices: async () => [ROG, device("z440", { facts: facts([]) })] }],
    // An ic from before 2026-12-01 says `sandbox-move` alone and speaks ICMOVE1, which a current ic no longer does.
    ["an ic that only moves over the classical channel", "unsupported", {}, { devices: async () => [{ ...ROG, facts: facts(["sandbox-move"]) }, Z440] }],
    ["a computer whose Manage sandboxes is off", "switch_off", {}, { manages: async (card) => card !== "z440" }],
];
it.each(refusals)("refuses %s, before any plan or card", async (_name, type, asked, over) => {
    const { deps, sent, h } = fake(over);
    expect(refusalOf(await approveMove(deps, ask(asked))).type).toBe(type);
    expect(sent).toEqual([]);
    expect(h.frames).toEqual([]);
});

it("refuses a sandbox already moving, and answers the source's own failure to plan, before any card", async () => {
    const { deps, h } = fake({}, { "move-out:plan": () => [{ kind: "error", message: "docker is not running" }] });
    expect(refusalOf(await approveMove(deps, ask()))).toMatchObject({ type: "plan_failed", message: expect.stringContaining("docker is not running") });
    deps.ledger.claim({ ...ROUTE, target: "omen" });
    expect(refusalOf(await approveMove(deps, ask()))).toMatchObject({ status: 409, type: "busy" });
    expect(h.frames).toEqual([]);
});

describe("the owner's card", () => {
    it("names the sandbox, both computers, the size and whether it is offline for the copy, after the plan", async () => {
        const { deps, h, sent } = fake();
        const approved = approveMove(deps, ask());
        const text = await answerCard(h, "Move it");
        expect(text).toContain(`Move the sandbox "translations" from rog to z440?`);
        expect(text).toContain("about 12.4 GB");
        expect(text).toContain("offline for the whole copy");
        expect(text).toContain("z440 has the disk and stays on");
        expect(await approved).toMatchObject({ route: ROUTE, plan: PLAN });
        expect(sent.map(({ id, flow }) => [id, flow.op, flow.move?.stage])).toEqual([["rog", "move-out", "plan"]]);

        const warm = fake({ devices: async () => [{ ...ROG, facts: WARM }, { ...Z440, facts: WARM }] });
        const moving = approveMove(warm.deps, ask());
        expect(await answerCard(warm.h, "Not now")).toContain("keeps running while its files copy");
        expect(refusalOf(await moving).type).toBe("declined");
    });

    const h = askHarness();
    beforeEach(() => h.reset());
    personGateCases({
        harness: h,
        call: (signal) => approveMove(fake({ ...h.deps }).deps, ask(opt("signal", signal))),
        ran: (answer) => "plan" in answer,
        said: (answer) => ("body" in answer ? answer.body : ""),
        standing: "none",
    });
});

describe("the move after a yes", () => {
    const START = { id: "0123456789abcdef", plan: PLAN, manager: undefined };
    // The CLI's answer for a move run to its end, as `sandboxes move` prints it.
    const runMove = async (deps: MoveCardDeps, onProgress: (progress: MoveProgress) => void = () => undefined): Promise<CliAnswer> => moveCliAnswer(await runOutcome(deps, ROUTE, START, onProgress));

    it("hands each side the other's key through the daemon and never shows one to the CLI", async () => {
        const { deps, sent, relays } = fake({}, MOVED);
        const progress: MoveProgress[] = [];
        const answer = await runMove(deps, (line) => progress.push(line));
        expect(JSON.parse(answer.body)).toEqual({ moved: "translations", slug: SLUG, from: "rog", to: "z440", manager: "ic" });
        expect(sendOf(sent)).toEqual({ id: START.id, stage: "send", peer: TARGET_KEY, connect: ["192.168.1.40:41234"], listen: true });
        expect(sent.find(({ flow }) => flow.op === "move-in")).toEqual({ id: "z440", flow: { op: "move-in", slug: SLUG, move: { id: START.id, peer: SOURCE_KEY } } });
        expect(relays).toEqual([]);
        expect(progress).toContainEqual({ side: "target", step: "receiving", volume: "intentic-workspace-x", done: 5, total: 10 });
        const shown = JSON.stringify(progress);
        expect(shown).not.toContain(TARGET_KEY);
        expect(shown).not.toContain(SOURCE_KEY);
    });

    it("relays between the two loopback ports when the source has to listen, and closes the relay after", async () => {
        const { deps, relays, closed } = fake({}, { ...MOVED, "move-out:send": () => [MOVE({ step: "key", publicKey: SOURCE_KEY }), MOVE({ step: "listening", port: 50111 }), MOVE({ step: "moved" })] });
        expect((await runMove(deps)).status).toBe(200);
        expect(relays).toEqual([[{ device: "rog", port: 50111 }, { device: "z440", port: 41234 }]]);
        expect(closed).toEqual([1]);
    });

    it("reports a failed send as the sandbox back where it was, with the reason", async () => {
        const failed = MOVE({ step: "failed", reason: "the copy of intentic-history-x does not match" });
        const { deps } = fake({}, { "move-prepare": () => [READY], "move-out:send": () => [failed, { kind: "error", message: "That move-out failed on this device." }] });
        const refused = refusalOf(await runMove(deps));
        expect(refused).toMatchObject({ type: "move_failed", message: expect.stringContaining("It is back on rog as it was") });
        expect(refused.message).toContain("the copy of intentic-history-x does not match");
    });

    it("starts the source again when it lost the verdict and the target failed, and not when the target is up", async () => {
        const lostVerdict = () => [MOVE({ step: "failed", reason: "the connection broke after the end of the stream", ambiguous: true })];
        const failedThere = fake({}, { "move-prepare": () => [READY, MOVE({ step: "failed", reason: "the daemon never registered its tunnel" })], "move-out:send": lostVerdict });
        expect(refusalOf(await runMove(failedThere.deps)).type).toBe("move_failed");
        expect(failedThere.sent.map(({ id, flow }) => [id, flow.op])).toContainEqual(["rog", "start"]);

        const upThere = fake({}, { ...MOVED, "move-out:send": lostVerdict });
        const answer = await runMove(upThere.deps);
        expect(answer.status).toBe(200);
        expect(JSON.parse(answer.body)).toMatchObject({ moved: "translations", note: expect.stringContaining("remove it once you are sure") });
        expect(upThere.sent.map(({ flow }) => flow.op)).not.toContain("start");
    });

    it("never touches the source when the target cannot get ready", async () => {
        const { deps, sent } = fake({}, { "move-prepare": () => [MOVE({ step: "failed", reason: "only 3.1 GB free" }), { kind: "error", message: "failed" }] });
        expect(refusalOf(await runMove(deps))).toMatchObject({ type: "target_failed", message: expect.stringContaining("only 3.1 GB free") });
        expect(sent.map(({ flow }) => flow.op)).toEqual(["move-prepare"]);
    });
});
