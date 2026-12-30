import type { CredentialGate } from "@intentic/sandbox-contract/schemas/secrets";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { memoryGrants } from "../../../grants/grants.js";
import { conversationAfter } from "../../../conversations/registry/agents-store.testing.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { claimRun } from "../../../conversations/actor/conversation-holdings.js";
import { TurnRun } from "../turn/turn-runs.js";
import type { TurnContext } from "../../providers/adapter.js";
import { base, budgetOn, context, memoryReading, servicesWith, turn } from "../turn/turn-plan.testing.js";
import { type AdmittedTurnFacts, gatherTurnFacts, type TurnFacts } from "./turn-facts.js";
import { LANDING_CHECKS_NOTE_TITLE } from "../../../sessions/vocabulary/prompt-envelope.js";
import { declareAdoptedChecks } from "../../../rules/repo-checks.testing.js";
import type { RepoCheck } from "@intentic/sandbox-contract/schemas/settings";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Which reads a turn pays for, named by the `turn.plan.*` span each is timed under: diagnostics read those names, and
// a read skipped for a fact the turn already carries must stay skipped. What the facts decide is turn-decision.test.ts's.

const admitted = (facts: TurnFacts): AdmittedTurnFacts => {
    if ("held" in facts) {
        throw new Error(`held: ${facts.held.message}`);
    }
    return facts;
};

const conversationAt = (turns: number): Services["agents"] => unstubbed<Services["agents"]>("agents", { entry: () => conversationAfter(turns) });

const GIB = 1024 ** 3;

// A run live on a conversation, whose status lines a follower of its chat would read.
const waitingRun = () => {
    const { conversations } = memoryFleet();
    const run = new TurnRun([]);
    expect(claimRun(conversations, "c-waiting", run)).toBe("claimed");
    const { entries } = run.attach(() => new Error("fell behind"));
    const said = async (): Promise<(string | null)[]> => {
        run.finish();
        run.recordedNow();
        return (await Array.fromAsync(entries)).flatMap((entry) => (entry.kind === "fact" && entry.fact.kind === "agent_status" ? [entry.fact.text] : []));
    };
    return { conversations, said };
};

// Every seam but the memory gate's is left to name itself, so a read past the hold fails by that seam's name.
test("a held turn reads nothing past the memory gate, and its chat says what it waits for until it stops waiting", async () => {
    const { conversations, said } = waitingRun();
    const services = unstubbed<Services>("services", { conversations, resources: budgetOn(memoryReading(16, 15), { waitDeadlineMs: 20 }) });

    expect(await gatherTurnFacts(services, turn({ conversationId: "c-waiting", unattended: true }), context)).toEqual({
        held: {
            message:
                "Sandbox memory is low: 15.0 GiB of 16.0 GiB used. This background work waited 1 minute for room and did not start: work people send gets the room first.",
            memory: { limitBytes: 16 * GIB, residentBytes: 15 * GIB, swapBytes: 0 },
        },
    });
    expect(await said()).toEqual([expect.stringMatching(/^Waiting for memory: .+ It starts by itself as soon as there is room\.$/), null]);
});

// The press says "send anyway": it goes now, where the same turn unpressed would wait at the door for ten minutes and be
// turned away again, or, one its sender is there for, be turned away as if memory had never been mentioned.
test.each([
    ["a background turn", { unattended: true }],
    ["a turn whose sender is there, or a peer's message", {}],
])("%s a person pressed to send starts on short memory, without waiting", async (_whose, whose) => {
    const { conversations, said } = waitingRun();
    const services = servicesWith({ conversations, resources: budgetOn(memoryReading(16, 15), { waitDeadlineMs: 60_000 }) });

    admitted(await gatherTurnFacts(services, turn({ conversationId: "c-waiting", ...whose, pressed: true }), context));
    expect(await said()).toEqual([]);
});

const resumed: TurnContext = { ...context, base: { ...base, spec: { ...base.spec, sessionId: "session-1" } } };
const routed: TurnContext = { ...context, settings: SandboxSettingsSchema.parse({}) };

// The reads a turn pays for only sometimes; the rest are every turn's.
const SOMETIMES = ["turn.plan.settings", "turn.plan.deps", "turn.plan.skills"];

test.each([
    ["the Claude Code loop, which asks its own deps server and loads its own skills", { agent: "claude" }, context, {}, ["turn.plan.settings"]],
    ["a turn whose settings the route already read", { agent: "claude" }, routed, {}, []],
    ["native Codex, told of the tree's dependencies in prose and of the skills its loader does not read", { agent: "codex" }, context, {}, SOMETIMES],
    ["a resumed Codex session, which would throw the probe's answer away", { agent: "codex" }, resumed, {}, ["turn.plan.settings"]],
    ["an OpenCode follow-up, whose session already carries the catalogue", { agent: "grok", conversationId: "c-grok" }, resumed, { agents: conversationAt(2) }, ["turn.plan.settings"]],
] as const)("the reads for %s", async (_case, input, turnContext, overrides, reads) => {
    const opened: string[] = [];
    const perf = unstubbed<Services["perf"]>("perf", {
        track: (op, _fields, run) => {
            opened.push(op);
            return run();
        },
    });

    await gatherTurnFacts(servicesWith({ ...overrides, perf }), turn(input), turnContext);

    expect(opened.filter((op) => SOMETIMES.includes(op))).toEqual([...reads]);
});

const gateOn = (subject: string): CredentialGate => ({ subject, kind: "capability", approvers: ["ada@example.com"], scope: "conversation" });

test("the releases are the ones held when the gates were read, not a store the decision could see move", async () => {
    const grants = memoryGrants();
    await grants.give({ kind: "release", conversationId: "c-gated", what: "reddit-main", by: "ada@example.com" });
    // Another conversation's release is no release here.
    await grants.give({ kind: "release", conversationId: "c-other", what: "github", by: "ada@example.com" });
    const services = servicesWith({
        grants,
        credentialGates: unstubbed<Services["credentialGates"]>("credentialGates", { list: async () => [gateOn("reddit-main"), gateOn("github")] }),
        agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }),
    });

    const facts = admitted(await gatherTurnFacts(services, turn({ conversationId: "c-gated" }), context));
    await grants.forget("c-gated");

    expect([...facts.releases]).toEqual(["reddit-main"]);
});

test("an approval policy that cannot be read withholds nothing, and says so", async () => {
    const warned: unknown[] = [];
    const services = servicesWith({
        credentialGates: unstubbed<Services["credentialGates"]>("credentialGates", {
            list: async () => {
                throw new Error("EACCES: the policy file");
            },
        }),
        logger: unstubbed<Services["logger"]>("logger", { debug: () => {}, warn: (...line: unknown[]) => warned.push(line[1]) }),
    });

    const facts = admitted(await gatherTurnFacts(services, turn(), context));

    expect(facts.gates).toEqual([]);
    expect(warned).toEqual(["credential gates: the approval policy could not be read, no capability is withheld this turn"]);
});

// The note tells of the checks a repository runs as an isolated turn stops, so it is sent only in a workspace where one
// declares a `turn` check the owner adopted; `declared` is that workspace's services, `adopted` whether its owner said yes.
const TURN_CHECK: RepoCheck = { when: "turn", run: "pnpm test" };
const checkedWorkspace = (checks: readonly RepoCheck[], adopted = true, overrides: Partial<Services> = {}): Services => {
    const root = mkdtempSync(join(tmpdir(), "turn-facts-checks-"));
    const answers = declareAdoptedChecks(root, checks);
    const settings = SandboxSettingsSchema.parse({ adoptedChecks: adopted ? answers : {} });
    return servicesWith({
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => settings }),
        ...overrides,
    });
};

// Said on the opening message and again after a compaction summarizes it away (turn-premise.ts), as every standing note
// is, and on no turn in between: it names no failures, so nothing in it goes stale.
const FORK = { conversationId: "parent", keep: 2, files: "now" } as const;

test.each([
    ["a conversation's opening message", "c-open", undefined, undefined, true],
    ["a fork's opening message, whose parent's history already holds it", "c-fork", undefined, FORK, false],
    ["a follow-up", "c-follow", conversationAfter(3), undefined, false],
    ["the turn after a compaction", "c-compacted", conversationAfter(4, { compactedTurn: 3 }), undefined, true],
    ["a fork taken right after a compaction", "c-fork-compacted", conversationAfter(4, { compactedTurn: 3 }), FORK, true],
    ["a turn three past the compaction", "c-past", conversationAfter(6, { compactedTurn: 3 }), undefined, false],
    // The composer's Start fresh leaves the session that held the note behind, as a compaction does.
    ["a follow-up that starts its conversation fresh", "c-asked", conversationAfter(3), "fresh", true],
] as const)("the checks-after-landing note on %s", async (_case, conversationId, entry, from, sent) => {
    const services = checkedWorkspace([TURN_CHECK], true, { agents: unstubbed<Services["agents"]>("agents", { entry: () => entry }) });

    const facts = admitted(await gatherTurnFacts(services, turn({ conversationId, ...(from === "fresh" ? { startFresh: true } : { forkOf: from }) }), context));

    expect(facts.landingChecksNote?.title).toBe(sent ? LANDING_CHECKS_NOTE_TITLE : undefined);
});

// What a fresh sandbox is: no repository declares anything, so its opening "hi" carries no note about checks that never
// run; nor does a workspace whose only checks run per edit, or whose `turn` check the owner has not adopted, since a
// check nobody switched on runs nothing.
test.each([
    ["declares only per-edit checks", [{ when: "edit", run: "pnpm lint {file}" }], true],
    ["declares a turn check the owner has not adopted", [TURN_CHECK], false],
] as const)("an opening message in a workspace that %s is sent no checks note", async (_case, checks, adopted) => {
    const services = checkedWorkspace(checks, adopted, { agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }) });

    const facts = admitted(await gatherTurnFacts(services, turn({ conversationId: "c-unchecked" }), context));

    expect(facts.landingChecksNote).toBeUndefined();
});

test("a step answered with a press since the last reply is among what the next turn is told", async () => {
    const entry = { ...conversationAfter(1), answeredAt: 10, leftOpenAnswered: [{ text: "Turn on notifications", pick: "done" as const, at: 20 }] };
    const services = servicesWith({ agents: unstubbed<Services["agents"]>("agents", { entry: () => entry }) });

    const facts = admitted(await gatherTurnFacts(services, turn({ conversationId: "c-pressed" }), context));

    expect(facts.answeredNote?.text).toContain("- Turn on notifications → I have done it");
});
