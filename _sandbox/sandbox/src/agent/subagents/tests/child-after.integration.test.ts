import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { unstubbed } from "@intentic/testing";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Services } from "../../../composition.js";
import { spawnServices } from "../../../harness/spawn-services.testing.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { conversationEntry, isolatedAgent } from "../../../conversations/registry/agents-store.testing.js";
import type { PersistedAgent } from "../../../conversations/registry/agents-store.js";
import type { LandStanding } from "../../../conversations/land/standing.js";
import { childActor } from "../../../auth/principal.js";
import { drivenBy } from "../../../seams/turn-starter.testing.js";
import type { TurnInput, TurnStarter } from "../../../seams/turn-starter.js";
import { readKinds, RESUMES } from "../../../seams/restart/in-flight.testing.js";
import { opt } from "../../../opt.js";
import { listSubagentSessions, openSpawnedChild, resetSubagents, settleSpawnedChild, waitForSubagent } from "../subagents.js";
import { type ChildSpawnResult, resetChildrenForTest, sendToChild, spawnChild } from "../children.js";
import { cancelChild } from "../family/child-cancel.js";
import { afterLanded, afterMoved, afterRefusal, prerequisiteOf } from "../starting/child-after.js";
import { CHILDREN } from "../child-records.js";
import { ROSTER } from "../../../conversations/actor/subagent-roster.js";
import { childRecordOf } from "../child-spec.js";
import { cutChildrenInFlight, spawnedChildrenInFlight } from "../child-restore.js";
import { spawnedChildren } from "../spawned-children.js";

// A spawn naming siblings in `after` (child-after.ts), driven through the spawn engine's real entry points: what a
// parent sees (the spawn's answer, the roster row its wait and `agents show` read, what it is told) and when each
// child's turn starts, which is when its conversation, and so its worktree, is cut.

const actors = memoryFleet().conversations;
const parent = { conversationId: "conv-parent" };
const SONNET = { provider: "claude", model: "claude-sonnet-4-6" } as const;

// Every child's turn says it is at work (which proves its lane to the fan-out governor), then waits for its own gate, so
// a case decides when, and how, each sibling ends.
const gatedTurns = () => {
    const turns: TurnInput[] = [];
    const gates = new Map<string, PromiseWithResolvers<readonly AgentEvent[]>>();
    const gate = (id: string): PromiseWithResolvers<readonly AgentEvent[]> => {
        const held = gates.get(id) ?? Promise.withResolvers<readonly AgentEvent[]>();
        gates.set(id, held);
        return held;
    };
    const body: TurnStarter["stream"] = async function* gated(input) {
        turns.push(input);
        yield { kind: "delta", text: "On it." };
        yield* await gate(input.conversationId ?? "").promise;
    };
    const DONE: readonly AgentEvent[] = [{ kind: "delta", text: " Done." }, { kind: "text_end" }, { kind: "done" }];
    return { turns, body, end: (id: string, events: readonly AgentEvent[] = DONE) => gate(id).resolve(events) };
};

// The daemon a parent spawns on: the registry answers for the parent and for whatever entries a case gives its children,
// with the land standings a case sets, and the parent's live turn hears what it is told.
const daemonOver = (body: TurnStarter["stream"], entries: Map<string, PersistedAgent> = new Map(), standings: Map<string, LandStanding> = new Map()) => {
    const told: string[] = [];
    const driven = drivenBy(spawnServices({}, [], actors), body);
    const services = unstubbed<Services>("services", {
        ...driven,
        agents: unstubbed<Services["agents"]>("agents", {
            entry: (id: string) => (id === parent.conversationId ? conversationEntry({ id }) : entries.get(id)),
            // A cancel walks the spawn links below the child it names (family/child-cancel.ts).
            ids: () => [parent.conversationId, ...entries.keys()],
            standingOf: (id: string) => standings.get(id) ?? "idle",
        }),
        turns: {
            ...driven.turns,
            say: async (said) => {
                told.push(said.turn.prompt);
                return { delivered: "steered", run: "run-parent" };
            },
        },
    });
    return { services, told };
};

const FAILED: readonly AgentEvent[] = [{ kind: "error", message: "The provider refused the request." }, { kind: "done" }];

const idOf = (result: ChildSpawnResult): string => {
    if (!result.ok) {
        throw new Error(result.message);
    }
    return result.id;
};

const rowOf = (id: string) => listSubagentSessions(actors).find((session) => session.id === id);
const finished = (id: string) => waitForSubagent(actors, parent.conversationId, { target: id, until: ["finished"], timeoutMs: SETTLES.timeout });
// Long enough for a sibling's ending to have been looked at by whoever waits after it, which is a microtask away.
const looked = async (): Promise<void> => {
    for (let turn = 0; turn < 5; turn += 1) {
        await new Promise((resolve) => setImmediate(resolve));
    }
};
const started = (turns: readonly TurnInput[]): (string | undefined)[] => turns.map((turn) => turn.conversationId);

beforeEach(() => {
    resetSubagents(actors);
    resetChildrenForTest(actors);
});

const spawned = async (services: Services, prompt: string, after?: readonly string[]): Promise<string> => idOf(await spawnChild(services, parent, { prompt, ...SONNET, ...opt("after", after) }));

describe("a spawn that names siblings in after", () => {
    it("is filed at once, pending, and starts only once every sibling it names has finished with its work in", async () => {
        const { turns, body, end } = gatedTurns();
        const { services, told } = daemonOver(body);
        const parser = await spawned(services, "Write the parser");
        const types = await spawned(services, "Write the type checker");
        const codegen = await spawnChild(services, parent, { prompt: "Generate code from both", ...SONNET, after: [types, parser, types] });
        expect(codegen).toMatchObject({ ok: true, held: true });
        const codegenId = idOf(codegen);
        await waitFor(() => expect(started(turns)).toEqual([parser, types]), SETTLES);

        end(types);
        await finished(types);
        await looked();
        expect(started(turns)).toEqual([parser, types]);
        expect(rowOf(codegenId)).toMatchObject({ status: "pending", summary: expect.stringContaining(parser) });

        end(parser);
        await waitFor(() => expect(started(turns)).toEqual([parser, types, codegenId]), SETTLES);
        expect(turns[2]).toMatchObject({ prompt: "Generate code from both", isolated: true, unattended: true });
        // Its opening note says their work is in its checkout (child-preamble.ts).
        expect(actors.holdings(CHILDREN).get(codegenId)?.after).toEqual([types, parser]);
        expect(told).toEqual([]);
    });

    it("starts at once when every sibling it names has already finished with its work in", async () => {
        const { turns, body, end } = gatedTurns();
        const { services } = daemonOver(body);
        const parser = await spawned(services, "Write the parser");
        end(parser);
        await finished(parser);

        const lexer = await spawnChild(services, parent, { prompt: "Build the lexer on the parser", ...SONNET, after: [parser] });
        expect(lexer).toEqual({ ok: true, id: expect.any(String) });
        await waitFor(() => expect(started(turns)).toEqual([parser, idOf(lexer)]), SETTLES);

        // The roster keeps only the newest hundred endings of the whole sandbox: one pushed out has finished all the same.
        actors.holdings(ROSTER).drop(parser);
        const types = idOf(await spawnChild(services, parent, { prompt: "Build the types on the parser", ...SONNET, after: [parser] }));
        await waitFor(() => expect(started(turns)).toEqual([parser, idOf(lexer), types]), SETTLES);
    });

    it("refuses an id that is not a subagent this parent spawned, and a wait that would go round in a circle", async () => {
        const { turns, body } = gatedTurns();
        const { services } = daemonOver(body);
        const stranger = idOf(await spawnChild(services, { conversationId: "conv-other" }, { prompt: "Someone else's", ...SONNET }));
        await waitFor(() => expect(started(turns)).toEqual([stranger]), SETTLES);
        expect(await spawnChild(services, parent, { prompt: "Build on it", ...SONNET, after: [stranger, "sub-gone"] })).toMatchObject({ ok: false, message: expect.stringContaining(`\`${stranger}\`, \`sub-gone\``) });
        expect(listSubagentSessions(actors)).toHaveLength(1);

        const records = actors.holdings(CHILDREN);
        records.hold(parent.conversationId, "sub-a", { ...childRecordOf({ prompt: "a", ...SONNET }, 1), after: ["sub-b"] }, "sub-a");
        records.hold(parent.conversationId, "sub-b", { ...childRecordOf({ prompt: "b", ...SONNET }, 1), after: ["sub-a"] }, "sub-b");
        expect(afterRefusal(actors, parent.conversationId, ["sub-a"])).toContain("circle");
    });

    it("stays waiting on a sibling that failed, tells its parent once, and starts on a message, its task first", async () => {
        const { turns, body, end } = gatedTurns();
        const { services, told } = daemonOver(body);
        const parser = await spawned(services, "Write the parser");
        const lexer = await spawned(services, "Build the lexer on the parser", [parser]);

        end(parser, FAILED);
        await expect(finished(parser)).resolves.toMatchObject({ matched: { status: "failed" } });
        await looked();
        expect(started(turns)).toEqual([parser]);
        expect(rowOf(lexer)).toMatchObject({ status: "pending", summary: expect.stringContaining(`\`${parser}\` failed`) });

        expect(await sendToChild(services, parent, lexer, "Go on without the parser: stub it.")).toMatchObject({ ok: true });
        await waitFor(() => expect(started(turns)).toEqual([parser, lexer]), SETTLES);
        expect(turns[1]?.prompt).toMatch(/^Build the lexer on the parser[^]*Go on without the parser: stub it\.$/u);
        // Started before its sibling's work was in, it is not told that work is in its checkout.
        expect(actors.holdings(CHILDREN).get(lexer)?.after).toBeUndefined();
        expect(told).toEqual([expect.stringContaining(`\`${parser}\` failed`)]);
    });

    // The supervisor's merge and settle pass their answer through afterMoved (children.ts childSupervisor); every land
    // that reaches a tree, an owner's press on the card included, is announced as `agent.landed` (boot-schedulers.ts).
    it.each([
        ["its parent's merge or settle", (id: string) => afterMoved(id)({ ok: true })],
        ["a land of it, the owner's own included", (id: string) => afterLanded({ event: "agent.landed", agentId: id, branch: `agent/${id}`, outcome: "landed", repos: [] })],
    ])("waits on a sibling whose work a clash held on its branch, and starts once %s brings that work in", async (_door, broughtIn) => {
        const { turns, body, end } = gatedTurns();
        const entries = new Map<string, PersistedAgent>();
        const standings = new Map<string, LandStanding>();
        const { services, told } = daemonOver(body, entries, standings);
        const parser = await spawned(services, "Write the parser");
        const lexer = await spawned(services, "Build the lexer on the parser", [parser]);
        entries.set(parser, isolatedAgent([], { id: parser, identity: { startedBy: childActor(parent.conversationId) } }));
        standings.set(parser, "conflict");

        end(parser);
        await finished(parser);
        await looked();
        expect(started(turns)).toEqual([parser]);
        expect(rowOf(lexer)).toMatchObject({ status: "pending" });

        standings.set(parser, "landed");
        broughtIn(parser);
        await waitFor(() => expect(started(turns)).toEqual([parser, lexer]), SETTLES);
        expect(told).toHaveLength(1);
    });

    it("never starts once its parent cancels it while it waits", async () => {
        const { turns, body, end } = gatedTurns();
        const { services } = daemonOver(body);
        const parser = await spawned(services, "Write the parser");
        const lexer = await spawned(services, "Build the lexer on the parser", [parser]);

        expect(await cancelChild(services, parent, lexer)).toMatchObject({ ok: true });
        expect(rowOf(lexer)).toMatchObject({ status: "killed" });
        end(parser);
        await finished(parser);
        await looked();
        expect(started(turns)).toEqual([parser]);
    });

    // The daemon comes back over the files it left, the registry still naming the sibling that ran as its parent's child.
    const restarted = async (parser: "completed" | "failed", waiting: Record<string, Record<string, "held" | "ended"> | undefined>) => {
        const { turns, body } = gatedTurns();
        const root = await mkdtemp(join(tmpdir(), "after-children-"));
        const { services: daemon, told } = daemonOver(body, new Map([["sub-parser", conversationEntry({ id: "sub-parser", identity: { startedBy: childActor(parent.conversationId) } })]]));
        const services = unstubbed<Services>("services", { ...daemon, config: unstubbed<Services["config"]>("config", { historyRoot: root }) });
        const files = spawnedChildren(root, { warn: () => {} });
        const at = Date.now();
        const file = (prompt: string) => ({ parent: parent.conversationId, spec: { prompt, description: prompt, ...SONNET }, depth: 1, cwd: "", startedAt: at - 2_000, at: at - 1_000 });
        files.write("sub-parser", { ...file("Write the parser"), opened: true, state: "settled", turns: 1, ending: { status: parser, at: at - 1_000 } });
        for (const [order, [id, already]] of Object.entries(waiting).entries()) {
            files.write(id, { ...file(`Task of ${id}`), opened: false, state: "held", startHold: { kind: "after", order, after: ["sub-parser"], ...opt("told", already) }, turns: 0 });
        }
        await files.list();
        const [restoring, cut] = await readKinds(services, [spawnedChildrenInFlight, cutChildrenInFlight]);
        await restoring?.recover(RESUMES);
        const pending = Object.keys(waiting).map((id) => rowOf(id)?.status);
        await cut?.recover(RESUMES);
        await looked();
        return { turns, told, pending };
    };

    it("comes back from a restart still waiting, and starts once that sibling's work is in", async () => {
        const { turns, pending } = await restarted("completed", { "sub-lexer": undefined });
        expect(pending).toEqual(["pending"]);
        await waitFor(() => expect(turns).toMatchObject([{ conversationId: "sub-lexer", prompt: "Task of sub-lexer" }]), SETTLES);
        expect(actors.holdings(CHILDREN).get("sub-lexer")?.after).toEqual(["sub-parser"]);
    });

    // 2026-12-15: a parent was told a failed sibling kept its child waiting once per restart, three times in one chat.
    it("comes back from a restart telling its parent only what it was not told before", async () => {
        const { turns, told } = await restarted("failed", { "sub-lexer": { "sub-parser": "ended" }, "sub-tokens": undefined });
        expect(told).toEqual([expect.stringContaining("`sub-tokens`")]);
        expect(rowOf("sub-lexer")).toMatchObject({ status: "pending" });
        expect(turns).toEqual([]);
        // What it told is kept for the next restart.
        expect(actors.holdings(CHILDREN).get("sub-tokens")?.startHold?.told).toEqual({ "sub-parser": "ended" });
    });
});

// A sibling that ended well, with the registry saying whose checkout took its two changed files, if any did.
it.each<[string, string | undefined, LandStanding, boolean, "in" | "held"]>([
    ["landed in the parent's checkout", parent.conversationId, "landed", false, "in"],
    ["never written by its land", undefined, "ready", false, "held"],
    ["refused by a clash", parent.conversationId, "conflict", false, "held"],
    ["waiting for a parent that judges its children first", parent.conversationId, "ready", true, "held"],
    ["merged by a parent that judges its children first", parent.conversationId, "landed", true, "in"],
])("a finished sibling's work %s stands as it should for what waits on it", (_what, landedInto, standing, home, kind) => {
    openSpawnedChild({ conversationId: parent.conversationId, conversations: actors, subagentsDir: undefined }, { id: "sub-done", ...SONNET });
    settleSpawnedChild(actors, "sub-done", { status: "completed", report: "Done." });
    const sibling = isolatedAgent([], { id: "sub-done", identity: { startedBy: childActor(parent.conversationId) }, landing: { diff: { files: 2, insertions: 10, deletions: 1 } } });
    const entries = new Map<string, PersistedAgent>([
        ["sub-done", { ...sibling, placement: { ...sibling.placement, ...opt("landedInto", landedInto) } }],
        [parent.conversationId, conversationEntry({ id: parent.conversationId, identity: home ? { home: true } : {}, placement: { kind: "worktree", branch: "agent/lead", repos: [] } })],
    ]);
    expect(prerequisiteOf(actors, { entry: (id) => entries.get(id), standingOf: () => standing }, "sub-done")).toEqual({ kind });
});
