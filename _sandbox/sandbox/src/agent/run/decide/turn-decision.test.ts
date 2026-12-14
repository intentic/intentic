import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { CredentialGate } from "@intentic/sandbox-contract/schemas/secrets";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import type { ToolCeiling } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import { type Rule, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { MemoryReading } from "@intentic/constants/memory-room";
import type { Admission } from "../../../workload/resource-budget.js";
import { createCredentialGrants } from "../../../secrets/credential-grants.js";
import { REACH_ALL } from "../../../secrets/credential-reach.js";
import { GATED_CREDENTIALS_TITLE } from "../../../secrets/credential-gating.js";
import { WORKSPACE_MAP_NOTE_TITLE } from "@intentic/agent-context/workspace-map";
import { GUIDANCE_ON_DEMAND_REVISION, MAP_COMPARISON } from "./experiments.js";
import { opt } from "../../../opt.js";
import type { ChildSupervisor } from "../../subagents/children.js";
import type { TurnContext } from "../../providers/adapter.js";
import { experimentArm } from "@intentic/agent-context/experiments";
import { conversationAfter } from "../../../conversations/registry/agents-store.testing.js";
import { LANDING_CHECKS_NOTE } from "../../prompt/checks-note.js";
import { sharedTreeNote, WORKTREE_NOTE_TITLE } from "../../prompt/turn-preamble.js";
import { base, budgetOn, context, memoryReading, ROOT, turn } from "../turn/turn-plan.testing.js";
import { decideTurn, spawnNoteFor, type TurnDecision } from "./turn-decision.js";
import type { AdmittedTurnFacts, TurnFacts } from "./turn-facts.js";
import { SPAWN_NOTE_HEADER, SPAWN_NOTE_TITLE, LANDING_CHECKS_NOTE_TITLE,IN_FLIGHT_NOTE_HEADER,IN_FLIGHT_NOTE_TITLE, REMEMBER_NOTE_TITLE } from "../../../sessions/vocabulary/prompt-envelope.js";

// decideTurn over facts stated as values: no services, no disk, no clock. Which reads a turn pays for is
// turn-facts.integration.test.ts's subject, and that planTurn joins the two up is turn-plan.test.ts's.

// An unconfigured workspace: nothing installed, gated, declared or read, and the schema's own settings.
const FACTS: AdmittedTurnFacts = {
    root: ROOT,
    entry: undefined,
    settings: SandboxSettingsSchema.parse({}),
    repoChecks: [],
    declared: undefined,
    installed: [],
    setup: [],
    roles: [],
    areas: [],
    profiles: [],
    harness: {},
    skillCatalog: undefined,
    contextNote: undefined,
    gates: [],
    releases: createCredentialGrants(),
    reach: REACH_ALL,
    accessReach: REACH_ALL,
    ceiling: undefined,
    accessCeiling: undefined,
    rolePrompt: undefined,
    memoryNote: undefined,
    mapNote: undefined,
    landingChecksNote: undefined,
    sessionStore: `${ROOT}/sessions`,
};

// A refusal here is the test failing, said with the refusal's own words.
const decided = (facts: TurnFacts, input = turn(), turnContext: TurnContext = context): TurnDecision => {
    const decision = decideTurn(facts, input, turnContext);
    if (!decision.ok) {
        throw new Error(`refused: ${decision.message}`);
    }
    return decision;
};

const titles = (decision: TurnDecision): string[] => (decision.context.base.spec.notes ?? []).map((note) => note.title);

// The first of a run of ids whose arm under `salt` is `arm`, so a fixture names its arm rather than a lucky id.
const conversationIn = (salt: string, arm: boolean): string => {
    const id = Array.from({ length: 64 }, (_, index) => `conversation-${index}`).find((each) => experimentArm(salt, each, 0.5) === arm);
    if (id === undefined) {
        throw new Error(`no conversation draws ${String(arm)} under ${salt}`);
    }
    return id;
};

// the memory gate

const GIB = 1024 ** 3;
// 15.5 GiB resident and 7 swapped against a 16 GiB cap: short for a person and for background work alike. The swap is
// named in the refusal but no longer counted against the cap, which bounds resident pages only (memory-room.mjs).
const SHORT: MemoryReading = memoryReading(16, 15.5, 7);
const ROOMY: MemoryReading = memoryReading(16, 4);

const factsAfter = (admission: Admission): TurnFacts =>
    admission.verdict === "run"
        ? FACTS
        : {
              held: {
                  message: admission.message,
                  ...(admission.verdict === "refuse" && admission.memory !== undefined ? { memory: admission.memory } : {}),
              },
          };

// The door's own request, as gatherTurnFacts makes it: work nobody waits on is held for room, then turned away.
const press = (budget: ReturnType<typeof budgetOn>, unattended: boolean): Promise<Admission> =>
    budget.admit({ workload: "agentRuntime", attended: !unattended, actor: "ada@example.com", ...(unattended ? { wait: {} } : {}) });

test.each([
    ["a person is held on the first press of a spell and let through on the next", SHORT, false, [false, true]],
    ["background work is held on every short reading, since nobody is there to be told", SHORT, true, [false, false]],
    ["a box with room holds nobody", ROOMY, false, [true, true]],
] as const)("the memory gate: %s", async (_case, reading, unattended, expected) => {
    const budget = budgetOn(reading, { waitDeadlineMs: 20 });
    const presses: boolean[] = [];
    for (const _ of expected) {
        // the presses are in order: the second reads the first's warning.
        presses.push(decideTurn(factsAfter(await press(budget, unattended)), turn(), context).ok);
    }
    expect(presses).toEqual([...expected]);
});

test("a held turn is refused with the reading behind it, and owes the log nothing", async () => {
    const held = await press(budgetOn(SHORT), false);
    if (held.verdict !== "refuse") {
        throw new Error("the fixture's box is meant to be short");
    }

    expect(decideTurn(factsAfter(held), turn(), context)).toEqual({
        ok: false,
        code: "sandbox-memory-low",
        message: held.message,
        memory: { limitBytes: 16 * GIB, residentBytes: 15.5 * GIB, swapBytes: 7 * GIB },
        warnings: [],
        spawn: false,
    });
});

// who the turn acts as

const NPMJS: Capability = { id: "npmjs", kind: "browser", config: { platform: "npmjs" } };

test("a turn acting as a card this workspace lacks reaches no account and no tool, and the log names the card", () => {
    const decision = decided({ ...FACTS, installed: [NPMJS] }, turn({ actsAs: "ghost" }));

    expect(decision.warnings).toEqual([{ fields: { actsAs: "ghost" }, message: "role: no such card, this turn reaches no account and no tools" }]);
    expect(decision.granted).toEqual([]);
    expect(decision.context.base.policy.disallowedTools).toEqual([
        "Read",
        "Glob",
        "Grep",
        "NotebookRead",
        "Edit",
        "Write",
        "NotebookEdit",
        "Bash",
        "BashOutput",
        "KillShell",
        "WebFetch",
        "WebSearch",
        "Agent",
        "Task",
        "Workflow",
        "Skill(npmjs)",
    ]);
    expect(decision.context.role?.reason).toBe("unknown-role");
});

test.each([
    ["no card named", undefined],
    ["a card the workspace holds", "writer"],
] as const)("%s owes the log nothing", (_case, actsAs) => {
    const writer: Role = { id: "writer", capabilities: ["npmjs"] };

    const decision = decided({ ...FACTS, installed: [NPMJS], roles: [writer] }, turn({ actsAs }));

    expect(decision.warnings).toEqual([]);
    expect(decision.granted).toEqual([NPMJS]);
});

// what the owner's gates withhold

const REDDIT: Capability = { id: "reddit-main", kind: "browser", config: { platform: "reddit" } };
const GITHUB: Capability = { id: "github", kind: "cli", config: { provider: "github" } };
const gateOn = (subject: string): CredentialGate => ({ subject, kind: "capability", approvers: ["ada@example.com"], scope: "conversation" });
const withEnv: TurnContext = { ...context, base: { ...base, tools: { ...base.tools, cliEnv: { TOKEN_GITHUB: "gho_secret", PATH: "/usr/bin" } } } };

test.each([
    ["with no release", undefined, false],
    ["released in this conversation", "c-gated", true],
    ["released in another conversation", "c-other", false],
] as const)("a gated account %s", (_case, releasedIn, mounted) => {
    const releases = createCredentialGrants();
    if (releasedIn !== undefined) {
        releases.grant(releasedIn, "reddit-main", { approvedBy: "ada@example.com", at: 1 });
    }

    const decision = decided({ ...FACTS, installed: [REDDIT], gates: [gateOn("reddit-main")], releases }, turn({ conversationId: "c-gated" }));

    expect(decision.granted).toEqual(mounted ? [REDDIT] : []);
    expect(decision.context.base.policy.disallowedTools).toEqual(mounted ? undefined : ["Skill(reddit-main)"]);
    // honoured's note, since an absence alone reads as an account that is not connected. A main-tree opening turn is
    // told its root is the shared checkout first, whatever it holds.
    expect(decision.context.base.spec.notes).toEqual(
        mounted
            ? [sharedTreeNote(ROOT)]
            : [
                  sharedTreeNote(ROOT),
                  {
                      title: GATED_CREDENTIALS_TITLE,
                      text: expect.stringContaining('- `reddit-main` needs approval from ada@example.com: `secrets request reddit-main --why "…"`'),
                  },
              ],
    );
});

test("a gated connector loses its variables from the shell and its skill, and nothing else in the environment", () => {
    const decision = decided({ ...FACTS, installed: [GITHUB], gates: [gateOn("github")] }, turn({ conversationId: "c-gated" }), withEnv);

    expect(decision.context.base.tools.cliEnv).toEqual({ PATH: "/usr/bin" });
    expect(decision.context.base.policy.disallowedTools).toEqual(["Skill(github)"]);
    expect(titles(decision)).toEqual([WORKTREE_NOTE_TITLE, GATED_CREDENTIALS_TITLE]);
});

// the project map: an opening, non-fork message, and only in the treatment arm of a measured conversation

// Tool search, the stable prompt and the hot set measure every Claude Code conversation by default; the tables about the
// other experiments hold them out of the comparison so each reads only its own stamps. Their own tables are further down.
const TOOLS_UNMEASURED = { toolSearchHoldout: 0, stableSystemPromptHoldout: 0, toolHotSetHoldout: 0, guidanceOnDemandHoldout: 0, contextPruneHoldout: 0, meterLineHoldout: 0 } as const;

const MAP = "## Map of this project\n\nbilling/ takes the payments; mailer/ sends the receipts.";
const MAP_ON = SandboxSettingsSchema.parse({ workspaceMap: true, ...TOOLS_UNMEASURED });
const MAP_MEASURED = SandboxSettingsSchema.parse({ workspaceMap: true, workspaceMapHoldout: 0.5, ...TOOLS_UNMEASURED });
const MAP_TREATED = conversationIn("workspace-map-or-none", true);
const MAP_CONTROL = conversationIn("workspace-map-or-none", false);
const LEAN: Role = { id: "lean", capabilities: [], briefing: { omit: ["map"] } };
// A conversation cut from another, on its first turn.
const FORK = { conversationId: "parent", keep: 2, files: "now" } as const;

test.each([
    ["an opening turn with the map on and nothing measured", MAP_ON, { conversationId: undefined }, undefined, true, { mapChars: MAP.length }],
    [
        "the opening turn of a treated conversation",
        MAP_MEASURED,
        { conversationId: MAP_TREATED },
        undefined,
        true,
        { turnIndex: 0, mapArm: true, mapCohort: MAP_COMPARISON, mapChars: MAP.length },
    ],
    [
        "the opening turn of a control conversation",
        MAP_MEASURED,
        { conversationId: MAP_CONTROL },
        undefined,
        false,
        { turnIndex: 0, mapArm: false, mapCohort: MAP_COMPARISON },
    ],
    [
        "a fork's opening turn",
        MAP_MEASURED,
        { conversationId: MAP_TREATED, forkOf: FORK },
        undefined,
        false,
        { turnIndex: 0, mapArm: true, mapCohort: MAP_COMPARISON },
    ],
    [
        "a follow-up, whose transcript already holds the map",
        MAP_MEASURED,
        { conversationId: MAP_TREATED },
        3,
        false,
        { turnIndex: 3, mapArm: true, mapCohort: MAP_COMPARISON },
    ],
    [
        "a card that drops the map, taken out of the experiment",
        MAP_MEASURED,
        { conversationId: MAP_TREATED, actsAs: "lean" },
        undefined,
        false,
        { turnIndex: 0 },
    ],
    [
        "a child another conversation spawned, taken out of the experiment",
        MAP_MEASURED,
        { conversationId: MAP_TREATED },
        "spawned",
        false,
        { turnIndex: 0 },
    ],
    [
        "a workspace with the map off",
        SandboxSettingsSchema.parse({ workspaceMap: false, workspaceMapHoldout: 0.5, ...TOOLS_UNMEASURED }),
        { conversationId: MAP_TREATED },
        undefined,
        false,
        { turnIndex: 0 },
    ],
] as const)("the map on %s", (_case, settings, input, turns, sent, experiments) => {
    // A spawned child's starter is latched as its parent before its opening turn is planned.
    const entry =
        turns === undefined ? undefined : turns === "spawned" ? conversationAfter(0, { identity: { startedBy: "agent:parent" } }) : conversationAfter(turns);

    const decision = decided({ ...FACTS, settings, entry, roles: [LEAN], mapNote: MAP }, turn(input));

    expect(titles(decision).includes(WORKSPACE_MAP_NOTE_TITLE)).toBe(sent);
    expect(decision.experiments).toEqual(experiments);
});

// what runs after the work lands: told to every runtime alike, isolated or not, whenever the facts carry the note (when a
// turn owes it is turn-facts.integration.test.ts's), and never past a card that dropped it

// The note as gatherTurnFacts reads it for a turn that owes it, with the main tree passing.
const LANDING_NOTE = LANDING_CHECKS_NOTE;
const QUIET: Role = { id: "quiet", capabilities: [], briefing: { omit: ["checks"] } };
const IN_WORKTREE: TurnContext = { ...context, localCwd: `${ROOT}-worktree`, effectiveCwd: `${ROOT}-worktree` };

test.each([
    ["the Claude Code loop on the main tree", "claude", context],
    ["the Claude Code loop in its own worktree", "claude", IN_WORKTREE],
    ["native Codex on the main tree", "codex", context],
    ["native Codex in its own worktree", "codex", IN_WORKTREE],
    ["OpenCode", "grok", context],
] as const)("the checks-after-landing note reaches %s", (_case, agent, turnContext) => {
    const decision = decided({ ...FACTS, landingChecksNote: LANDING_NOTE }, turn({ agent, conversationId: "c-checks" }), turnContext);

    expect(decision.context.base.spec.notes?.filter((note) => note.title === LANDING_CHECKS_NOTE_TITLE)).toEqual([LANDING_NOTE]);
});

test("a turn whose facts carry no checks note is told nothing about checks, whatever rules stand", () => {
    const declared: Rule = {
        id: "repo-check-root-0",
        label: "Lint the edit",
        moment: "file.edited",
        when: { repo: "root" },
        action: { kind: "command", command: "pnpm lint {file}", timeoutMs: 900_000 },
        enabled: true,
    };

    const decision = decided({ ...FACTS, repoChecks: [declared] }, turn({ agent: "codex" }), IN_WORKTREE);

    expect(decision.context.settings?.rules.map((rule) => rule.id)).toEqual(["repo-check-root-0"]);
    expect(titles(decision)).not.toContain(LANDING_CHECKS_NOTE_TITLE);
});

// The owner's standing go-ahead reaches the turn's policy, which both prompt composers read it off (decide/proceed.ts
// resolves whose answer it is); off, the policy carries nothing, which is what every turn read before it.
test("a turn planned with the owner's go-ahead carries it on its policy, and one without carries nothing", () => {
    expect(decided({ ...FACTS, proceed: true }).context.base.policy.proceed).toBe(true);
    expect(Object.keys(decided({ ...FACTS, proceed: false }).context.base.policy)).not.toContain("proceed");
    expect(Object.keys(decided(FACTS).context.base.policy)).not.toContain("proceed");
});

// The sandbox's mode reaches the turn's policy, which both prompt composers and every runtime's command gate read
// (TurnPolicy.handsOff); hands-on, the policy carries nothing, which is what every turn read before the mode.
test("a turn in a hands-off sandbox carries the mode on its policy, and one in a hands-on sandbox carries nothing", () => {
    expect(decided({ ...FACTS, settings: SandboxSettingsSchema.parse({ mode: "hands-off" }) }).context.base.policy.handsOff).toBe(true);
    expect(Object.keys(decided({ ...FACTS, settings: SandboxSettingsSchema.parse({ mode: "hands-on" }) }).context.base.policy)).not.toContain("handsOff");
    expect(Object.keys(decided(FACTS).context.base.policy)).not.toContain("handsOff");
});

test("a card that drops the checks note never shows it, even where the facts carry one", () => {
    const decision = decided({ ...FACTS, roles: [QUIET], landingChecksNote: LANDING_NOTE }, turn({ actsAs: "quiet", conversationId: "c-quiet" }));

    expect(titles(decision)).not.toContain(LANDING_CHECKS_NOTE_TITLE);
});

// tool search: native Claude on the Claude Code loop draws an arm; the arm is the switch the CLI is handed

const TOOLS_MEASURED = SandboxSettingsSchema.parse({ toolSearch: true, toolSearchHoldout: 0.5, stableSystemPromptHoldout: 0, toolHotSetHoldout: 0, guidanceOnDemandHoldout: 0, contextPruneHoldout: 0, meterLineHoldout: 0 });

test.each([
    ["a treated Claude conversation", TOOLS_MEASURED, "claude", conversationIn("tool-search", true), true, { turnIndex: 0, toolSearchArm: true }],
    ["a control Claude conversation", TOOLS_MEASURED, "claude", conversationIn("tool-search", false), false, { turnIndex: 0, toolSearchArm: false }],
    ["a Claude conversation with nothing held out", SandboxSettingsSchema.parse(TOOLS_UNMEASURED), "claude", "c-tools", true, { turnIndex: 0 }],
    ["a Claude conversation with the switch off", SandboxSettingsSchema.parse({ toolSearch: false, stableSystemPromptHoldout: 0, guidanceOnDemandHoldout: 0, contextPruneHoldout: 0, meterLineHoldout: 0 }), "claude", "c-tools", false, { turnIndex: 0 }],
    ["a Claude turn with no conversation", TOOLS_MEASURED, "claude", undefined, true, {}],
    ["native Codex, which the switch does not reach", TOOLS_MEASURED, "codex", conversationIn("tool-search", true), undefined, { turnIndex: 0 }],
] as const)("tool search on %s", (_case, settings, agent, conversationId, toolSearch, experiments) => {
    const decision = decided({ ...FACTS, settings }, turn({ agent, ...opt("conversationId", conversationId) }));

    expect(decision.context.toolSearch).toBe(toolSearch);
    expect(decision.experiments).toEqual(experiments);
});

// the stable prompt: the Claude Code loop draws an arm, and the arm decides where the moving guidance is said

const STABLE_MEASURED = SandboxSettingsSchema.parse({ stableSystemPromptHoldout: 0.5, toolSearchHoldout: 0, toolHotSetHoldout: 0, guidanceOnDemandHoldout: 0, contextPruneHoldout: 0, meterLineHoldout: 0 });

test.each([
    ["a treated Claude conversation", STABLE_MEASURED, "claude", conversationIn("stable-system-prompt", true), true, { turnIndex: 0, stablePromptArm: true }],
    ["a control Claude conversation", STABLE_MEASURED, "claude", conversationIn("stable-system-prompt", false), false, { turnIndex: 0, stablePromptArm: false }],
    ["a conversation with nothing held out", SandboxSettingsSchema.parse(TOOLS_UNMEASURED), "claude", "c-stable", true, { turnIndex: 0 }],
    ["a conversation with the switch off", SandboxSettingsSchema.parse({ stableSystemPrompt: false, toolSearchHoldout: 0, toolHotSetHoldout: 0, guidanceOnDemandHoldout: 0, contextPruneHoldout: 0, meterLineHoldout: 0 }), "claude", "c-stable", false, { turnIndex: 0 }],
    ["native Codex, whose guidance holds nothing that moves", STABLE_MEASURED, "codex", conversationIn("stable-system-prompt", true), undefined, { turnIndex: 0 }],
] as const)("the stable prompt on %s", (_case, settings, agent, conversationId, stablePrompt, experiments) => {
    const decision = decided({ ...FACTS, settings }, turn({ agent, conversationId }));

    expect(decision.context.base.spec.stablePrompt).toBe(stablePrompt);
    expect(decision.experiments).toEqual(experiments);
});

// the hot set: a conversation whose tool search defers anything draws an arm; the arm is which daemon tools stay loaded

const HOT_SET_MEASURED = SandboxSettingsSchema.parse({ toolHotSetHoldout: 0.5, toolSearchHoldout: 0, stableSystemPromptHoldout: 0, guidanceOnDemandHoldout: 0, contextPruneHoldout: 0, meterLineHoldout: 0 });

test.each([
    ["a treated Claude conversation", HOT_SET_MEASURED, "claude", conversationIn("tool-hot-set", true), true, { turnIndex: 0, toolHotSetArm: true }],
    ["a control Claude conversation", HOT_SET_MEASURED, "claude", conversationIn("tool-hot-set", false), false, { turnIndex: 0, toolHotSetArm: false }],
    ["a conversation with nothing held out", SandboxSettingsSchema.parse(TOOLS_UNMEASURED), "claude", "c-hot", true, { turnIndex: 0 }],
    ["a conversation with the switch off", SandboxSettingsSchema.parse({ ...TOOLS_UNMEASURED, toolHotSet: false }), "claude", "c-hot", false, { turnIndex: 0 }],
    // Every tool loads anyway with tool search off: out of the experiment, not in its control group.
    ["a conversation with tool search off", SandboxSettingsSchema.parse({ ...TOOLS_UNMEASURED, toolSearch: false, toolHotSetHoldout: 0.5 }), "claude", conversationIn("tool-hot-set", true), undefined, { turnIndex: 0 }],
    ["native Codex, which reads no loading flag", HOT_SET_MEASURED, "codex", conversationIn("tool-hot-set", true), undefined, { turnIndex: 0 }],
] as const)("the hot set on %s", (_case, settings, agent, conversationId, hotSet, experiments) => {
    const decision = decided({ ...FACTS, settings }, turn({ agent, conversationId }));

    expect(decision.context.toolHotSet).toBe(hotSet);
    expect(decision.experiments).toEqual(experiments);
});

// the on-demand guidance: the Claude Code loop draws an arm; the arm decides whether a rarely needed capability is said
// in one line or in full

const ON_DEMAND_MEASURED = SandboxSettingsSchema.parse({ ...TOOLS_UNMEASURED, guidanceOnDemandHoldout: 0.5 });

test.each([
    [
        "a treated Claude conversation",
        ON_DEMAND_MEASURED,
        "claude",
        conversationIn("guidance-on-demand", true),
        true,
        { turnIndex: 0, guidanceOnDemandArm: true, guidanceOnDemandCohort: GUIDANCE_ON_DEMAND_REVISION },
    ],
    [
        "a control Claude conversation",
        ON_DEMAND_MEASURED,
        "claude",
        conversationIn("guidance-on-demand", false),
        false,
        { turnIndex: 0, guidanceOnDemandArm: false, guidanceOnDemandCohort: GUIDANCE_ON_DEMAND_REVISION },
    ],
    ["a conversation with nothing held out", SandboxSettingsSchema.parse(TOOLS_UNMEASURED), "claude", "c-on-demand", true, { turnIndex: 0 }],
    ["a conversation with the switch off", SandboxSettingsSchema.parse({ ...TOOLS_UNMEASURED, guidanceOnDemand: false, guidanceOnDemandHoldout: 0.5 }), "claude", "c-on-demand", false, { turnIndex: 0 }],
    ["native Codex, whose guidance tells every capability in full", ON_DEMAND_MEASURED, "codex", conversationIn("guidance-on-demand", true), undefined, { turnIndex: 0 }],
] as const)("the on-demand guidance on %s", (_case, settings, agent, conversationId, onDemand, experiments) => {
    const decision = decided({ ...FACTS, settings }, turn({ agent, conversationId }));

    expect(decision.context.base.spec.guidanceOnDemand).toBe(onDemand);
    expect(decision.experiments).toEqual(experiments);
});

// the lean guidance: drawn only where nobody reads along and the model is frontier tier; any other turn is out of the
// experiment, never in its control group, and keeps the full block

const LEAN_MEASURED = SandboxSettingsSchema.parse({ ...TOOLS_UNMEASURED, guidanceLeanHoldout: 0.5 });
const LEAN_SALT = "guidance-lean-unwatched";
const OPUS = "claude-opus-5-5";
const SONNET = "claude-sonnet-5-5";
const CHILD: AdmittedTurnFacts = { ...FACTS, spawnDepth: 1 };

test.each([
    ["a treated unattended turn on Opus", LEAN_MEASURED, FACTS, { unattended: true, model: OPUS }, true, true],
    ["a control unattended turn on Opus", LEAN_MEASURED, FACTS, { unattended: true, model: OPUS }, false, false],
    ["a treated spawned child on Opus", LEAN_MEASURED, CHILD, { model: OPUS }, true, true],
    ["a person's turn on Opus", LEAN_MEASURED, FACTS, { model: OPUS }, true, undefined],
    ["an unattended turn on Sonnet", LEAN_MEASURED, FACTS, { unattended: true, model: SONNET }, true, undefined],
    ["a spawned child on Sonnet", LEAN_MEASURED, CHILD, { model: SONNET }, true, undefined],
    ["an unattended turn naming no model", LEAN_MEASURED, FACTS, { unattended: true }, true, undefined],
    ["native Codex's frontier model, unattended", LEAN_MEASURED, FACTS, { unattended: true, model: "gpt-5.6-sol", agent: "codex" }, true, true],
] as const)("the lean guidance on %s", (_case, settings, facts, over, drawn, lean) => {
    const decision = decided({ ...facts, settings }, turn({ ...over, conversationId: conversationIn(LEAN_SALT, drawn) }));

    expect(decision.context.base.spec.guidanceLean).toBe(lean);
    expect(decision.experiments).toEqual(lean === undefined ? { turnIndex: 0 } : { turnIndex: 0, guidanceLeanArm: lean });
});

test.each([
    ["nothing held out", SandboxSettingsSchema.parse({ ...TOOLS_UNMEASURED, guidanceLeanHoldout: 0 }), true],
    ["the switch off", SandboxSettingsSchema.parse({ ...TOOLS_UNMEASURED, guidanceLean: false, guidanceLeanHoldout: 0.5 }), false],
] as const)("the lean guidance with %s draws no arm and sends what the switch says", (_case, settings, lean) => {
    const decision = decided({ ...FACTS, settings }, turn({ unattended: true, model: OPUS, conversationId: "c-lean" }));

    expect(decision.context.base.spec.guidanceLean).toBe(lean);
    expect(decision.experiments).toEqual({ turnIndex: 0 });
});

// the context prune: the Claude Code loop draws an arm; the arm is whether the agent has the tool for pruning its context

const PRUNE_MEASURED = SandboxSettingsSchema.parse({ ...TOOLS_UNMEASURED, contextPruneHoldout: 0.5 });

test.each([
    ["a treated Claude conversation", PRUNE_MEASURED, "claude", conversationIn("context-prune", true), true, { turnIndex: 0, contextPruneArm: true }],
    ["a control Claude conversation", PRUNE_MEASURED, "claude", conversationIn("context-prune", false), false, { turnIndex: 0, contextPruneArm: false }],
    ["a conversation with nothing held out", SandboxSettingsSchema.parse(TOOLS_UNMEASURED), "claude", "c-prune", true, { turnIndex: 0 }],
    ["a conversation with the switch off", SandboxSettingsSchema.parse({ ...TOOLS_UNMEASURED, contextPrune: false, contextPruneHoldout: 0.5 }), "claude", "c-prune", false, { turnIndex: 0 }],
    ["native Codex, whose loop has no such tool", PRUNE_MEASURED, "codex", conversationIn("context-prune", true), undefined, { turnIndex: 0 }],
] as const)("the context prune on %s", (_case, settings, agent, conversationId, prune, experiments) => {
    const decision = decided({ ...FACTS, settings }, turn({ agent, conversationId }));

    expect(decision.context.contextPrune).toBe(prune);
    expect(decision.experiments).toEqual(experiments);
});

// the meter line: the Claude Code loop draws an arm; the arm decides whether each tool result carries the harness's line

const METER_MEASURED = SandboxSettingsSchema.parse({ ...TOOLS_UNMEASURED, meterLineHoldout: 0.5 });

test.each([
    ["a treated Claude conversation", METER_MEASURED, "claude", conversationIn("meter-line", true), true, { turnIndex: 0, meterLineArm: true }],
    ["a control Claude conversation", METER_MEASURED, "claude", conversationIn("meter-line", false), false, { turnIndex: 0, meterLineArm: false }],
    ["a conversation with nothing held out", SandboxSettingsSchema.parse(TOOLS_UNMEASURED), "claude", "c-meter", true, { turnIndex: 0 }],
    ["a conversation with the switch off", SandboxSettingsSchema.parse({ ...TOOLS_UNMEASURED, meterLine: false, meterLineHoldout: 0.5 }), "claude", "c-meter", false, { turnIndex: 0 }],
    ["native Codex, whose loop takes no hook", METER_MEASURED, "codex", conversationIn("meter-line", true), undefined, { turnIndex: 0 }],
] as const)("the meter line on %s", (_case, settings, agent, conversationId, meterLine, experiments) => {
    const decision = decided({ ...FACTS, settings }, turn({ agent, conversationId }));

    expect(decision.context.base.spec.meterLine).toBe(meterLine);
    expect(decision.experiments).toEqual(experiments);
});

// the window: the last gate, measured on the prompt as it will be sent

const SMALL_WINDOW = { window: 16_384, onACard: true };
const withChildren: TurnContext = { ...context, children: unstubbed<ChildSupervisor>("children", {}) };

test("a window that cannot hold the loop refuses, and the log says how short it fell", () => {
    const decision = decideTurn({ ...FACTS, declared: SMALL_WINDOW }, turn({ agent: "endpoint/tiny", model: "llama" }), context);

    expect(decision).toMatchObject({ ok: false, code: "context-window-too-small", message: expect.stringContaining("16,384 tokens") });
    expect(decision.warnings).toEqual([
        {
            fields: { provider: "endpoint/tiny", model: "llama", window: 16_384, needed: expect.any(Number) },
            message: "context: the model's window cannot hold a turn of this loop, refused before sending",
        },
    ]);
});

// A tool list is kept only by a runtime that checks every call against it; any other would run the turn with its whole
// toolbox, so the turn is turned away before anything spawns.
test("a turn held to a tool list is turned away on a runtime that cannot keep one, and runs on one that can", () => {
    const refused = decideTurn(FACTS, turn({ agent: "devin", allowedTools: ["Read", "Grep"] }), context);
    expect(refused).toMatchObject({ ok: false, code: "tools-unenforced", message: expect.stringContaining("Read, Grep"), spawn: false });
    expect(refused.warnings).toEqual([
        {
            fields: { provider: "devin", harness: "native", tools: 2 },
            message: "tools: the turn carries a tool list its runtime cannot keep, refused before sending",
        },
    ]);
    expect(decideTurn(FACTS, turn({ agent: "devin" }), context)).not.toMatchObject({ code: "tools-unenforced" });
    // OpenCode keeps one too: the turn's session rules deny every action off the list (runtimes/opencode/allowlist).
    expect(decideTurn(FACTS, turn({ agent: "grok", allowedTools: ["Read"] }), context)).not.toMatchObject({ code: "tools-unenforced" });
    expect(decideTurn(FACTS, turn({ agent: "grok", harness: "claude-code", allowedTools: ["Read"] }), context)).not.toMatchObject({ code: "tools-unenforced" });
    // Codex's own loop keeps a list: its PreToolUse hook puts every call to the door's gate (codex-hooks.ts).
    expect(decideTurn(FACTS, turn({ agent: "codex", allowedTools: ["Read"] }), context)).not.toMatchObject({ code: "tools-unenforced" });
});

// An endpoint's Reasoning field, as the served row carries it for the model the turn resolved to: the effort a turn
// names is judged on that model's profile and on what the runtime that sends it can say.
const withEffort = (effort: string | undefined): TurnContext => ({ ...context, base: { ...base, spec: { ...base.spec, ...opt("effort", effort) } } });
const profiled = (profile: NonNullable<AdmittedTurnFacts["reasoning"]>["profile"]): AdmittedTurnFacts => ({ ...FACTS, reasoning: { model: "gpt-oss 20B", profile } });
const ON_ENDPOINT = { agent: "endpoint/lab", model: "gpt-oss:20b" } as const;
const sentEffort = (facts: TurnFacts, effort: string | undefined, input = turn(ON_ENDPOINT)): string | undefined =>
    decided(facts, input, withEffort(effort)).context.base.spec.effort;

test("an effort off the model's declared list is refused before sending, naming the choices and where to correct it", () => {
    const decision = decideTurn(profiled({ mode: "inherit", allowedEfforts: ["low", "medium", "high"] }), turn(ON_ENDPOINT), withEffort("max"));
    expect(decision).toMatchObject({ ok: false, code: "effort-invalid", spawn: false });
    expect(decision.ok ? "" : decision.message).toBe(
        'gpt-oss 20B takes only low, medium, high effort (declared in the Reasoning field of the "lab" endpoint), and this turn asked for max, so nothing was sent. ' +
            "Pick one of those with /effort, or clear this chat's effort with /effort default; a model pinned in a setup or a role card takes its effort from that pin, so correct it there.",
    );
    expect(decision.warnings).toEqual([
        {
            fields: { provider: "endpoint/lab", model: "gpt-oss 20B", effort: "max", allowed: "low,medium,high" },
            message: "effort: the model's endpoint does not list the turn's effort, refused before sending",
        },
    ]);
});

test("an automation's pinned effort is corrected on the automation", () => {
    const input = turn({ ...ON_ENDPOINT, origin: { automationId: "nightly-triage", provider: "webhook" } });
    const decision = decideTurn(profiled({ mode: "inherit", allowedEfforts: ["low"] }), input, withEffort("27b"));
    expect(decision.ok ? "" : decision.message).toContain(`The effort comes from automation "nightly-triage"`);
});

test("a declared tier this loop cannot send is refused with the loop named as the reason", () => {
    const decision = decideTurn(profiled({ mode: "inherit", allowedEfforts: ["minimal"] }), turn(ON_ENDPOINT), withEffort("minimal"));
    expect(decision.ok ? "" : decision.message).toContain("takes only minimal effort");
    expect(decision.ok ? "" : decision.message).toContain("none of which this loop can send; run it on OpenCode");
});

test("a listed effort goes out, and none named sends the profile's default", () => {
    const listed = profiled({ mode: "inherit", allowedEfforts: ["low", "high"], defaultEffort: "high" });
    expect(sentEffort(listed, "low")).toBe("low");
    expect(sentEffort(listed, undefined)).toBe("high");
});

test("omit clears the effort before the harness runs, and says so in the log", () => {
    const facts = profiled({ mode: "omit" });
    const decision = decided(facts, turn(ON_ENDPOINT), withEffort("high"));
    expect(decision.context.base.spec.effort).toBeUndefined();
    expect(decision.warnings).toContainEqual({
        fields: { provider: "endpoint/lab", runtime: "claude-code", effort: "high" },
        message: "effort: not one this route sends, dropped before the request",
    });
});

test("an unprofiled route keeps its loop's standard values and drops anything else", () => {
    expect(sentEffort(FACTS, "high")).toBe("high");
    expect(sentEffort(FACTS, "27b")).toBeUndefined();
    expect(sentEffort(FACTS, "27b", turn({ agent: "claude" }))).toBeUndefined();
    expect(sentEffort(FACTS, "max", turn({ agent: "claude" }))).toBe("max");
    // Inherit with no list is the route's own behaviour, whatever else the profile says.
    expect(sentEffort(profiled({ mode: "inherit", templateArgs: { a: 1 } }), "max")).toBe("max");
});

// The privacy shield's refusal is a fact gathered before the decision; deciding on it sends nothing and holds the words.
test("a turn the privacy shield cannot cover is turned away at the door, before any context is composed", () => {
    const decision = decideTurn(
        { ...FACTS, privacyRefusal: { sentence: "The privacy shield is on, and cursor runs on a loop the shield can't stand in front of.", route: "runtime" } },
        turn({ agent: "cursor" }),
        context,
    );

    // The route the shield refused rides the refusal, onto the frame the chat and the strip read it from.
    expect(decision).toMatchObject({ ok: false, code: "privacy-unshielded", message: expect.stringContaining("privacy shield"), privacyRoute: "runtime", spawn: false });
    expect(decision.warnings).toEqual([
        {
            fields: { provider: "cursor", harness: "native" },
            message: "privacy: the shield can't cover this runtime and the provider is untrusted, refused before sending",
        },
    ]);
});

// Decided before the window is measured, which is why the planner still arms the door on this refusal.
test("the spawn door is decided even for a turn the window then refuses", () => {
    expect(decideTurn({ ...FACTS, declared: SMALL_WINDOW }, turn({ agent: "endpoint/tiny", conversationId: "c-small" }), withChildren)).toMatchObject(
        {
            ok: false,
            code: "context-window-too-small",
            spawn: true,
        },
    );
});

test.each([
    ["a window that holds a full turn is left alone", { window: 131_072, onACard: true }, undefined],
    ["an unpublished window is never trimmed", undefined, undefined],
    [
        "a window under a full turn sheds this product's guidance instead of refusing",
        { window: 40_000, onACard: true },
        { guidance: true, base: false },
    ],
] as const)("the window: %s", (_case, declared, trim) => {
    const decision = decided({ ...FACTS, declared }, turn({ agent: "endpoint/tiny", model: "llama" }));

    expect(decision.context.base.spec.contextTrim).toEqual(trim);
    expect(decision.contextTrim?.trim).toEqual(trim === undefined ? undefined : { window: 40_000, notes: true, guidance: true, base: false });
});

// the experiments' arms: one per salt, the same on every turn of a conversation

const ALL_MEASURED = SandboxSettingsSchema.parse({
    workspaceMap: true,
    workspaceMapHoldout: 0.5,
    ...TOOLS_UNMEASURED,
});
const MEASURED_FACTS: AdmittedTurnFacts = { ...FACTS, settings: ALL_MEASURED, mapNote: MAP };

test.each(Array.from({ length: 8 }, (_, index) => `conversation-${index}`))("%s draws one arm per salt, the same on every turn", (conversationId) => {
    const map = experimentArm("workspace-map-or-none", conversationId, 0.5);

    const first = decided(MEASURED_FACTS, turn({ conversationId }));

    expect(first.experiments).toEqual({
        turnIndex: 0,
        mapArm: map,
        mapCohort: MAP_COMPARISON,
        // What the opening message paid, so only on a conversation that was sent the map.
        ...opt("mapChars", map ? MAP.length : undefined),
    });
    expect(decided(MEASURED_FACTS, turn({ conversationId })).experiments).toEqual(first.experiments);
});

test("a turn with no conversation is in no experiment, and still stamps what its prompt paid", () => {
    expect(decided(MEASURED_FACTS).experiments).toEqual({ mapChars: MAP.length });
});

// the spawn door: the delegate shelf and full agency, on a conversation with a supervisor handed down. A card's shelves
// come from the ceiling its access holds it to (an access profile listing it, resolved upstream into `ceiling`).

test.each([
    ["an open turn in a conversation with a supervisor", undefined, withChildren, "c-spawn", true],
    ["no supervisor handed down", undefined, context, "c-spawn", false],
    ["no conversation to arm", undefined, withChildren, undefined, false],
    ["a card held without the delegate shelf", { delegate: false }, withChildren, "c-spawn", false],
    ["a card held without a shell", { shell: false }, withChildren, "c-spawn", false],
    ["a card held to reading", { files: "read" }, withChildren, "c-spawn", false],
    ["a card held to nothing", {}, withChildren, "c-spawn", true],
] as const)("the spawn door for %s", (_case, held: ToolCeiling | undefined, turnContext, conversationId, spawn) => {
    const card: Role = { id: "card", capabilities: [] };

    const decision = decided(
        { ...FACTS, roles: [card], ceiling: held },
        turn({ actsAs: held === undefined ? undefined : "card", conversationId }),
        turnContext,
    );

    expect(decision.spawn).toBe(spawn);
});

test.each([
    ["native Grok, which reaches the daemon's subagents server over the door", "grok", undefined, false],
    ["the Claude Code loop, which carries the tools in-prompt", "claude", undefined, false],
    ["Cursor, which does too", "cursor", undefined, false],
    ["native Codex, which reaches the daemon's subagents server over the door", "codex", undefined, false],
    ["a follow-up, whose session already carries the teaching", "devin", conversationAfter(2), false],
] as const)("the spawn teaching for %s", (_case, agent, entry, taught) => {
    const decision = decided({ ...FACTS, entry }, turn({ agent, conversationId: "c-spawn" }), withChildren);

    expect(decision.spawn).toBe(true);
    expect(titles(decision).includes(SPAWN_NOTE_TITLE)).toBe(taught);
});

// No loop today lacks the door, so the teaching is pinned on its rule: a runtime whose MCP reach stops short of the
// daemon's own tools is taught the CLI once, on the opening turn; one the tools reach never is.
test("the spawn teaching goes only to a loop the daemon's tools cannot reach, and only on its first turn", () => {
    const withMcp = (mcp: AgentCapabilities["mcp"]) => ({ ...capabilitiesOf("claude", "native"), mcp });
    expect(spawnNoteFor(true, { capabilities: withMcp("http"), conversationTurns: 0 })).toContain(SPAWN_NOTE_HEADER);
    expect(spawnNoteFor(true, { capabilities: withMcp("none"), conversationTurns: 0 })).toContain(SPAWN_NOTE_HEADER);
    expect(spawnNoteFor(true, { capabilities: withMcp("http"), conversationTurns: 2 })).toBeUndefined();
    expect(spawnNoteFor(false, { capabilities: withMcp("http"), conversationTurns: 0 })).toBeUndefined();
    expect(spawnNoteFor(true, { capabilities: withMcp("tools"), conversationTurns: 0 })).toBeUndefined();
    expect(spawnNoteFor(true, { capabilities: withMcp("full"), conversationTurns: 0 })).toBeUndefined();
});

// 2026-10-25: a role's limits bind every runtime that checks each call; one that cannot is refused, as a tool list is.
test.each([
    ["Claude Code checks every call", "claude", "native", true],
    ["an ACP agent cannot", "devin", "native", false],
] as const)("a role with limits: %s", (_case, agent, harness, runs) => {
    const reader: Role = { id: "reader", capabilities: [] };
    const decision = decideTurn({ ...FACTS, roles: [reader], ceiling: { files: "read", shell: false } }, turn({ actsAs: "reader", agent, harness }), context);
    expect(decision.ok).toBe(runs);
    if (!decision.ok) {
        expect(decision.code).toBe("tools-unenforced");
        expect(decision.message).toContain("no Edit, Write, NotebookEdit, Bash");
    }
});

// 2026-12-04: how to keep a rule the owner states left the system block for the turn's own message (remember-note.ts),
// said only beside words that read like one, and never to a spawned child, whose message is its parent's brief.
test("a message stating a lasting rule carries the note to keep it on every runtime; any other, or a child's brief, does not", () => {
    const ruled: TurnContext = { ...context, base: { ...base, spec: { ...base.spec, prompt: "From now on, always use pnpm." } } };
    for (const agent of ["claude", "codex"] as const) {
        expect(titles(decided(FACTS, turn({ agent }), ruled))).toContain(REMEMBER_NOTE_TITLE);
    }
    expect(titles(decided(FACTS))).not.toContain(REMEMBER_NOTE_TITLE);
    const child: TurnContext = { ...ruled, base: { ...ruled.base, spec: { ...ruled.base.spec, spawnDepth: 1 } } };
    expect(titles(decided(FACTS, turn(), child))).not.toContain(REMEMBER_NOTE_TITLE);
});

// Who else is changing the files this conversation changed (conversations/files-in-flight.ts): told to every runtime
// alike whenever the facts carry the note, which they do only for the pairs not told yet.
test("the files-in-flight note reaches every runtime's turn whenever its facts carry one", () => {
    const note = { title: IN_FLIGHT_NOTE_TITLE, text: `${IN_FLIGHT_NOTE_HEADER}\n\n- \`jet-dewt\` ("Wasm loop"): \`client/src/loop.rs\`` };
    for (const agent of ["claude", "codex", "grok"] as const) {
        const decision = decided({ ...FACTS, inFlightNote: note }, turn({ agent, conversationId: "c-flight" }));
        expect(decision.context.base.spec.notes?.filter((each) => each.title === IN_FLIGHT_NOTE_TITLE)).toEqual([note]);
    }
    expect(titles(decided(FACTS))).not.toContain(IN_FLIGHT_NOTE_TITLE);
});
