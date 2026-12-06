import { estimateTokens } from "@intentic/base/format";
import { WORKSPACE_MAP_NOTE_TITLE } from "@intentic/agent-context/workspace-map";
import { HARNESS_PROFILE_SETTINGS, type HarnessProfileFacts } from "@intentic/sandbox-contract/models/harness/harness-profile";
import { type Capability, CapabilitySchema } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { ROLE_NOTE_HEADER, turnRole } from "../../../roles/roles.js";
import { createCredentialGrants } from "../../../secrets/credential-grants.js";
import { REACH_ALL } from "../../../secrets/credential-reach.js";
import { CONTEXT_NOTE_TITLE, LANDING_CHECKS_NOTE_TITLE } from "../../../sessions/vocabulary/prompt-envelope.js";
import { type CatalogSkill, SKILL_CATALOG_NOTE_TITLE, skillCatalogNoteOf } from "../../../store/loaded-skills.js";
import { LANDING_CHECKS_NOTE } from "../../prompt/checks-note.js";
import { LEAN_PROMPT } from "../../prompt/system-prompt.js";
import { composeWirePrompt, WORKTREE_NOTE_TITLE } from "../../prompt/turn-preamble.js";
import type { ChildSupervisor } from "../../subagents/children.js";
import type { TurnContext } from "../../providers/adapter.js";
import { unstubbed } from "@intentic/testing";
import { context, ROOT, turn } from "../turn/turn-plan.testing.js";
import { harnessFactsOf, profileRole, skillIndexCut } from "./harness-profile.js";
import { decideTurn, type TurnDecision } from "./turn-decision.js";
import type { AdmittedTurnFacts } from "./turn-facts.js";

// What each harness profile composes for a turn (contract models/harness/harness-profile.ts holds the table and the rule that
// picks one): decideTurn over facts stated as values, so no services, no disk, no clock. That planning hands the facts
// over and each loop mounts by them is harness-profile-plan.test.ts's.

// the facts a profile is resolved from

const OLLAMA: Capability = { id: "ollama", kind: "endpoint", config: { baseUrl: "http://host.docker.internal:11434/v1", protocol: "openai" } };
const TOGETHER: Capability = { id: "together", kind: "endpoint", config: { baseUrl: "https://api.together.xyz/v1", protocol: "openai" } };
const LOCAL_CARD: Capability = { id: "tiny", kind: "localmodel", config: { model: "x/y/z.gguf", context: "65536", profile: "standard" } };

test("an endpoint turn is resolved from its card's address and the served model's row", () => {
    const row = { id: "qwen3:30b", contextWindow: 40_000, toolCalls: "failed" as const };

    expect(harnessFactsOf("endpoint/ollama", "qwen3:30b", [OLLAMA], row)).toEqual({
        endpoint: { baseUrl: "http://host.docker.internal:11434/v1", managed: false },
        window: 40_000,
        toolCalls: "failed",
        overrides: { model: undefined, endpoint: undefined },
    });
    // A model the catalog does not list still has an address to be judged by.
    expect(harnessFactsOf("endpoint/together", "glm-4.6", [TOGETHER], undefined)).toMatchObject({ endpoint: { baseUrl: "https://api.together.xyz/v1", managed: false } });
});

test("the card's overrides ride with the facts: the endpoint's, one model's, and the local model card's", () => {
    const pinned: Capability = { ...TOGETHER, config: { ...TOGETHER.config, harness: `{"profile": "lean", "models": {"glm-4.6": "strong"}}` } };

    expect(harnessFactsOf("endpoint/together", "glm-4.6", [pinned], { id: "glm-4.6" }).overrides).toEqual({ model: "strong", endpoint: "lean" });
    expect(harnessFactsOf("endpoint/together", "other", [pinned], { id: "other" }).overrides).toEqual({ model: undefined, endpoint: "lean" });
    expect(harnessFactsOf("endpoint/tiny", "llama", [LOCAL_CARD], { id: "llama" })).toMatchObject({ endpoint: { managed: true }, overrides: { endpoint: "standard" } });
    // Text nothing here can read overrides nothing, and never refuses the turn.
    const unread: Capability = { ...TOGETHER, config: { ...TOGETHER.config, harness: `{"profile": "from-a-newer-daemon"}` } };
    expect(harnessFactsOf("endpoint/together", "glm-4.6", [unread], undefined).overrides).toEqual({ model: undefined, endpoint: undefined });
});

test("a first-party turn, the free trial and an endpoint nothing holds say nothing that would thin a turn", () => {
    expect(harnessFactsOf("claude", "claude-opus-5-5", [OLLAMA], undefined)).toEqual({ openWeight: false });
    expect(harnessFactsOf("codex", undefined, [], undefined)).toEqual({ openWeight: false });
    expect(harnessFactsOf("zai", undefined, [], undefined)).toEqual({ openWeight: true });
    expect(harnessFactsOf("kimi", undefined, [], undefined)).toEqual({ openWeight: true });
    expect(harnessFactsOf("endpoint/free-trial", "auto", [OLLAMA], undefined)).toEqual({});
    expect(harnessFactsOf("endpoint/gone", "m", [OLLAMA], undefined)).toEqual({});
});

// the role a profile leaves a turn

const X: Capability = { id: "x-main", kind: "browser", config: { platform: "x" } };
const LINEAR: Capability = { id: "linear", kind: "mcp", config: { url: "https://mcp.linear.app/mcp" } };
const GITHUB: Capability = { id: "github", kind: "cli", config: { provider: "github" } };
const LAPTOP: Capability = CapabilitySchema.parse({ id: "laptop", kind: "device", config: { platform: "linux" } });
const INSTALLED = [X, LINEAR, GITHUB, LAPTOP, OLLAMA];

const FULL_ACCESS = turnRole({ roles: [], actsAs: undefined, unattended: false });
const poster: Role = { id: "poster", capabilities: ["x-main"] };
const POSTER = turnRole({ roles: [poster], actsAs: "poster", unattended: false });

test("the full and the standard profile leave the role as worn", () => {
    expect(profileRole(FULL_ACCESS, "strong")).toBe(FULL_ACCESS);
    expect(profileRole(FULL_ACCESS, "standard")).toBe(FULL_ACCESS);
});

test("a lean turn keeps the shell, the files and its CLI credentials, and shuts every shelf that brings tools", () => {
    const lean = profileRole(FULL_ACCESS, "lean");

    expect(lean.powers).toMatchObject({ files: "write", shell: true, delegate: false, web: false, browser: false, code: false, extensions: [] });
    // What mounts into the turn is off; what is reached from the shell, and the model's own endpoint, stay.
    expect(INSTALLED.filter((capability) => lean.allows(capability)).map((capability) => capability.id)).toEqual(["github", "ollama"]);
});

// "Unless the role explicitly grants": the worn card names it. A built-in names nothing.
test("a lean turn reaches an account its role card names, and nothing the card does not", () => {
    const lean = profileRole(POSTER, "lean");

    expect(INSTALLED.filter((capability) => lean.allows(capability)).map((capability) => capability.id)).toEqual(["x-main", "github", "ollama"]);
});

// the skill index, for a loop with no skill loader

test("the skill index is whole on the full profile, capped on standard, names within a share of the window on lean", () => {
    expect(skillIndexCut("strong", 200_000)).toEqual({ descriptions: "full" });
    expect(skillIndexCut(undefined, undefined)).toEqual({ descriptions: "full" });
    // 5% of a 64k window, at four characters a token.
    expect(skillIndexCut("standard", 64_000)).toEqual({ descriptions: "capped", descriptionChars: 200, budgetChars: 12_800 });
    expect(skillIndexCut("lean", 32_000)).toEqual({ descriptions: "names", budgetChars: 2_560 });
    // An undeclared window budgets nothing; the cut of the descriptions still holds.
    expect(skillIndexCut("lean", undefined)).toEqual({ descriptions: "names" });
});

test("an index over its budget lists what fits and counts the rest, and always lists one", () => {
    const skills: CatalogSkill[] = ["alpha", "beta", "gamma"].map((name) => ({ name, description: "What it is for.", path: `/w/.agents/skills/${name}/SKILL.md` }));
    const entry = "- **alpha** → `/w/.agents/skills/alpha/SKILL.md`";

    const two = skillCatalogNoteOf(skills, new Set(), { descriptions: "names", budgetChars: entry.length * 2 + 2 }) ?? "";
    expect(two).toContain(entry);
    expect(two).toContain("- **beta** →");
    expect(two).not.toContain("gamma");
    expect(two).toEndWith("- and 1 more, not listed for space: each is a folder beside the ones above.");
    const one = skillCatalogNoteOf(skills, new Set(), { descriptions: "names", budgetChars: 1 }) ?? "";
    expect(one).toContain(entry);
    expect(one).toContain("- and 2 more");
    // Capped descriptions are cut inside their limit; the default is every description, whole.
    expect(skillCatalogNoteOf(skills, new Set(), { descriptions: "capped", descriptionChars: 8 })).toContain("- **alpha**, What it… →");
    expect(skillCatalogNoteOf(skills)).toContain("- **alpha**, What it is for. →");
});

// what a turn composes, profile by profile

const MAP = "## Map of this project\n\nbilling/ takes the payments; mailer/ sends the receipts.";
const CONTEXT_NOTE = { title: CONTEXT_NOTE_TITLE, text: `## ${CONTEXT_NOTE_TITLE}\n\nRepos in play: billing.` };
const RULES = "## Workspace rules\n\nNever push to main.";
const SKILLS: readonly CatalogSkill[] = Array.from({ length: 40 }, (_, index) => ({
    name: `skill-${index}`,
    description: `What skill ${index} is for, said at the length a real one is: ${"when a task needs it, and how to tell. ".repeat(8)}`,
    path: `${ROOT}/.agents/skills/skill-${index}/SKILL.md`,
}));

// A workspace with everything a full opening turn is told: a map, a context note, landing checks, rules, forty skills.
const FACTS: AdmittedTurnFacts = {
    root: ROOT,
    entry: undefined,
    settings: SandboxSettingsSchema.parse({ workspaceMap: true, workspaceMapHoldout: 0 }),
    repoChecks: [],
    declared: undefined,
    installed: INSTALLED,
    setup: [],
    roles: [poster],
    areas: [],
    profiles: [],
    harness: {},
    skillCatalog: { workspace: SKILLS, builtIn: [], kits: {} },
    contextNote: CONTEXT_NOTE,
    gates: [],
    releases: createCredentialGrants(),
    reach: REACH_ALL,
    accessReach: REACH_ALL,
    ceiling: undefined,
    accessCeiling: undefined,
    rolePrompt: undefined,
    memoryNote: RULES,
    mapNote: MAP,
    landingChecksNote: LANDING_CHECKS_NOTE,
    sessionStore: `${ROOT}/sessions`,
};

const LOCAL: HarnessProfileFacts = { endpoint: { baseUrl: "http://host.docker.internal:11434/v1" }, window: 65_536 };
const HOSTED: HarnessProfileFacts = { endpoint: { baseUrl: "https://api.together.xyz/v1" } };
// A turn that could delegate, were its role and its profile to let it.
const SUPERVISED: TurnContext = { ...context, children: unstubbed<ChildSupervisor>("children", {}) };

const decided = (harness: HarnessProfileFacts, input = turn({ agent: "endpoint/ollama", model: "qwen3:30b", conversationId: "c-profile" }), facts = FACTS): TurnDecision => {
    const decision = decideTurn({ ...facts, harness }, input, SUPERVISED);
    if (!decision.ok) {
        throw new Error(`refused: ${decision.message}`);
    }
    return decision;
};

const titles = (decision: TurnDecision): string[] => (decision.context.base.spec.notes ?? []).map((note) => note.title);
const specOf = (decision: TurnDecision) => decision.context.base.spec;

test("a first-party turn composes what it always did: the full profile changes nothing", () => {
    const first = decided({ openWeight: false }, turn({ conversationId: "c-profile" }));
    const { spec } = first.context.base;

    expect(spec.harnessProfile).toBe("strong");
    expect(spec.contextTrim).toBeUndefined();
    expect(first.contextTrim).toBeUndefined();
    // The owner's setting picks the base; nothing replaces it, and the role and rules ride the append.
    expect(spec.systemPrompt).toBeUndefined();
    expect(spec.systemAppend).toBe(RULES);
    expect(titles(first)).toEqual(expect.arrayContaining([WORKSPACE_MAP_NOTE_TITLE, CONTEXT_NOTE_TITLE, LANDING_CHECKS_NOTE_TITLE, SKILL_CATALOG_NOTE_TITLE]));
    // Everything installed, and the spawn door open.
    expect(first.granted.map((capability) => capability.id)).toEqual(["x-main", "linear", "github", "laptop", "ollama"]);
    expect(first.spawn).toBe(true);
    expect(first.context.role?.powers).toMatchObject({ delegate: true, web: true, browser: true, code: true });
    expect(first.context.base.policy.disallowedTools).toBeUndefined();
});

test("a hosted endpoint nothing is known about composes standard: the Intentic base, essential notes, no tool search", () => {
    const standard = decided(HOSTED, undefined, { ...FACTS, settings: { ...FACTS.settings, systemPromptMode: "claude" } });
    const spec = specOf(standard);

    expect(spec.harnessProfile).toBe("standard");
    // Never Claude Code's whole preset, whatever the setting names; nothing is swapped for the short prompt either.
    expect(spec.systemPromptMode).toBe("intentic");
    expect(spec.systemPrompt).toBeUndefined();
    expect(spec.contextTrim).toBeUndefined();
    // The switches are the row's, not an experiment's arm: guidance on demand, a stable system block, no tool search.
    expect(spec.guidanceOnDemand).toBe(true);
    expect(spec.stablePrompt).toBe(true);
    expect(standard.context.toolSearch).toBe(false);
    expect(standard.context.toolHotSet).toBeUndefined();
    expect(standard.experiments).toEqual({ turnIndex: 0 });
    // Essential notes: where its files are, the checks, the skill index; no map, no context note.
    expect(titles(standard)).toEqual([WORKTREE_NOTE_TITLE, SKILL_CATALOG_NOTE_TITLE, LANDING_CHECKS_NOTE_TITLE]);
    // Orchestration and reach are as on the full profile.
    expect(standard.granted.map((capability) => capability.id)).toEqual(["x-main", "linear", "github", "laptop", "ollama"]);
    expect(standard.spawn).toBe(true);
    // The transcript is told which profile ran.
    expect(standard.contextTrim?.trim).toEqual({ profile: "standard", notes: false, guidance: false, base: false });
});

test("a standard turn's skill index is capped: descriptions cut to 200 characters", () => {
    const index = specOf(decided(HOSTED)).notes?.find((note) => note.title === SKILL_CATALOG_NOTE_TITLE)?.text ?? "";
    const entries = index.split("\n").filter((line) => line.startsWith("- **"));

    expect(entries).toHaveLength(40);
    // A name, a description of at most 200 characters, and where its file is.
    expect(entries[0]).toMatch(/^- \*\*skill-0\*\*, .{1,200} → `/u);
    expect(entries[0]).toContain("…");
});

test("a local server's endpoint composes lean: the short prompt, minimal notes, no orchestration, nothing mounted", () => {
    const lean = decided(LOCAL, undefined, { ...FACTS, declared: { window: 65_536, onACard: false } });
    const spec = specOf(lean);

    expect(spec.harnessProfile).toBe("lean");
    expect(spec.declaredWindow).toBe(65_536);
    // The lean prompt is the whole base, with the owner's rules after it; this product's guidance is not sent.
    expect(spec.contextTrim).toEqual({ guidance: true, base: true });
    expect(spec.systemPrompt).toBe(`${LEAN_PROMPT}\n\n${RULES}`);
    expect(spec.systemAppend).toBeUndefined();
    expect(spec.guidanceOnDemand).toBe(false);
    expect(spec.stablePrompt).toBe(true);
    expect(lean.context.toolSearch).toBe(false);
    // Minimal notes: where its files are and the skill index, by name. No map, no context note, no landing checks.
    expect(titles(lean)).toEqual([WORKTREE_NOTE_TITLE, SKILL_CATALOG_NOTE_TITLE]);
    // No orchestration: the spawn door stays shut and the delegating built-ins are denied; so are the web tools.
    expect(lean.spawn).toBe(false);
    expect(lean.context.base.policy.disallowedTools).toEqual(expect.arrayContaining(["Agent", "Task", "Workflow", "WebFetch", "WebSearch"]));
    // Nothing that mounts into the turn: no account's browser, no MCP server, no computer. The CLI credential stays.
    expect(lean.granted.map((capability) => capability.id)).toEqual(["github", "ollama"]);
    expect(lean.contextTrim?.trim).toEqual({ window: 65_536, profile: "lean", notes: false, guidance: true, base: true });
});

test("a lean turn's skill index is names alone, within two percent of its window", () => {
    const lean = decided(LOCAL, undefined, { ...FACTS, declared: { window: 65_536, onACard: false } });
    const index = specOf(lean).notes?.find((note) => note.title === SKILL_CATALOG_NOTE_TITLE)?.text ?? "";
    const entries = index.split("\n").filter((line) => line.startsWith("- **"));

    expect(entries).toHaveLength(40);
    expect(entries[0]).toBe(`- **skill-0** → \`${ROOT}/.agents/skills/skill-0/SKILL.md\``);
    // 2% of 65,536 tokens, at four characters a token.
    expect(entries.join("\n").length).toBeLessThanOrEqual(Math.floor(65_536 * 0.02) * 4);
});

// Under a full turn's window the optional notes are shed as they are on any profile (context-trim.ts), the index among them.
test("a small window still sheds the optional notes of a lean turn", () => {
    const lean = decided(LOCAL, undefined, { ...FACTS, declared: { window: 32_768, onACard: false } });

    expect(titles(lean)).toEqual([WORKTREE_NOTE_TITLE]);
    expect(lean.contextTrim?.trim).toEqual({ window: 32_768, profile: "lean", notes: true, guidance: true, base: true });
});

test("a lean turn wearing a card reaches the account the card names, and is told who it acts as", () => {
    const lean = decided(LOCAL, turn({ agent: "endpoint/ollama", model: "qwen3:30b", actsAs: "poster", conversationId: "c-profile" }));

    expect(lean.granted.map((capability) => capability.id)).toEqual(["x-main", "github", "ollama"]);
    // The role note is a fixture: no profile drops it.
    expect(specOf(lean).systemPrompt).toContain(ROLE_NOTE_HEADER);
});

// THE BUDGET. Everything a lean turn is told before its first tool call, on a workspace with a full turn's worth to say
// (a map, a context note, landing checks, forty described skills), beside the same turn on the full profile. The
// table's promptBudgetTokens (8k) also has to hold the loop's tool schemas, which this cannot measure; this holds the
// text the sandbox itself composes to a quarter of it.
const LEAN_TEXT_TOKENS = 2_000;

const composedTokens = (decision: TurnDecision): number => {
    const spec = specOf(decision);
    return estimateTokens([spec.systemPrompt ?? "", spec.systemAppend ?? "", composeWirePrompt(spec.notes ?? [], "")].join("\n\n"));
};

test("a lean turn's composed prompt and notes stay small, whatever the workspace has to say", () => {
    // A window that sheds nothing by its size, so the profile alone is what keeps the turn small.
    const lean = decided(LOCAL, undefined, { ...FACTS, declared: { window: 65_536, onACard: false } });
    const full = decided({ openWeight: false }, turn({ conversationId: "c-profile" }));

    expect(composedTokens(lean)).toBeLessThan(LEAN_TEXT_TOKENS);
    expect(LEAN_TEXT_TOKENS).toBeLessThanOrEqual((HARNESS_PROFILE_SETTINGS.lean.promptBudgetTokens ?? 0) / 4);
    // And the same workspace on the full profile says several times as much in notes alone.
    expect(composedTokens(full)).toBeGreaterThan(composedTokens(lean) * 2);
});

// the overrides, end to end through the decision

test("a role card's override wins over what the endpoint resolves to, in both directions", () => {
    const strongOnLocal: Role = { id: "trusted", capabilities: [], harnessProfile: "strong" };
    const leanOnClaude: Role = { id: "thrifty", capabilities: [], harnessProfile: "lean" };
    const facts = { ...FACTS, roles: [strongOnLocal, leanOnClaude] };

    const trusted = decided(LOCAL, turn({ agent: "endpoint/ollama", model: "qwen3:30b", actsAs: "trusted" }), facts);
    expect(specOf(trusted).harnessProfile).toBe("strong");
    expect(specOf(trusted).contextTrim).toBeUndefined();
    expect(trusted.contextTrim).toBeUndefined();

    const thrifty = decided({ openWeight: false }, turn({ actsAs: "thrifty" }), facts);
    expect(specOf(thrifty).harnessProfile).toBe("lean");
    expect(specOf(thrifty).systemPrompt).toStartWith(LEAN_PROMPT);
});

test("the endpoint card's override for one model wins over the endpoint's own", () => {
    const overrides = { model: "standard", endpoint: "lean" } as const;

    expect(specOf(decided({ ...HOSTED, overrides })).harnessProfile).toBe("standard");
    expect(specOf(decided({ ...HOSTED, overrides: { endpoint: "lean" } })).harnessProfile).toBe("lean");
});

// the window floor: a lean turn is not sent to a window nothing composed for it could work in

test.each([
    ["a card in this app", true, `Raise "Conversation window" on this model's card in Connections to 32,000 or more`],
    ["the owner's own server", false, "Raise the context size the server was started with to 32,000 or more (OLLAMA_CONTEXT_LENGTH for Ollama"],
] as const)("a lean turn under 32k is refused with the fix for %s", (_case, onACard, fix) => {
    const refused = decideTurn({ ...FACTS, harness: LOCAL, declared: { window: 16_384, onACard } }, turn({ agent: "endpoint/ollama", model: "qwen3:30b" }), SUPERVISED);

    if (refused.ok) {
        throw new Error("a 16k window was let through on the lean profile");
    }
    expect(refused).toMatchObject({ code: "context-window-too-small", spawn: false });
    expect(refused.message).toContain("This model accepts 16,384 tokens in one request, and an agent turn needs at least 32,000");
    expect(refused.message).toContain(fix);
});

test("a window at the floor, an undeclared one, and any window on another profile are not held to it", () => {
    const input = turn({ agent: "endpoint/ollama", model: "qwen3:30b" });

    expect(decideTurn({ ...FACTS, harness: LOCAL, declared: { window: 32_768, onACard: false } }, input, SUPERVISED).ok).toBe(true);
    expect(decideTurn({ ...FACTS, harness: LOCAL, declared: undefined }, input, SUPERVISED).ok).toBe(true);
    // Under the full profile a small window is the loop's measured floor's to judge, as before (context-budget.ts).
    expect(decideTurn({ ...FACTS, harness: { ...LOCAL, overrides: { endpoint: "strong" } }, declared: { window: 30_000, onACard: false } }, input, SUPERVISED).ok).toBe(true);
});
