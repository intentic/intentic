import type { CredentialGate } from "@intentic/sandbox-contract/schemas/secrets";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { createCredentialGrants } from "../../../secrets/credential-grants.js";
import { conversationAfter } from "../../../conversations/registry/agents-store.testing.js";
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

// Every seam but the memory gate's is left to name itself, so a read past the hold fails by that seam's name.
test("a held turn reads nothing past the memory gate", async () => {
    const services = unstubbed<Services>("services", { resources: budgetOn(memoryReading(16, 15), { waitDeadlineMs: 20 }) });

    expect(await gatherTurnFacts(services, turn({ unattended: true }), context)).toEqual({
        held: {
            message:
                "Sandbox memory is low: 15.0 GiB of 16.0 GiB used. This background work waited 1 minute for room and did not start: work people send gets the room first.",
            memory: { limitBytes: 16 * GIB, residentBytes: 15 * GIB, swapBytes: 0 },
        },
    });
});

// A card that sends every note but the one about checks after landing.
const QUIET: Role = { id: "quiet", capabilities: [], briefing: { omit: ["checks"] } };

const resumed: TurnContext = { ...context, base: { ...base, spec: { ...base.spec, sessionId: "session-1" } } };
const routed: TurnContext = { ...context, settings: SandboxSettingsSchema.parse({}) };

test.each([
    [
        "the Claude Code loop, which asks its own deps server and loads its own skills",
        { agent: "claude" },
        context,
        {},
        [
            "turn.plan.settings",
            "turn.plan.window",
            "turn.plan.privacy",
            "turn.plan.guardrails",
            "turn.plan.capabilities",
            "turn.plan.roles",
            "turn.plan.areas",
            "turn.plan.context",
            "turn.plan.repo-checks",
        ],
    ],
    [
        "a turn whose settings the route already read",
        { agent: "claude" },
        routed,
        {},
        [
            "turn.plan.window",
            "turn.plan.privacy",
            "turn.plan.guardrails",
            "turn.plan.capabilities",
            "turn.plan.roles",
            "turn.plan.areas",
            "turn.plan.context",
            "turn.plan.repo-checks",
        ],
    ],
    [
        "native Codex, told of the tree's dependencies in prose and of the skills its loader does not read",
        { agent: "codex" },
        context,
        {},
        [
            "turn.plan.settings",
            "turn.plan.window",
            "turn.plan.privacy",
            "turn.plan.guardrails",
            "turn.plan.capabilities",
            "turn.plan.deps",
            "turn.plan.roles",
            "turn.plan.areas",
            "turn.plan.skills",
            "turn.plan.context",
            "turn.plan.repo-checks",
        ],
    ],
    [
        "a resumed Codex session, which would throw the probe's answer away",
        { agent: "codex" },
        resumed,
        {},
        [
            "turn.plan.settings",
            "turn.plan.window",
            "turn.plan.privacy",
            "turn.plan.guardrails",
            "turn.plan.capabilities",
            "turn.plan.roles",
            "turn.plan.areas",
            "turn.plan.context",
            "turn.plan.repo-checks",
        ],
    ],
    [
        "OpenCode's opening turn, which is sent the skill catalogue",
        { agent: "grok" },
        context,
        {},
        [
            "turn.plan.settings",
            "turn.plan.window",
            "turn.plan.privacy",
            "turn.plan.guardrails",
            "turn.plan.capabilities",
            "turn.plan.deps",
            "turn.plan.roles",
            "turn.plan.areas",
            "turn.plan.skills",
            "turn.plan.context",
            "turn.plan.repo-checks",
        ],
    ],
    [
        "an OpenCode follow-up, whose session already carries the catalogue",
        { agent: "grok", conversationId: "c-grok" },
        resumed,
        { agents: conversationAt(2) },
        [
            "turn.plan.settings",
            "turn.plan.window",
            "turn.plan.privacy",
            "turn.plan.guardrails",
            "turn.plan.capabilities",
            "turn.plan.roles",
            "turn.plan.areas",
            "turn.plan.context",
            "turn.plan.repo-checks",
        ],
    ],
    [
        "a card that drops the checks note, which is never read for it",
        { agent: "claude", actsAs: "quiet" },
        context,
        { roles: unstubbed<Services["roles"]>("roles", { list: async () => [QUIET] }) },
        [
            "turn.plan.settings",
            "turn.plan.window",
            "turn.plan.privacy",
            "turn.plan.guardrails",
            "turn.plan.capabilities",
            "turn.plan.roles",
            "turn.plan.areas",
            "turn.plan.context",
            "turn.plan.repo-checks",
        ],
    ],
] as const)("the reads for %s", async (_case, input, turnContext, overrides, spans) => {
    const opened: string[] = [];
    const perf = unstubbed<Services["perf"]>("perf", {
        track: (op, _fields, run) => {
            opened.push(op);
            return run();
        },
    });

    await gatherTurnFacts(servicesWith({ ...overrides, perf }), turn(input), turnContext);

    expect(opened).toEqual([...spans]);
});

const gateOn = (subject: string): CredentialGate => ({ subject, kind: "capability", approvers: ["ada@example.com"], scope: "conversation" });

test("the releases are the ones held when the gates were read, not a store the decision could see move", async () => {
    const grants = createCredentialGrants();
    grants.grant("c-gated", "reddit-main", { approvedBy: "ada@example.com", at: 1 });
    const services = servicesWith({
        credentialGrants: grants,
        credentialGates: unstubbed<Services["credentialGates"]>("credentialGates", { list: async () => [gateOn("reddit-main"), gateOn("github")] }),
        agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }),
    });

    const facts = admitted(await gatherTurnFacts(services, turn({ conversationId: "c-gated" }), context));
    grants.forget("c-gated");

    expect(facts.releases.has("c-gated", "reddit-main")).toEqual({ approvedBy: "ada@example.com", at: 1 });
    expect(facts.releases.has("c-gated", "github")).toBeUndefined();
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
] as const)("the checks-after-landing note is sent on %s", async (_case, conversationId, entry, forkOf, sent) => {
    const services = checkedWorkspace([TURN_CHECK], true, { agents: unstubbed<Services["agents"]>("agents", { entry: () => entry }) });

    const facts = admitted(await gatherTurnFacts(services, turn({ conversationId, forkOf }), context));

    expect(facts.landingChecksNote?.title).toBe(sent ? LANDING_CHECKS_NOTE_TITLE : undefined);
});

// The composer's Start fresh leaves the session that held the note behind, as a compaction does.
test("the checks-after-landing note is sent again on a follow-up that starts its conversation fresh", async () => {
    const services = checkedWorkspace([TURN_CHECK], true, { agents: unstubbed<Services["agents"]>("agents", { entry: () => conversationAfter(3) }) });

    const facts = admitted(await gatherTurnFacts(services, turn({ conversationId: "c-asked", startFresh: true }), context));

    expect(facts.landingChecksNote?.title).toBe(LANDING_CHECKS_NOTE_TITLE);
});

// Only an isolated turn of the Claude Code loop meets a repository's end-of-turn checks, and the note says they "may" run,
// so every runtime is read the same one.
test.each(["claude", "codex", "grok"] as const)("%s is read the note on its opening message like every other runtime", async (agent) => {
    const services = checkedWorkspace([TURN_CHECK], true, { agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }) });

    const facts = admitted(await gatherTurnFacts(services, turn({ agent, conversationId: `c-${agent}` }), context));

    expect(facts.landingChecksNote?.text).toContain("These checks do not gate landing");
});

// What a fresh sandbox is: no repository declares anything, so its opening "hi" carries no note about checks that never
// run; nor does a workspace whose only checks run per edit, or whose `turn` check the owner has not adopted, since a
// check nobody switched on runs nothing.
test.each([
    ["declares no checks", [], true],
    ["declares only per-edit checks", [{ when: "edit", run: "pnpm lint {file}" }], true],
    ["declares a turn check the owner has not adopted", [TURN_CHECK], false],
    ["declares only a retired land check", [{ when: "land", run: "pnpm verify" }], true],
] as const)("an opening message in a workspace that %s is sent no checks note", async (_case, checks, adopted) => {
    const services = checkedWorkspace(checks, adopted, { agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }) });

    const facts = admitted(await gatherTurnFacts(services, turn({ conversationId: "c-unchecked" }), context));

    expect(facts.landingChecksNote).toBeUndefined();
});
