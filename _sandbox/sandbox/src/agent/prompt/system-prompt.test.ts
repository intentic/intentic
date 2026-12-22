import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { ROLE_NOTE_TITLE } from "../../roles/roles.js";
import { CLAUDE_CODE_RUNTIME, GUIDANCE_HEADER, GUIDANCE_TITLE, guidanceBlock, otherRuntime } from "./guidance.js";
import { intenticPromptOf } from "./intentic-prompt.js";
import { sdk } from "../../engines/claude-sdk.js";
import { promptInputOf, sdkSystemPrompt, systemPromptText, turnPromptPlacement, withRuntimeGuidance } from "./system-prompt.js";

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

// Only the intentic base's probe reads the directory.
const systemPromptOf = (input: Parameters<typeof sdkSystemPrompt>[0]): ReturnType<typeof sdkSystemPrompt> => sdkSystemPrompt(input, WORKSPACE_ROOT);
// The intentic prompt as the model reads it, whether it went out whole or split at the SDK's cache boundary.
const intenticTextOf = async (input: Parameters<typeof sdkSystemPrompt>[0]): Promise<string> => {
    const composed = await systemPromptOf(input);
    // SAFETY: the intentic mode composes its own text (sdkSystemPrompt), never the preset's object form.
    return systemPromptText(composed as string | string[]);
};

// Built-in bases differ only in base text and append in a stable order (prompt caching); `custom` means the whole
// prompt, and the instruction axis's three answers are three distinct placements.

const CUSTOM = "You are a release-notes writer. Never edit code.";
const ROLE = "## Who this turn is acting as\n\nYou are acting as Studio.";
const MEMORY = "## Standing instructions for this workspace\n\n### AGENTS.md\n\nNo legacy support.";
const BASE = { append: undefined, unattended: false, browserOutputDir: undefined } as const;

// One runtime per placement the axis distinguishes, plus a second "replace" runtime that must not behave identically
// otherwise.
const CLAUDE = capabilitiesOf("claude", "native");
const CODEX = capabilitiesOf("codex", "native");
// The runtime that can only add: Cursor's base is its own, and the daemon's text folds onto it.
const CURSOR = capabilitiesOf("cursor", "native");
// No loop appends any more (Cursor replaces where its account is entitled); the append seam is made up rather than borrowed.
const APPENDING = { ...CURSOR, instructions: "append" as const };
const ACP = capabilitiesOf("some-installed-agent", "native");

// What planTurn hands a runtime other than the Claude Code loop: the placement, then the guidance composed from what its
// arm mounted (here nothing in particular, unless `facts` says otherwise).
const otherAppend = (capabilities: typeof CODEX, facts: Partial<Parameters<typeof guidanceBlock>[0]> = {}): string =>
    withRuntimeGuidance(
        { prompt: "", cwd: "/w", ...turnPromptPlacement({ capabilities, mode: "intentic", systemPrompt: "" }) },
        capabilities,
        guidanceBlock({ ...OTHER_FACTS, runtime: otherRuntime(capabilities.secrets), ...facts }),
        undefined,
    ).systemAppend ?? "";

test("nothing to append is undefined, not an empty string", () => {
    // The runner spreads this into the request; an empty string would leave a trailing separator on the base prompt.
    expect(turnPromptPlacement({ capabilities: CLAUDE, mode: "intentic", systemPrompt: "" }).systemAppend).toBeUndefined();
});

test("custom replaces everything: nothing is appended to it", () => {
    const placement = turnPromptPlacement({
        capabilities: CLAUDE,
        mode: "custom",
        systemPrompt: CUSTOM,
        roleNote: ROLE,
    });
    expect(placement.systemPrompt).toBe(CUSTOM);
    // The role note is suppressed too: withheld accounts are withheld by absence, not by a sentence, once the owner
    // is doing their own instructing.
    expect(placement.systemAppend).toBeUndefined();
    expect(placement.userNotes).toBeUndefined();
});

// Claude Code composes these conventions itself (sdkSystemPrompt), so repeating them in the append would say it twice
// on the one runtime that already has it.
test("a runtime outside the Claude Code loop is told the workspace conventions; that loop is not told twice", () => {
    const codex = otherAppend(CODEX);
    expect(codex).toContain("`refs/`");
    expect(codex).toContain("`public/`");
    expect(codex).toMatch(/Commits require the owner/);
    // Nothing here names a tool this turn lacks: the Claude Code loop's own card, or a browser it did not mount.
    expect(codex).not.toContain("AskUserQuestion");
    expect(codex).not.toContain("mcp__browser__browser");

    const claude = turnPromptPlacement({ capabilities: CLAUDE, mode: "intentic", systemPrompt: "" });
    expect(claude.systemAppend).toBeUndefined();
});

// Cursor seals outside tool results and automations wrap outside messages on every runtime, so the rule that says what
// an envelope means has to arrive wherever an envelope can.
test("a runtime outside the Claude Code loop is told what outside content is", () => {
    for (const capabilities of [CODEX, CURSOR]) {
        expect(otherAppend(capabilities)).toContain("<untrusted-content");
    }
});

// Composed from the mounts once the arm has mounted them (withRuntimeGuidance), never from a turn that mounted nothing.
test("no runtime's guidance is placed before its arm has mounted anything", () => {
    const placement = turnPromptPlacement({ capabilities: CODEX, mode: "intentic", systemPrompt: "", roleNote: "## Who" });
    expect(placement.systemAppend).toBe("## Who");
});

const OTHER_FACTS = {
    runtime: otherRuntime("shell"),
    unattended: false,
    browserOutputDir: undefined,
    browserAccounts: false,
    desktop: false,
    diagnostics: false,
    terminal: false,
    hostDevices: undefined,
    ownBrowsers: undefined,
};

test("a runtime with a system seam carries the guidance ahead of its append, and one without carries it on the opening message", () => {
    const guidance = guidanceBlock(OTHER_FACTS);
    const appended = withRuntimeGuidance({ prompt: "go", cwd: "/w", systemAppend: "## Who" }, CODEX, guidance, undefined);
    expect(appended.systemAppend).toBe(`${guidance}\n\n## Who`);
    const role = { title: ROLE_NOTE_TITLE, text: "## Who" };
    const opening = withRuntimeGuidance({ prompt: "go", cwd: "/w", notes: [role] }, ACP, guidance, undefined);
    expect(opening.notes?.map((note) => note.title)).toEqual([ROLE_NOTE_TITLE, GUIDANCE_TITLE]);
    // A resumed session already holds it.
    expect(withRuntimeGuidance({ prompt: "go", cwd: "/w", sessionId: "s1", notes: [role] }, ACP, guidance, undefined).notes).toEqual([role]);
});

test("the Claude Code loop, a custom prompt and a window too small for it take no placed guidance", () => {
    const guidance = guidanceBlock(OTHER_FACTS);
    const spec = { prompt: "go", cwd: "/w", systemAppend: "x" };
    expect(withRuntimeGuidance(spec, CLAUDE, guidance, undefined)).toBe(spec);
    expect(withRuntimeGuidance({ ...spec, systemPromptMode: "custom" }, CODEX, guidance, undefined).systemAppend).toBe("x");
    expect(withRuntimeGuidance({ ...spec, contextTrim: { guidance: true, base: false } }, CODEX, guidance, undefined).systemAppend).toBe("x");
});

test("a custom prompt is added where it cannot replace", () => {
    const placement = turnPromptPlacement({
        capabilities: APPENDING,
        mode: "custom",
        systemPrompt: CUSTOM,
    });
    expect(placement.systemPrompt).toBeUndefined();
    expect(placement.systemAppend).toBe(CUSTOM);
});

// "" is a legal custom prompt on a runtime that replaces (no base at all); on one that can only add, there is simply
// nothing to add.
test("an emptied custom prompt replaces with nothing, and adds nothing", () => {
    expect(turnPromptPlacement({ capabilities: CLAUDE, mode: "custom", systemPrompt: "" }).systemPrompt).toBe("");
    const cursor = turnPromptPlacement({ capabilities: APPENDING, mode: "custom", systemPrompt: "" });
    expect(cursor.systemAppend).toBeUndefined();
    expect(cursor.systemPrompt).toBeUndefined();
});

// The role note still has to arrive: a session that does not know which accounts it may speak through is unsafe, and
// the user message is the only channel left.
test("a runtime with no system prompt still hears which role it is wearing", () => {
    const placement = turnPromptPlacement({
        capabilities: ACP,
        mode: "custom",
        systemPrompt: CUSTOM,
        roleNote: ROLE,
    });
    expect(placement.systemPrompt).toBeUndefined();
    expect(placement.systemAppend).toBeUndefined();
    expect(placement.userNotes).toEqual([{ title: "Who this turn is acting as", text: ROLE }]);
    // Nothing to say is nothing sent: an empty list would put a bare separator in front of the user's own words.
    expect(turnPromptPlacement({ capabilities: ACP, mode: "intentic", systemPrompt: "" })).toEqual({});
});

// The whole point of composing memory here: no runtime's own discovery decides whether the owner's rules arrive, so
// every placement the axis has must carry them.
test("the workspace's standing rules reach every runtime, whatever seam it has", () => {
    for (const capabilities of [CLAUDE, CODEX, CURSOR]) {
        const placement = turnPromptPlacement({ capabilities, mode: "intentic", systemPrompt: "", memoryNote: MEMORY });
        expect(placement.systemAppend).toContain(MEMORY);
    }
    // No system seam at all: the rules ride the user message, as the role note does.
    const acp = turnPromptPlacement({ capabilities: ACP, mode: "intentic", systemPrompt: "", memoryNote: MEMORY });
    expect(acp.userNotes).toEqual([{ title: "Standing instructions for this workspace", text: MEMORY }]);
});

// "Custom means nothing added" is about this product's guidance. The workspace's rules are the owner's own text, and an
// owner writing their own prompt has not thereby withdrawn them.
test("a custom prompt drops the harness's guidance and keeps the owner's own rules", () => {
    const claude = turnPromptPlacement({
        capabilities: CLAUDE,
        mode: "custom",
        systemPrompt: CUSTOM,
        roleNote: ROLE,
        memoryNote: MEMORY,
    });
    expect(claude.systemPrompt).toBe(`${CUSTOM}\n\n${MEMORY}`);
    expect(claude.systemAppend).toBeUndefined();
    // Still suppressed: the role note is this harness talking, not the owner.
    expect(claude.systemPrompt).not.toContain(ROLE);

    const cursor = turnPromptPlacement({ capabilities: APPENDING, mode: "custom", systemPrompt: CUSTOM, memoryNote: MEMORY });
    expect(cursor.systemAppend).toBe(`${CUSTOM}\n\n${MEMORY}`);

    // An emptied custom prompt is still an empty prompt; the rules are all that is left, with no separator in front.
    const emptied = turnPromptPlacement({ capabilities: CLAUDE, mode: "custom", systemPrompt: "", memoryNote: MEMORY });
    expect(emptied.systemPrompt).toBe(MEMORY);
});

test("intentic cuts its base from the preset of the turn's own model, with the harness guidance after it", async () => {
    const prompt = await systemPromptOf({
        ...BASE,
        mode: "intentic",
        model: "claude-opus-5",
        custom: undefined,
        append: "extra",
        browserOutputDir: `${WORKSPACE_ROOT}/${STATE_DIR}/records/artifacts/browser`,
    });
    // Text, not the preset object: Intentic's prompt is not the CLI's preset as rendered, so the SDK is told to drop it.
    // Split in two, since this conversation has paragraphs of its own (the append) after the shared ones.
    expect(Array.isArray(prompt)).toBe(true);
    const text = systemPromptText(prompt as string[]);
    expect(text.startsWith(INTENTIC)).toBe(true);
    expect(text).not.toContain("# Environment");
    // Claude Code renders a different preset per model, so the one cut is the one this turn's model would have had.
    expect(asked.at(-1)).toBe("claude-opus-5");
    expect(text).toContain("mcp__browser__browser_take_screenshot");
    // The reference shelf is a workspace convention: every scanner excludes /work/refs, so this line is what stops a
    // clone dropped there being treated as project code.
    expect(text).toContain("`refs/`");
    expect(text.endsWith("extra")).toBe(true);
});

// browserOutputDir is turn-plan's browser-presence signal; when it is absent, the prompt must not advertise tools the
// turn cannot load.
test("no browser servers this turn: the prompt advertises no browser", async () => {
    const prompt = await intenticTextOf({ ...BASE, mode: "intentic", custom: undefined, append: undefined });
    expect(prompt).not.toContain("mcp__browser__browser");
});

test("a turn holding accounts is told about the routed browser, and one without is not", async () => {
    const browserOutputDir = `${WORKSPACE_ROOT}/${STATE_DIR}/records/artifacts/browser`;
    const withAccounts = await intenticTextOf({
        ...BASE,
        mode: "intentic",
        custom: undefined,
        browserOutputDir,
        browserAccounts: true,
    });
    expect(withAccounts).toContain("mcp__browser__browser_navigate");
    // One server for both: a call naming no `account` is the credential-free browser, one naming an account acts as it.
    expect(withAccounts).toContain("With no `account` they act in `web`");
    // Accounts tools are deferred too, so the same sentence has to say how they load and what the roster tool is
    // called.
    expect(withAccounts).toContain("ToolSearch `+accounts`");
    expect(withAccounts).toContain("mcp__accounts__roster");

    const anonymousOnly = await intenticTextOf({ ...BASE, mode: "intentic", custom: undefined, browserOutputDir });
    expect(anonymousOnly).toContain("mcp__browser__browser_navigate");
    expect(anonymousOnly).not.toContain("`account`");
    expect(anonymousOnly).not.toContain("mcp__accounts__");
});

test("claude keeps the CLI's preset and hands the same guidance to its append", async () => {
    const preset = await systemPromptOf({
        ...BASE,
        mode: "claude",
        custom: undefined,
        append: "extra",
        browserOutputDir: `${WORKSPACE_ROOT}/${STATE_DIR}/records/artifacts/browser`,
    });
    expect(preset).toMatchObject({ type: "preset", preset: "claude_code" });
    const { append } = preset as { append: string };
    expect(append).toContain("`refs/`");
    // Names the exact directory the browser router enforces, so a mismatch is a fact the agent is told, not a convention
    // it might miss.
    expect(append).toContain("/work/.intentic/records/artifacts/browser");
    expect(append.endsWith("extra")).toBe(true);
});

test("both built-in bases carry the guidance under its heading, after the base", async () => {
    const intentic = await intenticTextOf({ ...BASE, mode: "intentic", custom: undefined });
    expect(intentic.startsWith(`${INTENTIC}\n\n${GUIDANCE_HEADER}\n\n`)).toBe(true);
    const claude = (await systemPromptOf({ ...BASE, mode: "claude", custom: undefined })) as { append: string };
    expect(claude.append.startsWith(`${GUIDANCE_HEADER}\n\n`)).toBe(true);
});

test("the loop's own composition is the base, the guidance block, then the append", async () => {
    const composed = await intenticTextOf({ ...BASE, mode: "intentic", custom: undefined, append: "extra" });
    const mounted = {
        runtime: CLAUDE_CODE_RUNTIME,
        unattended: false,
        browserOutputDir: undefined,
        browserAccounts: false,
        desktop: false,
        diagnostics: false,
        terminal: false,
        hostDevices: undefined,
        ownBrowsers: undefined,
    };
    expect(composed).toBe(`${INTENTIC}\n\n${guidanceBlock(mounted)}\n\nextra`);
});

// The provider caches a request's prefix, so a conversation only reads what another one wrote when everything before the
// first difference between them is the same. The CLI sends the run before the SDK's boundary as one system block and the
// run after it as the next, so every conversation of the sandbox reads the same first block, whatever it is.
test("the intentic prompt sends what every conversation shares before the cache boundary and each one's own after it", async () => {
    const boundary = sdk().SYSTEM_PROMPT_DYNAMIC_BOUNDARY;
    const BROWSER = `${WORKSPACE_ROOT}/${STATE_DIR}/records/artifacts/browser`;
    const conversations: Parameters<typeof sdkSystemPrompt>[0][] = [
        // An attended lead with nothing mounted.
        { ...BASE, mode: "intentic", custom: undefined },
        // An unattended lead acting as a role under the workspace's standing instructions.
        { ...BASE, mode: "intentic", custom: undefined, unattended: true, append: `${ROLE}\n\n${MEMORY}` },
        // A spawned child on the on-demand arm with a browser, diagnostics and the terminal.
        { ...BASE, mode: "intentic", custom: undefined, unattended: true, spawned: true, onDemand: true, browserOutputDir: BROWSER, diagnostics: true, terminal: true },
        // A lead that can reach a computer, hear and see it, its owner away.
        {
            ...BASE,
            mode: "intentic",
            custom: undefined,
            unattended: true,
            audio: true,
            camera: true,
            hostDevices: { ids: ["rog"] },
            away: { questions: "decide", minutes: 30 },
        },
    ];
    const sent = await Promise.all(conversations.map(systemPromptOf));
    const sides = sent.map((prompt) => {
        expect(Array.isArray(prompt)).toBe(true);
        const parts = prompt as string[];
        const at = parts.indexOf(boundary);
        expect(at).toBeGreaterThan(0);
        return { shared: parts.slice(0, at).join("\n\n"), own: parts.slice(at + 1).join("\n\n") };
    });
    // One shared run for all of them: the base, then the guidance heading and the paragraphs that read alike.
    expect(new Set(sides.map(({ shared }) => shared)).size).toBe(1);
    expect(sides[0]?.shared.startsWith(`${INTENTIC}\n\n${GUIDANCE_HEADER}\n\n`)).toBe(true);
    // Everything that differs between them is after the boundary, the role and the owner's rules included.
    expect(new Set(sides.map(({ own }) => own)).size).toBe(conversations.length);
    expect(sides[1]?.own.endsWith(`${ROLE}\n\n${MEMORY}`)).toBe(true);
    for (const own of ["Nobody is watching this turn right now", "mcp__browser__browser_navigate", "## Who this turn is acting as"]) {
        for (const { shared } of sides) {
            expect(shared).not.toContain(own);
        }
    }
});

test("custom reaches the SDK as the bare text, with no guidance at all", async () => {
    const prompt = await systemPromptOf({ ...BASE, mode: "custom", custom: CUSTOM, append: "extra" });
    expect(prompt).toBe(CUSTOM);
});

test("an unattended turn hears that its cards wait", async () => {
    const text = await intenticTextOf({ ...BASE, mode: "intentic", custom: undefined, unattended: true });
    expect(text).toContain("waits on its card until the owner answers");
});

// Both built-in bases as text: the intentic string whole, and the append that rides the preset.
const builtinTexts = async (): Promise<string[]> =>
    Promise.all(
        (["intentic", "claude"] as const).map(async (mode) => {
            const composed = await systemPromptOf({ ...BASE, mode, custom: undefined, append: undefined });
            return typeof composed === "string" || Array.isArray(composed) ? systemPromptText(composed) : (composed as { append: string }).append;
        }),
    );

test("both built-in bases describe background jobs and watches", async () => {
    for (const text of await builtinTexts()) {
        // The replacement seams are named explicitly; an unnamed capability is one the model falls back past to the
        // shell primitive it already knows.
        expect(text).toContain("run_in_background");
        expect(text).toContain("mcp__watch__start");
    }
});

// The turn's own tool search decides what the prompt says about loading tools: a turn the CLI runs with every schema
// loaded (the holdout, or a routed provider this loop serves without tool search) has no ToolSearch to load them with.
test("the prompt names ToolSearch only on a turn whose tool search is on", async () => {
    const request = (policy: { readonly unattended: boolean; readonly toolSearch?: boolean }) => ({
        spec: { systemPromptMode: "intentic" as const, systemPrompt: "" },
        policy,
        tools: {},
    });
    expect(promptInputOf(request({ unattended: false, toolSearch: true }), false).deferredTools).toBe(true);
    expect(promptInputOf(request({ unattended: false, toolSearch: false }), false).deferredTools).toBe(false);
    expect(promptInputOf(request({ unattended: false }), false).deferredTools).toBe(false);
    const loaded = await intenticTextOf({ ...BASE, mode: "intentic", custom: undefined, terminal: true, deferredTools: false });
    expect(loaded).not.toContain("ToolSearch");
    const deferred = await intenticTextOf({ ...BASE, mode: "intentic", custom: undefined, terminal: true, deferredTools: true });
    expect(deferred).toContain("ToolSearch");
});

// The request's own fields decide the child profile and the on-demand arm, so the prompt sent and the one disclosed agree.
test("a spawned child's turn is not told nobody is watching, and the on-demand arm composes its one-line capabilities", async () => {
    const request = (spec: { readonly spawnDepth?: number; readonly guidanceOnDemand?: boolean }) => ({
        spec: { systemPromptMode: "intentic" as const, systemPrompt: "", ...spec },
        policy: { unattended: true, toolSearch: true },
        tools: { browserOutputDir: "/w/.intentic/records/artifacts/browser", diagnostics: true },
    });
    expect(promptInputOf(request({ spawnDepth: 1 }), true).spawned).toBe(true);
    expect(promptInputOf(request({ spawnDepth: 0 }), true).spawned).toBeUndefined();
    expect(promptInputOf(request({}), true).spawned).toBeUndefined();
    expect(promptInputOf(request({ guidanceOnDemand: true }), true).onDemand).toBe(true);
    expect(promptInputOf(request({ guidanceOnDemand: false }), true).onDemand).toBe(false);
    expect(promptInputOf(request({}), true).onDemand).toBeUndefined();

    const child = await intenticTextOf(promptInputOf(request({ spawnDepth: 2, guidanceOnDemand: true }), true));
    // Its parent's paragraphs stay, so the two share one cached prompt; who they mean rides its brief (child-preamble.ts).
    expect(child).not.toContain("The conversation that spawned you briefed this task");
    expect(child).not.toContain("Nobody is watching this turn right now");
    expect(child).toContain("contacts forward");
    expect(child).toContain("references/sandbox-tools.md");
    expect(child).not.toContain("`--remote-debugging-port=9222`");
    const top = await intenticTextOf(promptInputOf(request({}), true));
    expect(top).toContain("Nobody is watching this turn right now");
    expect(top).toContain("contacts forward");
    expect(top).toContain("`--remote-debugging-port=9222`");
    expect(top).not.toContain("references/sandbox-tools.md");
});

// The mode rides the request's policy (decide/honoured.ts), so the prompt sent and the one disclosed say the same.
test("a Claude Code turn in a hands-off sandbox is told its work ships by itself, and a hands-on one to leave commits to the owner", async () => {
    const request = (policy: { readonly unattended: boolean; readonly handsOff?: boolean }) => ({
        spec: { systemPromptMode: "intentic" as const, systemPrompt: "" },
        policy,
        tools: {},
    });
    expect(promptInputOf(request({ unattended: false, handsOff: true }), false).handsOff).toBe(true);
    expect(promptInputOf(request({ unattended: false }), false).handsOff).toBeUndefined();
    const handsOff = await intenticTextOf(promptInputOf(request({ unattended: false, handsOff: true }), false));
    expect(handsOff).toContain("This sandbox runs hands-off");
    expect(handsOff).not.toContain("Commits require the owner");
    const handsOn = await intenticTextOf(promptInputOf(request({ unattended: false }), false));
    expect(handsOn).toContain("Commits require the owner");
    expect(handsOn).not.toContain("This sandbox runs hands-off");
});

// A spawned child's Claude Code turn mounts no watch server (harness-servers.ts watchServerFor), so its prompt names none.
test("a Claude Code turn without the watch server is not told to arm one", async () => {
    const request = { spec: { systemPromptMode: "intentic" as const, systemPrompt: "" }, policy: { unattended: true }, tools: { watch: false } };
    expect(promptInputOf(request, false).watch).toBe(false);
    const withheld = await intenticTextOf({ ...BASE, mode: "intentic", custom: undefined, watch: false });
    expect(withheld).not.toContain("mcp__watch__start");
    expect(withheld).toContain("run_in_background");
});

test("a runtime outside the Claude Code loop is not told to use seams it has not got, and is told of the ones it has", () => {
    expect(otherAppend(CODEX)).not.toContain("run_in_background");
    expect(otherAppend(CODEX, { watch: false })).not.toContain("mcp__watch__start");
    // The daemon's own watch server rides every runtime that reaches MCP, so where it is mounted it is named.
    expect(otherAppend(CODEX, { watch: true })).toContain("`mcp__watch__start`");
});

// Which binary is installed is not a loop-specific mechanism, so unlike the seams above it travels to every runtime.
test("document search support is described on every runtime", async () => {
    expect(otherAppend(CODEX)).toContain("`rg` searches documents too");
    const claude = await intenticTextOf({ ...BASE, mode: "intentic", custom: undefined, append: undefined });
    expect(claude).toContain("`rg` searches documents too");
});

// The only place "Intentic" is explained at all; the reference itself is a pointer to the on-demand `intentic` skill,
// kept out of the always-on cost.
test("both built-in bases say what the agent runs inside and where the product's reference is", async () => {
    for (const text of await builtinTexts()) {
        expect(text).toContain("You run inside Intentic");
        expect(text).toContain("`intentic` skill");
        // The one fact the model cannot infer on its own: this workspace's own AGENTS.md is read as the owner's
        // instruction.
        expect(text).toMatch(/AGENTS\.md.*owner's instruction/);
    }
});

// The skill lives under /root/.claude/skills: the Claude Code loop loads it by name, every other loop reads the file.
test("every runtime is pointed at the product guide by its file", () => {
    expect(otherAppend(CODEX)).toContain("`/root/.claude/skills/intentic/SKILL.md`");
});

// Diagnostics tools are named only on the turns that mounted them; turn-plan withholds the server from a role with
// no files power.
test("the diagnostics tools are named on the turns that mounted them, and nowhere else", async () => {
    const mounted = await intenticTextOf({ ...BASE, mode: "intentic", custom: undefined, diagnostics: true });
    expect(mounted).toContain("mcp__diagnostics__errors");
    expect(mounted).toContain("mcp__diagnostics__turns");
    expect(mounted).toContain("mcp__diagnostics__slow");
    expect(mounted).toContain("mcp__diagnostics__resources");

    const withheld = await intenticTextOf({ ...BASE, mode: "intentic", custom: undefined });
    expect(withheld).not.toContain("mcp__diagnostics__");
    // An unattended wake keeps diagnostics: an automation's own failure is exactly what those records answer.
    const unattended = await intenticTextOf({ ...BASE, mode: "intentic", custom: undefined, unattended: true, diagnostics: true });
    expect(unattended).toContain("mcp__diagnostics__errors");
    expect(otherAppend(CODEX)).not.toContain("mcp__diagnostics__");
    expect(otherAppend(CODEX, { diagnostics: true })).toContain("`mcp__diagnostics__errors`");
});

// The terminal hand-off is deferred, and named only on turns agent.ts mounted it for: attended, with the tmux wrapper.
test("the terminal hand-off is named on the turns that mounted it, and nowhere else", async () => {
    const mounted = await intenticTextOf({ ...BASE, mode: "intentic", custom: undefined, terminal: true });
    expect(mounted).toContain("mcp__terminal__request_help");
    expect(mounted).toContain("ToolSearch `+terminal`");
    expect(mounted).toContain("sits at a prompt only a person can answer");

    const withheld = await intenticTextOf({ ...BASE, mode: "intentic", custom: undefined });
    expect(withheld).not.toContain("mcp__terminal__");
    const preset = (await systemPromptOf({ ...BASE, mode: "claude", custom: undefined, terminal: true })) as { append: string };
    expect(preset.append).toContain("mcp__terminal__request_help");
    expect(otherAppend(CODEX)).not.toContain("mcp__terminal__");
});

// Only connected devices appear, with the sandbox host where known.
test("a connected device is named, with the machine running this sandbox called out when known", async () => {
    const known = await intenticTextOf({
        ...BASE,
        mode: "intentic",
        custom: undefined,
        hostDevices: { ids: ["ada-laptop"], self: "ada-laptop", slug: "work-abc" },
    });
    expect(known).toContain("`ada-laptop`");
    expect(known).toContain("The one running this sandbox is `ada-laptop`.");
    expect(known).toContain("ToolSearch (`+mcp__devices__`), every tool taking `device`");
    // A Claude turn starts without the devices server and is told what loads it (devices-on-demand.ts).
    const onDemand = await intenticTextOf({
        ...BASE,
        mode: "intentic",
        custom: undefined,
        hostDevices: { ids: ["ada-laptop"], onDemand: true },
    });
    expect(onDemand).toContain("`mcp__reach__devices` lists");
    // The two limits are the whole reason a turn may act at all, so both are stated.
    expect(known).toContain("ends your");
    expect(known).toContain("requires the owner's confirmation");

    // Unread is not "no such machine": the turn is told how to ask, with its own slug to match a row by.
    const unread = await intenticTextOf({
        ...BASE,
        mode: "intentic",
        custom: undefined,
        hostDevices: { ids: ["ada-laptop", "studio-pc"], slug: "work-abc" },
    });
    expect(unread).toContain("`list_sandboxes` answers");
    expect(unread).toContain("its slug there is `work-abc`");
    expect(unread).toContain("`studio-pc`");

    // No device, or a card with none granted: no sentence at all rather than one about tools that aren't there.
    const none = await intenticTextOf({ ...BASE, mode: "intentic", custom: undefined });
    expect(none).not.toContain("list_sandboxes");
    const empty = await intenticTextOf({ ...BASE, mode: "intentic", custom: undefined, hostDevices: { ids: [] } });
    expect(empty).not.toContain("list_sandboxes");
    const preset = (await systemPromptOf({ ...BASE, mode: "claude", custom: undefined, hostDevices: { ids: ["ada-laptop"] } })) as { append: string };
    expect(preset.append).toContain("`ada-laptop`");
});

// The owner’s browser session differs from a device browser’s separate profile.
test("the owner's own browser is named, as the browser they see, with its session distinguished from a device browser", async () => {
    const prompt = await intenticTextOf({
        ...BASE,
        mode: "intentic",
        custom: undefined,
        hostDevices: { ids: ["rog"] },
        ownBrowsers: { browsers: [{ id: "chrome", what: "Brave 141 on Windows" }], unlisted: [] },
    });
    expect(prompt).toContain("`chrome` (Brave 141 on Windows)");
    expect(prompt).toContain("ToolSearch (`+mcp__chrome__`)");
    expect(prompt).toContain("separate profile signed into nothing");
    expect(prompt).toContain("a closed-browser response means this browser is unreachable");
    // The devices paragraph comes first, so the sentence choosing between them reads last.
    expect(prompt.indexOf("The owner's own computers are connected")).toBeLessThan(prompt.indexOf("The owner's OWN browser is connected"));

    // A browser that has never said what it is is still named; only the parenthesis goes.
    const unread = await intenticTextOf({
        ...BASE,
        mode: "intentic",
        custom: undefined,
        ownBrowsers: { browsers: [{ id: "chrome" }], unlisted: [] },
    });
    expect(unread).toContain("this turn: `chrome`, behind deferred tools");

    // No browser connected, or a card with none granted: no sentence at all rather than one about absent tools.
    const none = await intenticTextOf({ ...BASE, mode: "intentic", custom: undefined });
    expect(none).not.toContain("The owner's OWN browser");
    const empty = await intenticTextOf({ ...BASE, mode: "intentic", custom: undefined, ownBrowsers: { browsers: [], unlisted: [] } });
    expect(empty).not.toContain("The owner's OWN browser");
});

// A granted browser whose bridge lists no tools (no socket, nothing remembered) was still called connected, and the turn
// searched for `mcp__chrome__` tools that were never there.
test("a granted browser that publishes no tools is said to be absent, never connected", async () => {
    const prompt = await intenticTextOf({
        ...BASE,
        mode: "intentic",
        custom: undefined,
        ownBrowsers: { browsers: [], unlisted: ["chrome"] },
    });
    expect(prompt).not.toContain("The owner's OWN browser is connected");
    expect(prompt).toContain("`chrome` is added to this sandbox but its extension is not connected");
    expect(prompt).toContain("this turn has no `mcp__chrome__` tools");
    expect(prompt).toContain("needs pairing again");

    const both = await intenticTextOf({
        ...BASE,
        mode: "intentic",
        custom: undefined,
        ownBrowsers: { browsers: [{ id: "work" }], unlisted: ["chrome"] },
    });
    expect(both).toContain("connected to this turn: `work`, behind deferred tools you load with ToolSearch (`+mcp__work__`)");
    expect(both).not.toContain("connected to this turn: `work`, `chrome`");
    expect(both).toContain("this turn has no `mcp__chrome__` tools");
});

// ONE CARD, SEVERAL OS INSTALLS. A turn told only the machine's id would look for a second device that does not
// exist, or run a Linux path through PowerShell. The sentence names the sides, how `in` picks one, and the two names
// every folder has.
test("says a connected machine has several environments, and how a command picks one", async () => {
    const prompt = await intenticTextOf({
        ...BASE,
        mode: "intentic",
        custom: undefined,
        hostDevices: {
            ids: ["rog"],
            self: "rog",
            slug: "work-abc",
            machines: [
                {
                    id: "rog",
                    environments: [
                        { key: "native", shell: "PowerShell 7", home: "C:\\Users\\radar" },
                        { key: "wsl:archlinux", distro: "archlinux", shell: "/usr/bin/zsh", home: "/home/radarsu" },
                    ],
                },
            ],
        },
    });
    expect(prompt).toContain("`rog` is ONE computer with 2 environments on it");
    expect(prompt).toContain("`native` is the metal (PowerShell 7, home C:\\Users\\radar), where the screen, the GUI and the clipboard live");
    expect(prompt).toContain('`wsl:archlinux` is the WSL distro "archlinux" on it (/usr/bin/zsh, home /home/radarsu)');
    expect(prompt).toContain('`in: "wsl:archlinux"` runs it in that distro');
    expect(prompt).toContain('`in: "windows"` from inside a distro runs PowerShell on the Windows side');
    expect(prompt).toContain(
        "C:\\Users\\radar is /mnt/c/Users/radar from a distro; /home/radarsu is \\\\wsl.localhost\\archlinux\\home\\radarsu from Windows",
    );
    // A machine with one OS install gets no such sentence: every command lands in the only place it could.
    const lone = await intenticTextOf({ ...BASE, mode: "intentic", custom: undefined, hostDevices: { ids: ["ada-laptop"] } });
    expect(lone).not.toContain("ONE computer");
});

// A window too small for a full turn (agent/prompt/window/context-trim.ts decides when) takes this product's own paragraphs
// and, one rung lower, the base they ride on. Neither trim may reach the two things that are not this product's: who
// the turn is acting as, and the owner's standing rules.

const LEAN = { guidance: true, base: false } as const;
const MINIMAL = { guidance: true, base: true } as const;

test("a lean window drops the workspace conventions from the append and keeps everything else", () => {
    const placement = turnPromptPlacement({
        capabilities: CODEX,
        mode: "intentic",
        systemPrompt: "",
        roleNote: ROLE,
        memoryNote: MEMORY,
        trim: LEAN,
    });
    // The same runtime is told the conventions when nothing is trimmed (see the test above); here it is not.
    expect(placement.systemAppend).not.toContain("reference shelf");
    expect(placement.systemAppend).toContain(ROLE);
    expect(placement.systemAppend).toContain(MEMORY);
});

test("a lean window leaves the Claude Code loop its own base", async () => {
    const prompt = await systemPromptOf({ ...BASE, mode: "intentic", custom: undefined, trim: LEAN });

    expect(prompt).toContain(INTENTIC);
    // Every guidance paragraph goes at once, rather than a few of them: half the habits is not half a product, it is
    // a longer prompt that still does not fit.
    expect(prompt).not.toContain("ripgrep");
});

test("the smallest window swaps the base, carrying the role and the owner's rules onto it", async () => {
    const placement = turnPromptPlacement({
        capabilities: CLAUDE,
        mode: "intentic",
        systemPrompt: "",
        roleNote: ROLE,
        memoryNote: MEMORY,
        trim: MINIMAL,
    });

    expect(placement.systemPrompt).toContain("Everything past files and the shell is a shell command");
    expect(placement.systemPrompt).toContain(ROLE);
    expect(placement.systemPrompt).toContain(MEMORY);
    expect(placement.systemPrompt).not.toContain(INTENTIC);
    expect(placement.systemAppend).toBeUndefined();

    // And the adapter sends exactly that, rather than composing the base back underneath it.
    const sent = await systemPromptOf({ ...BASE, mode: "intentic", custom: placement.systemPrompt, trim: MINIMAL });
    expect(sent).toBe(placement.systemPrompt!);
});

// The owner's own words are not this product's to trim: a custom prompt is sent whole at any window.
test("a custom prompt is untouched by the smallest window", () => {
    const placement = turnPromptPlacement({
        capabilities: CLAUDE,
        mode: "custom",
        systemPrompt: CUSTOM,
        memoryNote: MEMORY,
        trim: MINIMAL,
    });

    expect(placement.systemPrompt).toContain(CUSTOM);
    expect(placement.systemPrompt).not.toContain("Keep your context small");
});
