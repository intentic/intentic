import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { ROLE_NOTE_TITLE } from "../../roles/roles.js";
import { GUIDANCE_HEADER, GUIDANCE_TITLE, guidanceBlock, otherRuntime } from "./guidance.js";
import { intenticPromptOf } from "./intentic-prompt.js";
import { sdk } from "../../engines/claude-sdk.js";
import {
    LEAN_PROMPT,
    promptInputOf,
    type PromptRequest,
    sdkSystemPrompt,
    type SdkSystemPromptInput,
    systemPromptText,
    type TurnPromptInput,
    type TurnPromptPlacement,
    turnPromptPlacement,
    withRuntimeGuidance,
} from "./system-prompt.js";

// Stands in for the installed CLI's preset, so no suite here spawns one: a line and a section the intentic base cuts,
// around what it keeps.
const PRESET = [
    "You are a Claude agent, built on Anthropic's Claude Agent SDK.",
    "\nYou are an agent working with the user toward their goals, using your own judgment along the way.",
    "IMPORTANT: Assist with authorized security testing.",
    "# Environment\n - The most recent Claude models are the Claude 5 family.",
    "# Context management\nWhen the conversation grows long, the context is summarized.",
    "For actions that are hard to reverse, confirm first.",
].join("\n\n");
const INTENTIC = intenticPromptOf(PRESET);
const asked: (string | undefined)[] = [];
jest.doMock("./preset-prompt.js", () => ({
    presetSystemPrompt: async (_cwd: string, model?: string) => {
        asked.push(model);
        return { text: PRESET, version: "2.1.0" };
    },
}));

const CUSTOM = "You are a release-notes writer. Never edit code.";
const ROLE = "## Who this turn is acting as\n\nYou are acting as Studio.";
const MEMORY = "## Standing instructions for this workspace\n\n### AGENTS.md\n\nNo legacy support.";
const BROWSER = `${WORKSPACE_ROOT}/${STATE_DIR}/records/artifacts/browser`;

const CLAUDE = capabilitiesOf("claude", "native");
const CODEX = capabilitiesOf("codex", "native");
const ACP = capabilitiesOf("some-installed-agent", "native");
// No loop only appends any more; the seam is made up rather than borrowed.
const APPENDING = { ...CODEX, instructions: "append" as const };

const LEAN = { guidance: true, base: false } as const;
const MINIMAL = { guidance: true, base: true } as const;

const composedOf = (input: Partial<SdkSystemPromptInput>): ReturnType<typeof sdkSystemPrompt> =>
    sdkSystemPrompt({ mode: "intentic", custom: undefined, append: undefined, unattended: false, browserOutputDir: undefined, ...input }, WORKSPACE_ROOT);
const partsOf = (prompt: Awaited<ReturnType<typeof composedOf>>): readonly string[] => (Array.isArray(prompt) ? prompt : typeof prompt === "string" ? [prompt] : []);

// The owner's rules arrive on every runtime and in every mode, whatever seam it has; the role does wherever the owner is
// not writing the whole prompt, or there is no prompt to write.
test.each<[string, Partial<TurnPromptInput>, TurnPromptPlacement]>([
    ["nothing to say", {}, {}],
    ["role and rules", { roleNote: ROLE, memoryNote: MEMORY }, { systemAppend: `${ROLE}\n\n${MEMORY}` }],
    ["a lean window keeps both", { capabilities: CODEX, roleNote: ROLE, memoryNote: MEMORY, trim: LEAN }, { systemAppend: `${ROLE}\n\n${MEMORY}` }],
    ["the smallest swaps the base under both", { roleNote: ROLE, memoryNote: MEMORY, trim: MINIMAL }, { systemPrompt: `${LEAN_PROMPT}\n\n${ROLE}\n\n${MEMORY}` }],
    ["custom drops the role and keeps the rules", { mode: "custom", systemPrompt: CUSTOM, roleNote: ROLE, memoryNote: MEMORY }, { systemPrompt: `${CUSTOM}\n\n${MEMORY}` }],
    ["custom is never trimmed", { mode: "custom", systemPrompt: CUSTOM, trim: MINIMAL }, { systemPrompt: CUSTOM }],
    ["an emptied custom prompt is an empty prompt", { mode: "custom" }, { systemPrompt: "" }],
    ["an emptied custom prompt beside rules", { mode: "custom", memoryNote: MEMORY }, { systemPrompt: MEMORY }],
    ["custom where it can only be added", { capabilities: APPENDING, mode: "custom", systemPrompt: CUSTOM, memoryNote: MEMORY }, { systemAppend: `${CUSTOM}\n\n${MEMORY}` }],
    ["an emptied custom prompt adds nothing", { capabilities: APPENDING, mode: "custom" }, {}],
    [
        "no system seam: both ride the message",
        { capabilities: ACP, mode: "custom", systemPrompt: CUSTOM, roleNote: ROLE, memoryNote: MEMORY },
        {
            userNotes: [
                { title: "Who this turn is acting as", text: ROLE },
                { title: "Standing instructions for this workspace", text: MEMORY },
            ],
        },
    ],
    ["no system seam and nothing to say", { capabilities: ACP }, {}],
])("placement, %s", (_what, input, placed) => {
    expect(turnPromptPlacement({ capabilities: CLAUDE, mode: "intentic", systemPrompt: "", ...input })).toEqual(placed);
});

describe("a runtime outside the Claude Code loop", () => {
    const guidance = guidanceBlock({
        runtime: otherRuntime("shell"),
        unattended: false,
        browserOutputDir: undefined,
        browserAccounts: false,
        desktop: false,
        diagnostics: false,
        terminal: false,
        hostDevices: undefined,
        ownBrowsers: undefined,
    });

    test("carries the guidance ahead of its append, or on the opening message where it has no system seam", () => {
        expect(withRuntimeGuidance({ prompt: "go", cwd: "/w", systemAppend: "## Who" }, CODEX, guidance, undefined).systemAppend).toBe(`${guidance}\n\n## Who`);
        const role = { title: ROLE_NOTE_TITLE, text: "## Who" };
        const opening = withRuntimeGuidance({ prompt: "go", cwd: "/w", notes: [role] }, ACP, guidance, undefined);
        expect(opening.notes?.map((note) => note.title)).toEqual([ROLE_NOTE_TITLE, GUIDANCE_TITLE]);
        // A resumed session already holds it.
        expect(withRuntimeGuidance({ prompt: "go", cwd: "/w", sessionId: "s1", notes: [role] }, ACP, guidance, undefined).notes).toEqual([role]);
    });

    test("takes none under a custom prompt or in a window too small for it, and the Claude Code loop composes its own", () => {
        const spec = { prompt: "go", cwd: "/w", systemAppend: "x" };
        expect(withRuntimeGuidance(spec, CLAUDE, guidance, undefined)).toBe(spec);
        expect(withRuntimeGuidance({ ...spec, systemPromptMode: "custom" }, CODEX, guidance, undefined).systemAppend).toBe("x");
        expect(withRuntimeGuidance({ ...spec, contextTrim: LEAN }, CODEX, guidance, undefined).systemAppend).toBe("x");
    });
});

test("intentic is the base cut from the preset of the turn's own model, the guidance, then the append", async () => {
    const text = systemPromptText(partsOf(await composedOf({ model: "claude-opus-5", append: "extra", browserOutputDir: BROWSER })));
    expect(asked.at(-1)).toBe("claude-opus-5");
    expect(text.startsWith(`${INTENTIC}\n\n${GUIDANCE_HEADER}\n\n`)).toBe(true);
    expect(text).toContain(BROWSER);
    expect(text.endsWith("\n\nextra")).toBe(true);
});

test("claude keeps the CLI's preset and carries the guidance and the append on it", async () => {
    const preset = await composedOf({ mode: "claude", append: "extra" });
    expect(preset).toMatchObject({ type: "preset", preset: "claude_code", append: expect.stringMatching(/\n\nextra$/u) });
    expect(preset).toMatchObject({ append: expect.stringContaining(`${GUIDANCE_HEADER}\n\n`) });
});

test("a custom prompt and a swapped base go out bare, and a lean window leaves the base with no guidance", async () => {
    expect(await composedOf({ mode: "custom", custom: CUSTOM, append: "extra" })).toBe(CUSTOM);
    expect(await composedOf({ custom: LEAN_PROMPT, trim: MINIMAL })).toBe(LEAN_PROMPT);
    expect(await composedOf({ trim: LEAN })).toBe(INTENTIC);
});

// The provider caches a request's prefix, so a conversation only reads what another one wrote when everything before the
// first difference between them is the same. The CLI sends the run before the SDK's boundary as one system block and the
// run after it as the next, so every conversation of the sandbox reads the same first block, whatever it is.
test("the intentic prompt sends what every conversation shares before the cache boundary and each one's own after it", async () => {
    const conversations: Partial<SdkSystemPromptInput>[] = [
        {},
        { unattended: true, append: `${ROLE}\n\n${MEMORY}` },
        { unattended: true, spawned: true, onDemand: true, browserOutputDir: BROWSER, diagnostics: true, terminal: true },
        { unattended: true, audio: true, camera: true, hostDevices: { ids: ["rog"] }, away: { questions: "decide", minutes: 30 } },
    ];
    const sides = (await Promise.all(conversations.map(composedOf))).map((prompt) => {
        const parts = partsOf(prompt);
        const at = parts.indexOf(sdk().SYSTEM_PROMPT_DYNAMIC_BOUNDARY);
        expect(at).toBeGreaterThan(0);
        return { shared: parts.slice(0, at).join("\n\n"), own: parts.slice(at + 1).join("\n\n") };
    });
    expect(new Set(sides.map(({ shared }) => shared)).size).toBe(1);
    expect(new Set(sides.map(({ own }) => own)).size).toBe(conversations.length);
    expect(sides[1]?.own.endsWith(`${ROLE}\n\n${MEMORY}`)).toBe(true);
});

// The prompt sent and the prompt disclosed both read a request through this one mapping.
test.each<[string, { spec?: PromptRequest["spec"]; policy?: PromptRequest["policy"]; tools?: PromptRequest["tools"] }, Partial<SdkSystemPromptInput>]>([
    // Only an explicit yes defers schemas: a turn without tool search has no ToolSearch to be pointed at.
    ["a bare turn", {}, { mode: "intentic", deferredTools: false, unattended: false, browserAccounts: false }],
    ["tool search on", { policy: { unattended: false, toolSearch: true } }, { deferredTools: true }],
    ["a hands-off sandbox", { policy: { unattended: true, handsOff: true } }, { handsOff: true, unattended: true }],
    ["a spawned child without a watch server", { spec: { spawnDepth: 2, guidanceOnDemand: true }, tools: { watch: false } }, { spawned: true, onDemand: true, watch: false }],
    ["accounts behind the browser", { tools: { browserAccounts: { ada: "x" }, browserPorts: {} } }, { browserAccounts: true, anonymousBrowser: false }],
])("a request maps to its prompt: %s", (_what, { spec = {}, policy = { unattended: false }, tools = {} }, expected) => {
    expect(promptInputOf({ spec, policy, tools }, false)).toMatchObject(expected);
});
