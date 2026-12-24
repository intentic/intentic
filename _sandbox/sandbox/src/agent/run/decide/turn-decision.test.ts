import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { CredentialGate } from "@intentic/sandbox-contract/schemas/secrets";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import type { ToolCeiling } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { MemoryReading } from "@intentic/constants/memory-room";
import type { Admission } from "../../../workload/resource-budget.js";
import { createCredentialGrants } from "../../../secrets/credential-grants.js";
import { REACH_ALL } from "../../../secrets/credential-reach.js";
import { GATED_CREDENTIALS_TITLE } from "../../../secrets/credential-gating.js";
import { WORKSPACE_MAP_NOTE_TITLE } from "@intentic/agent-context/workspace-map";
import { GUIDANCE_ON_DEMAND_REVISION, MAP_COMPARISON } from "./experiments.js";
import { withHoldouts } from "./experiments.testing.js";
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
import { SPAWN_NOTE_HEADER, LANDING_CHECKS_NOTE_TITLE, IN_FLIGHT_NOTE_HEADER, IN_FLIGHT_NOTE_TITLE } from "../../../sessions/vocabulary/prompt-envelope.js";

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

// The experiments are the engine's (experiments.ts); a case names which it measures the way a developer does, by
// INTENTIC_EXPERIMENT_HOLDOUTS: the share of conversations held out, `*` for every experiment the list does not name.
const NONE_MEASURED = "*=0";
const decidedUnder = (holdouts: string, facts: TurnFacts, input = turn(), turnContext: TurnContext = context): TurnDecision =>
    withHoldouts(holdouts, () => decided(facts, input, turnContext));

const titles = (decision: TurnDecision): string[] => (decision.context.base.spec.notes ?? []).map((note) => note.title);

// The first of a run of ids whose arm under `salt` is `arm`, so a fixture names its arm rather than a lucky id.
const conversationIn = (salt: string, arm: boolean): string => {
    const id = Array.from({ length: 64 }, (_, index) => `conversation-${index}`).find((each) => experimentArm(salt, each, 0.5) === arm);
    if (id === undefined) {
        throw new Error(`no conversation draws ${String(arm)} under ${salt}`);
    }
    return id;
};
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

// who the turn acts as

const NPMJS: Capability = { id: "npmjs", kind: "browser", config: { platform: "npmjs" } };

test("a turn acting as a card this workspace lacks reaches no account and no tool, and the log names the card", () => {
    const decision = decided({ ...FACTS, installed: [NPMJS] }, turn({ actsAs: "ghost" }));

    expect(decision.warnings).toEqual([{ fields: { actsAs: "ghost" }, message: "role: no such card, this turn reaches no account and no tools" }]);
    expect(decision.granted).toEqual([]);
    expect(decision.context.base.policy.disallowedTools).toEqual(expect.arrayContaining(["Read", "Write", "Bash", "WebFetch", "Agent", "Skill(npmjs)"]));
    expect(decision.context.role?.reason).toBe("unknown-role");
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

// The engine measures tool search, the stable prompt and the others on every Claude Code conversation; the tables about one
// experiment hold the rest out of the comparison so each reads only its own stamps. Their own tables are further down.
const MAP = "## Map of this project\n\nbilling/ takes the payments; mailer/ sends the receipts.";
const MAP_TREATED = conversationIn("workspace-map-or-none", true);
const MAP_CONTROL = conversationIn("workspace-map-or-none", false);
// A conversation cut from another, on its first turn.
const FORK = { conversationId: "parent", keep: 2, files: "now" } as const;

test.each([
    [
        "the opening turn of a treated conversation",
        { conversationId: MAP_TREATED },
        undefined,
        true,
        { turnIndex: 0, mapArm: true, mapCohort: MAP_COMPARISON, mapChars: MAP.length },
    ],
    [
        "the opening turn of a control conversation",
        { conversationId: MAP_CONTROL },
        undefined,
        false,
        { turnIndex: 0, mapArm: false, mapCohort: MAP_COMPARISON },
    ],
    [
        "a fork's opening turn",
        { conversationId: MAP_TREATED, forkOf: FORK },
        undefined,
        false,
        { turnIndex: 0, mapArm: true, mapCohort: MAP_COMPARISON },
    ],
    [
        "a follow-up, whose transcript already holds the map",
        { conversationId: MAP_TREATED },
        3,
        false,
        { turnIndex: 3, mapArm: true, mapCohort: MAP_COMPARISON },
    ],
    [
        "a child another conversation spawned, taken out of the experiment",
        { conversationId: MAP_TREATED },
        "spawned",
        false,
        { turnIndex: 0 },
    ],
] as const)("the map on %s", (_case, input, turns, sent, experiments) => {
    // A spawned child's starter is latched as its parent before its opening turn is planned.
    const entry =
        turns === undefined
            ? undefined
            : turns === "spawned"
              ? conversationAfter(0, { identity: { startedBy: "agent:parent" } })
              : conversationAfter(turns);

    const decision = decidedUnder(`${NONE_MEASURED},workspaceMap=0.5`, { ...FACTS, settings: SandboxSettingsSchema.parse({ workspaceMap: true }), entry, mapNote: MAP }, turn(input));

    expect(titles(decision).includes(WORKSPACE_MAP_NOTE_TITLE)).toBe(sent);
    expect(decision.experiments).toEqual(experiments);
});

// What only some turns owe (when is turn-facts.integration.test.ts's) is told to every runtime alike, isolated or not,
// whenever the facts carry it.
const IN_WORKTREE: TurnContext = { ...context, localCwd: `${ROOT}-worktree`, effectiveCwd: `${ROOT}-worktree` };

test.each([
    ["claude", context],
    ["codex", IN_WORKTREE],
    ["grok", context],
] as const)("the notes the facts carry reach a %s turn, once each", (agent, turnContext) => {
    const inFlight = { title: IN_FLIGHT_NOTE_TITLE, text: `${IN_FLIGHT_NOTE_HEADER}\n\n- \`jet-dewt\` ("Wasm loop"): \`client/src/loop.rs\`` };
    const decision = decided({ ...FACTS, landingChecksNote: LANDING_CHECKS_NOTE, inFlightNote: inFlight }, turn({ agent, conversationId: "c-notes" }), turnContext);

    const told = decision.context.base.spec.notes ?? [];
    expect(told.filter((note) => [LANDING_CHECKS_NOTE_TITLE, IN_FLIGHT_NOTE_TITLE].includes(note.title)).toSorted((a, b) => a.title.localeCompare(b.title))).toEqual(
        [LANDING_CHECKS_NOTE, inFlight].toSorted((a, b) => a.title.localeCompare(b.title)),
    );
});

// The shared paragraphs say a clean turn's work goes in by itself, which is not true of a chat kept separate; said of each
// turn while the hold stands, whichever runtime reads it, and never of work that has no copy of its own to stay in.
test("a chat kept separate is told its work stays on its branch, on every turn the hold stands", () => {
    const KEPT = "This conversation is kept separate";
    const toldOf = (entry: AdmittedTurnFacts["entry"], turnContext: TurnContext = IN_WORKTREE, agent: "claude" | "codex" = "claude"): number =>
        (decided({ ...FACTS, entry }, turn({ agent, conversationId: "c-kept" }), turnContext).context.base.spec.notes ?? []).filter((note) => note.text.includes(KEPT)).length;
    const held = { postures: { autoLand: false } };
    expect([toldOf(conversationAfter(0, held)), toldOf(conversationAfter(3, held)), toldOf(conversationAfter(3, held), IN_WORKTREE, "codex")]).toEqual([1, 1, 1]);
    expect([toldOf(conversationAfter(3)), toldOf(conversationAfter(3, { postures: { autoLand: true } })), toldOf(conversationAfter(3, held), context)]).toEqual([0, 0, 0]);
    expect(toldOf(conversationAfter(3, { ...held, identity: { home: true } }))).toBe(0);
});

// The owner's standing go-ahead (decide/proceed.ts) and the sandbox's mode reach the turn's policy, which both prompt
// composers and every runtime's command gate read; without them the policy carries neither key.
test("a turn's policy carries the owner's go-ahead and a hands-off mode, and nothing where neither stands", () => {
    const policyOf = (facts: AdmittedTurnFacts) => decided(facts).context.base.policy;
    expect(policyOf({ ...FACTS, proceed: true, settings: SandboxSettingsSchema.parse({ mode: "hands-off" }) })).toMatchObject({ proceed: true, handsOff: true });
    const plain = policyOf({ ...FACTS, proceed: false, settings: SandboxSettingsSchema.parse({ mode: "hands-on" }) });
    expect(Object.keys(plain).filter((key) => ["proceed", "handsOff"].includes(key))).toEqual([]);
});

// The experiments the Claude Code loop draws an arm of: the arm is the switch the turn is handed, stamped so the figures can
// be compared, and a runtime the switch does not reach is in neither group.
test.each<[string, string, (decision: TurnDecision) => boolean | undefined, Record<string, unknown>]>([
    ["toolSearch", "tool-search", ({ context: { toolSearch } }) => toolSearch, {}],
    ["stablePrompt", "stable-system-prompt", ({ context: { base: { spec } } }) => spec.stablePrompt, {}],
    ["toolHotSet", "tool-hot-set", ({ context: { toolHotSet } }) => toolHotSet, {}],
    ["guidanceOnDemand", "guidance-on-demand", ({ context: { base: { spec } } }) => spec.guidanceOnDemand, { guidanceOnDemandCohort: GUIDANCE_ON_DEMAND_REVISION }],
    ["contextPrune", "context-prune", ({ context: { contextPrune } }) => contextPrune, {}],
    ["meterLine", "meter-line", ({ context: { base: { spec } } }) => spec.meterLine, {}],
])("%s follows the arm a Claude conversation draws", (experiment, salt, switched, cohort) => {
    const measured = `${NONE_MEASURED},${experiment}=0.5`;
    for (const arm of [true, false]) {
        const decision = decidedUnder(measured, FACTS, turn({ agent: "claude", conversationId: conversationIn(salt, arm) }));
        expect(switched(decision)).toBe(arm);
        expect(decision.experiments).toEqual({ turnIndex: 0, [`${experiment}Arm`]: arm, ...cohort });
    }
    const unmeasured = decidedUnder(NONE_MEASURED, FACTS, turn({ agent: "claude", conversationId: "c-any" }));
    expect([switched(unmeasured), unmeasured.experiments]).toEqual([true, { turnIndex: 0 }]);
    const codex = decidedUnder(measured, FACTS, turn({ agent: "codex", conversationId: conversationIn(salt, true) }));
    expect([switched(codex), codex.experiments]).toEqual([undefined, { turnIndex: 0 }]);
});

// Every tool loads anyway where tool search is held out: out of the hot set's experiment, not in its control group.
test("a conversation held out of tool search is in neither group of the hot set", () => {
    const decision = decidedUnder(`${NONE_MEASURED},toolHotSet=0.5,toolSearch=1`, FACTS, turn({ agent: "claude", conversationId: "c-any" }));
    expect(decision.context.toolHotSet).toBeUndefined();
    expect(decision.experiments).toEqual({ turnIndex: 0, toolSearchArm: false });
});

// the window: the last gate, measured on the prompt as it will be sent

const SMALL_WINDOW = { window: 8_192, onACard: true };
const withChildren: TurnContext = { ...context, children: unstubbed<ChildSupervisor>("children", {}) };

test("a window that cannot hold the loop refuses, and the log says how short it fell", () => {
    const decision = decideTurn({ ...FACTS, declared: SMALL_WINDOW }, turn({ agent: "endpoint/tiny", model: "llama" }), context);

    expect(decision).toMatchObject({ ok: false, code: "context-window-too-small", message: expect.stringContaining("8,192 tokens") });
});

// A tool list is kept only by a runtime that checks every call against it; any other would run the turn with its whole
// toolbox, so the turn is turned away before anything spawns.
test("a turn held to a tool list is turned away on a runtime that cannot keep one, and runs on one that can", () => {
    const refused = decideTurn(FACTS, turn({ agent: "devin", allowedTools: ["Read", "Grep"] }), context);
    expect(refused).toMatchObject({ ok: false, code: "tools-unenforced", message: expect.stringContaining("Read, Grep"), spawn: false });
    expect(decideTurn(FACTS, turn({ agent: "devin" }), context)).not.toMatchObject({ code: "tools-unenforced" });
    // OpenCode keeps one too: the turn's session rules deny every action off the list (runtimes/opencode/allowlist).
    expect(decideTurn(FACTS, turn({ agent: "grok", allowedTools: ["Read"] }), context)).not.toMatchObject({ code: "tools-unenforced" });
    expect(decideTurn(FACTS, turn({ agent: "grok", harness: "claude-code", allowedTools: ["Read"] }), context)).not.toMatchObject({
        code: "tools-unenforced",
    });
    // Codex's own loop keeps a list: its PreToolUse hook puts every call to the door's gate (codex-hooks.ts).
    expect(decideTurn(FACTS, turn({ agent: "codex", allowedTools: ["Read"] }), context)).not.toMatchObject({ code: "tools-unenforced" });
});

// An endpoint's Reasoning field, as the served row carries it for the model the turn resolved to: the effort a turn
// names is judged on that model's profile and on what the runtime that sends it can say.
const withEffort = (effort: string | undefined): TurnContext => ({ ...context, base: { ...base, spec: { ...base.spec, ...opt("effort", effort) } } });
const profiled = (profile: NonNullable<AdmittedTurnFacts["reasoning"]>["profile"]): AdmittedTurnFacts => ({
    ...FACTS,
    reasoning: { model: "gpt-oss 20B", profile },
});
const ON_ENDPOINT = { agent: "endpoint/lab", model: "gpt-oss:20b" } as const;
const sentEffort = (facts: TurnFacts, effort: string | undefined, input = turn(ON_ENDPOINT)): string | undefined =>
    decided(facts, input, withEffort(effort)).context.base.spec.effort;

test("an effort off the model's declared list is refused before sending, naming the choices and where to correct it", () => {
    const decision = decideTurn(profiled({ mode: "inherit", allowedEfforts: ["low", "medium", "high"] }), turn(ON_ENDPOINT), withEffort("max"));
    expect(decision).toMatchObject({ ok: false, code: "effort-invalid", spawn: false });
    expect(decision.ok ? "" : decision.message).toContain('gpt-oss 20B takes only low, medium, high effort (declared in the Reasoning field of the "lab" endpoint)');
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

test("an unprofiled route keeps its loop's standard values and drops anything else", () => {
    expect(sentEffort(FACTS, "high")).toBe("high");
    expect(sentEffort(FACTS, "27b")).toBeUndefined();
    expect(sentEffort(FACTS, "27b", turn({ agent: "claude" }))).toBeUndefined();
    expect(sentEffort(FACTS, "max", turn({ agent: "claude" }))).toBe("max");
    expect(sentEffort(profiled({ mode: "omit" }), "high")).toBeUndefined();
    // Inherit with no list is the route's own behaviour, whatever else the profile says.
    expect(sentEffort(profiled({ mode: "inherit", templateArgs: { a: 1 } }), "max")).toBe("max");
});

// The privacy shield's refusal is a fact gathered before the decision; deciding on it sends nothing and holds the words.
test("a turn the privacy shield cannot cover is turned away at the door, before any context is composed", () => {
    const decision = decideTurn(
        {
            ...FACTS,
            privacyRefusal: { sentence: "The privacy shield is on, and cursor runs on a loop the shield can't stand in front of.", route: "runtime" },
        },
        turn({ agent: "cursor" }),
        context,
    );

    // The route the shield refused rides the refusal, onto the frame the chat and the strip read it from.
    expect(decision).toMatchObject({
        ok: false,
        code: "privacy-unshielded",
        message: expect.stringContaining("privacy shield"),
        privacyRoute: "runtime",
        spawn: false,
    });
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

// the spawn door: the delegate shelf and full agency, on a conversation with a supervisor handed down. A card's shelves
// come from the ceiling its access holds it to (an access profile listing it, resolved upstream into `ceiling`).

test.each([
    ["an open turn in a conversation with a supervisor", undefined, withChildren, "c-spawn", true],
    ["no supervisor handed down", undefined, context, "c-spawn", false],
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
    const decision = decideTurn(
        { ...FACTS, roles: [reader], ceiling: { files: "read", shell: false } },
        turn({ actsAs: "reader", agent, harness }),
        context,
    );
    expect(decision.ok).toBe(runs);
    if (!decision.ok) {
        expect(decision.code).toBe("tools-unenforced");
        expect(decision.message).toContain("no Edit, Write, NotebookEdit, Bash");
    }
});
