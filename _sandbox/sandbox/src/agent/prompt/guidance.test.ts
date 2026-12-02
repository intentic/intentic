import { readFileSync } from "node:fs";
import { join } from "node:path";
import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { packageRoot } from "@intentic/constants/node";
import {
    CLAUDE_CODE_RUNTIME,
    claudeCodeRuntime,
    GUIDANCE_HEADER,
    type GuidanceFacts,
    guidanceBlock,
    guidanceParagraphs,
    otherRuntime,
    surroundingsText,
} from "./guidance.js";

// The registry as the model reads it: one heading, and the entries a turn's mounts and runtime allow, for every runtime.

const NOTHING_MOUNTED: GuidanceFacts = {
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

const EVERYTHING_MOUNTED: GuidanceFacts = {
    runtime: CLAUDE_CODE_RUNTIME,
    unattended: false,
    browserOutputDir: `${WORKSPACE_ROOT}/${STATE_DIR}/records/artifacts/browser`,
    browserAccounts: true,
    desktop: true,
    diagnostics: true,
    terminal: true,
    hostDevices: {
        ids: ["rog", "omen"],
        self: "rog",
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
    ownBrowsers: { browsers: [{ id: "chrome" }], unlisted: ["brave"] },
};

// The same mounts on a loop that is not Claude Code's: Codex, OpenCode, an ACP agent. The terminal hand-off rides only
// the Claude Code loop's tmux wrapper, so it is the one mount such a turn never has.
const OTHER_MOUNTED: GuidanceFacts = {
    ...EVERYTHING_MOUNTED,
    runtime: otherRuntime("shell"),
    terminal: false,
    uiAsk: true,
    watch: true,
    subagents: true,
};

test("the block opens with its heading, the one anchor the disclosure finds it by", () => {
    for (const facts of [NOTHING_MOUNTED, OTHER_MOUNTED]) {
        expect(guidanceBlock(facts).startsWith(`${GUIDANCE_HEADER}\n\n`)).toBe(true);
    }
});

// The rules a turn cannot work out by looking: the product, the cards, the owner's landing, how a secret is used, and
// what outside text is.
test("the block carries the rules nothing else in the prompt carries", () => {
    const text = guidanceBlock(NOTHING_MOUNTED);
    expect(text).toContain("`intentic` skill");
    expect(text).toContain("AskUserQuestion");
    expect(text).toContain("EnterPlanMode");
    expect(text).toContain("TaskCreate");
    expect(text).toContain("commit only when asked");
    // Claude Code's preset says it; every other loop is told only here (guidance.ts DELIVERABLES).
    expect(text).toContain("A report, audit, analysis, plan or review is your reply, not a file");
    expect(text).toContain("{{secret:name}}");
    // Asking for what the sandbox lacks, on a card, instead of handing the owner setup steps.
    expect(text).toContain("`capabilities request <entry>");
    expect(text).toContain("`secrets ask NAME");
    expect(text).toContain("The answer continues this conversation by itself");
    expect(text).toContain("<untrusted-content");
    expect(text).toContain("`public/`");
    expect(text).toContain("`refs/`");
    expect(text).toContain("mcp__watch__start");
    // One stash serves every checkout, so a pop can bring back another conversation's work (the shinobi-society audit,
    // 2026-11-17); the audit's other facts are the intentic skill's paths reference, not every turn's prompt.
    expect(text).toContain("Leave `git stash` alone");
    expect(text).not.toContain("a restart empties `/tmp`");
});

// The paragraphs a short form once dropped as "the base prompt already says it" are the ones whose absence cost the
// most: without them a turn took 79% more calls to reach the file it edited and 34% more round trips.
test("the batching and context-reuse paragraphs ride every runtime's turn", () => {
    for (const facts of [NOTHING_MOUNTED, OTHER_MOUNTED]) {
        const text = guidanceBlock(facts);
        expect(text).toContain("ORIENTING");
        expect(text).toMatch(/already read this session/i);
    }
});

// Naming tools the turn cannot load would send it hunting.
test("a mounted mechanism is named only on the turns that mounted it", () => {
    const mounted = guidanceBlock(EVERYTHING_MOUNTED);
    const bare = guidanceBlock(NOTHING_MOUNTED);
    for (const name of ["mcp__web__browser", "mcp__browser__", "mcp__diagnostics__", "mcp__terminal__request_help", "`rog`", "`chrome`", "`brave`"]) {
        expect(mounted).toContain(name);
        expect(bare).not.toContain(name);
    }
});

// 2026-10-25: OpenCode turns held three browsers and the owner's computers and were told nothing of them, and two X
// automations asked the owner's Brave for x.com with the sandbox's `x` account signed in.
test("every runtime is told about what it mounted, from the same paragraphs", () => {
    const other = guidanceBlock(OTHER_MOUNTED);
    for (const name of ["mcp__web__browser_navigate", "mcp__browser__browser_navigate", "mcp__accounts__roster", "mcp__diagnostics__errors", "`rog`", "`chrome`", "`brave`"]) {
        expect(other).toContain(name);
    }
    expect(other).toContain("`rog` is ONE computer with 2 environments on it");
    expect(other).toContain("`intentic` skill");
    expect(other).toContain("<untrusted-content");
});

// Only what the runtime genuinely lacks is left out: the Claude Code loop's own tools, and ToolSearch's deferral.
test("a runtime is told nothing that names a tool it does not have, and is given its own instead", () => {
    const other = guidanceBlock(OTHER_MOUNTED);
    for (const name of ["ToolSearch", "AskUserQuestion", "EnterPlanMode", "TaskCreate", "run_in_background", "mcp__terminal__"]) {
        expect(other).not.toContain(name);
    }
    expect(other).toContain("`mcp__ui__ask`");
    expect(other).toContain("`mcp__subagents__wait`");
    expect(other).toContain("`mcp__watch__start`");
});

// A Claude Code turn the CLI runs with every schema loaded has no ToolSearch: 35 turns called it anyway in the ten days
// to 2026-10-26, because the prompt said to. Its own tools (the checklist, the question card) are still named.
test("a Claude Code turn without deferred schemas is never sent to ToolSearch, and still keeps its checklist", () => {
    const loaded = guidanceBlock({ ...EVERYTHING_MOUNTED, runtime: claudeCodeRuntime(false) });
    expect(loaded).not.toContain("ToolSearch");
    expect(loaded).toContain("(TaskCreate, TaskUpdate, TaskList)");
    const deferred = guidanceBlock(EVERYTHING_MOUNTED);
    expect(deferred).toContain("load them with ToolSearch first: `select:TaskCreate,TaskUpdate,TaskList`");
});

// "The `wait` tool" sent turns to ToolSearch for `select:wait`; the tool is named as the tool list spells it.
test("the waiting paragraph names the wait and keep tools in full on every runtime", () => {
    for (const facts of [EVERYTHING_MOUNTED, OTHER_MOUNTED]) {
        const text = guidanceBlock(facts);
        expect(text).toContain("`mcp__subagents__wait`");
        expect(text).not.toContain("the `wait` tool");
    }
    expect(guidanceBlock(EVERYTHING_MOUNTED)).toContain("`mcp__subagents__keep`");
    expect(guidanceBlock(EVERYTHING_MOUNTED)).toContain("`mcp__subagents__stop`");
});

// 2026-11-02: Codex and OpenCode turns were told to wait on a background command they had no id for, and guessed 87
// targets. A loop whose long commands come back as jobs is told how; one whose do not is not told they do.
test("a long command is said to come back as a job only on a loop that files it as one", () => {
    const filing = guidanceBlock({ ...OTHER_MOUNTED, runtime: otherRuntime("shell", undefined, true) });
    expect(filing).toContain("keeps running as a background job, and its result names the job's id: wait on it with `mcp__subagents__wait` (target that id)");
    expect(filing).toContain("end it early with `mcp__subagents__stop`");
    const plain = guidanceBlock(OTHER_MOUNTED);
    expect(plain).toContain("A subagent you started is waited on with `mcp__subagents__wait`, never by re-reading its log on a timer.");
    expect(plain).not.toContain("background command");
});

test("an MCP tool is spelled as this runtime's tool list spells it", () => {
    const opencode = guidanceBlock({ ...OTHER_MOUNTED, runtime: otherRuntime("shell", "intentic_ab12cd34_") });
    expect(opencode).toContain("`intentic_ab12cd34_browser_browser_navigate`");
    expect(opencode).toContain("`intentic_ab12cd34_accounts_roster`");
    expect(opencode).not.toContain("mcp__browser__browser_navigate");
});

// A turn holding a site's account has two wrong doors beside the right one.
test("the browsers are told apart, and a site with a sandbox account goes to that account alone", () => {
    for (const facts of [EVERYTHING_MOUNTED, OTHER_MOUNTED]) {
        const text = guidanceBlock(facts);
        expect(text).toContain("That browser holds no identity");
        expect(text).toContain("ALWAYS driven there");
        expect(text).toContain("login wall that says nothing about the account");
        expect(text).toContain("It is NOT for a site the sandbox holds its own signed-in account on");
    }
    // A role without the browser shelf has only the accounts' server, and is not told of a `web` it lacks.
    const accountsOnly = guidanceBlock({ ...OTHER_MOUNTED, anonymousBrowser: false });
    expect(accountsOnly).not.toContain("mcp__web__");
    expect(accountsOnly).toContain("mcp__browser__browser_navigate");
});

// An Electron app on the sandbox's desktop is driven by ref through `web`'s own tools (browser/tools/apps/app-attach.ts),
// which a turn without `web` lacks.
test("an app built on Chromium is attached to through the web tools, said only where they are mounted", () => {
    expect(guidanceBlock(EVERYTHING_MOUNTED)).toContain("`--remote-debugging-port=9222`");
    expect(guidanceBlock(EVERYTHING_MOUNTED)).toContain("`mcp__web__browser_connect` with that port");
    expect(guidanceBlock({ ...EVERYTHING_MOUNTED, anonymousBrowser: false })).not.toContain("browser_connect");
    expect(guidanceBlock(NOTHING_MOUNTED)).not.toContain("browser_connect");
});

// Its cards wait for the owner rather than being refused, so an unattended turn keeps the ask guidance and is told that
// nobody is watching right now.
test("an unattended turn is told its cards wait for the owner, and keeps the ask guidance", () => {
    const unwatched = guidanceBlock({ ...NOTHING_MOUNTED, unattended: true });
    expect(unwatched).toContain("AskUserQuestion");
    expect(unwatched).toContain("Nobody is watching this turn right now");
    expect(guidanceBlock(NOTHING_MOUNTED)).not.toContain("Nobody is watching this turn right now");
    expect(guidanceBlock({ ...OTHER_MOUNTED, unattended: true })).toContain("Nobody is watching this turn right now");
});

test("a many-sided machine is described as one computer with its sides", () => {
    const text = guidanceBlock(EVERYTHING_MOUNTED);
    expect(text).toContain("The one running this sandbox is `rog`.");
    expect(text).toContain("`rog` is ONE computer with 2 environments on it");
});

// 2026-11-22, shinobi-society: two computers set up alike were each described in full, word for word but for the name,
// and a distro whose record lacked its name was called "the metal".
test("computers set up alike are described once together, and what `in` does is said once for all", () => {
    const rog = EVERYTHING_MOUNTED.hostDevices?.machines?.[0];
    if (rog === undefined) {
        throw new Error("the fixture names rog");
    }
    const machines = [
        rog,
        { ...rog, id: "omen" },
        { id: "z440", environments: [...rog.environments, { key: "wsl:itest-arch", shell: "/bin/sh", home: "/root" }] },
    ];
    const text = guidanceBlock({ ...EVERYTHING_MOUNTED, hostDevices: { ids: ["rog", "omen", "z440"], self: "rog", machines } });
    expect(text).toContain("`rog` and `omen` are each ONE computer with 2 environments on it");
    expect(text).toContain("`z440` is ONE computer with 3 environments on it");
    expect(text).toContain('`wsl:itest-arch` is the WSL distro "itest-arch" on it (/bin/sh, home /root)');
    expect(text.split("`in` picks the side")).toHaveLength(2);
    expect(text.split("One Docker engine serves")).toHaveLength(2);
});

// The product's own guide is one file, named for every runtime: the Claude Code loop loads it as a skill, the rest read it.
test("every runtime is pointed at the product guide's file", () => {
    for (const facts of [NOTHING_MOUNTED, OTHER_MOUNTED]) {
        expect(guidanceBlock(facts)).toContain("`/root/.claude/skills/intentic/SKILL.md`");
    }
});

// A loop that leaves a reference as text (ACP) would write one into a command and send the literal.
test("only a runtime whose shell resolves a secret reference is told to write one", () => {
    expect(guidanceBlock(OTHER_MOUNTED)).toContain("{{secret:name}}");
    expect(guidanceBlock({ ...OTHER_MOUNTED, runtime: otherRuntime("none") })).not.toContain("{{secret:");
});


// 2026-11-19, the shinobi-society audit: a preference restated in six conversations, rules that died with the reply they
// were said in. Every runtime is told how to keep one, and never to write it into the file unasked.
test("every runtime is told to keep a lasting rule through an approved proposal, not by editing AGENTS.md", () => {
    for (const facts of [NOTHING_MOUNTED, OTHER_MOUNTED]) {
        const text = guidanceBlock(facts);
        expect(text).toContain('`instructions propose --text "…" --why "…"`');
        expect(text).toContain("Only for words the owner said: not for an instruction about the task at hand, and not for a convention you worked out yourself");
        expect(text).toContain("do not write the rule into an AGENTS.md yourself");
    }
});

// Off, every turn reads as it did before the go-ahead existed; on (Comfort's `agents.questions`, or a conversation's own
// answer), every runtime is told in the same words, with the plan-mode sentence only where the loop has plan mode.
test("only a turn planned with the owner's go-ahead is told to proceed without asking", () => {
    expect(guidanceBlock(NOTHING_MOUNTED)).not.toContain("proceed without asking");
    expect(guidanceBlock({ ...NOTHING_MOUNTED, proceed: false })).not.toContain("proceed without asking");
    const claude = guidanceBlock({ ...NOTHING_MOUNTED, proceed: true });
    expect(claude).toContain("The owner has asked agents here to proceed without asking");
    expect(claude).toContain("Do not enter plan mode to have a plan approved first.");
    expect(claude).toContain("Subagents you spawn are told the same");
    const other = guidanceBlock({ ...OTHER_MOUNTED, proceed: true });
    expect(other).toContain("End your final message with what you decided for them");
    expect(other).not.toContain("plan mode");
    expect(guidanceBlock({ ...OTHER_MOUNTED, proceed: true, subagents: false })).not.toContain("Subagents you spawn");
});

// The guardrail posture the turn was planned under, named in the same words on every runtime; a turn that read none
// (a fixture, an unreadable document) is told nothing about it rather than a guess.
test("the posture in force is named with what a queued call means and who changes it", () => {
    expect(guidanceBlock(NOTHING_MOUNTED)).not.toContain("guardrails are on");
    for (const facts of [NOTHING_MOUNTED, OTHER_MOUNTED]) {
        const comfort = guidanceBlock({ ...facts, posture: "comfort" });
        expect(comfort).toContain("This sandbox's guardrails are on Comfort: nothing here waits for a person");
        expect(comfort).toContain("propose only what you mean");
        expect(comfort).toContain(
            "A call answered as queued for the owner did not run: it waits for them as a need, so carry on with other work or end your turn, and never route around it.",
        );
        expect(comfort).toContain("this conversation is woken to make exactly the same call again, which then runs once.");
        expect(comfort).toContain("Only the owner changes the guardrails, on Sandbox ▸ Guardrails; `guardrails` prints them.");
        const secure = guidanceBlock({ ...facts, posture: "secure" });
        expect(secure).toContain("This sandbox's guardrails are on Secure: what a gate would ask about waits for the owner on a card.");
        expect(secure).not.toContain("propose only what you mean");
        expect(secure).toContain("Only the owner changes the guardrails");
    }
    // Words about the posture, never about a narrow switch the owner no longer has.
    expect(guidanceBlock({ ...EVERYTHING_MOUNTED, posture: "comfort" })).not.toMatch(/runUnasked|Run commands without asking|host mode/);
});

// A SPAWNED CHILD: its parent briefed the task and reads its report, and no person reads along.

const idsOf = (facts: GuidanceFacts): string[] => guidanceParagraphs(facts).map(({ id }) => id);
const textsOf = (facts: GuidanceFacts): ReadonlyMap<string, string> => new Map(guidanceParagraphs(facts).map(({ id, text }) => [id, text]));

// Everything a turn can hold at once, unattended and with the page tools, so every gated entry would otherwise apply.
const TOP_LEVEL: GuidanceFacts = { ...EVERYTHING_MOUNTED, unattended: true, pages: true, proceed: true };

// What only a person at the composer can be the subject of: a card they answer, the note that nobody is at it, whose
// sandbox their message belongs in, and a rule they state.
const PERSON_FACING = ["interactive", "unwatched", "redirect", "remember"];

test("a spawned child's guidance omits exactly the entries written for a person, and tells it its questions go to its parent", () => {
    for (const top of [TOP_LEVEL, { ...OTHER_MOUNTED, unattended: true, pages: true }]) {
        const child = { ...top, spawned: true };
        expect(idsOf(top).filter((id) => !idsOf(child).includes(id))).toEqual(PERSON_FACING);
        expect(idsOf(child).filter((id) => !idsOf(top).includes(id))).toEqual(["parent-ask"]);
        // Every entry both hold reads the same: the work itself is told to a child as to anyone.
        const topTexts = textsOf(top);
        for (const [id, text] of textsOf(child)) {
            if (id !== "parent-ask") {
                expect(topTexts.get(id)).toBe(text);
            }
        }
    }
    const claude = guidanceBlock({ ...TOP_LEVEL, spawned: true });
    expect(claude).toContain("The conversation that spawned you briefed this task and reads your final report");
    expect(claude).toContain("ask it with the AskUserQuestion tool only what is genuinely its call");
    // A child's plan would wait for the owner's approval, not its parent's (child-gates.ts unanswerableWhy).
    expect(claude).toContain("Do not enter plan mode: a plan's approval waits for the owner, not your parent.");
    for (const gone of ["clickable card in the chat", "Nobody is watching this turn right now", "agents redirect", "instructions propose"]) {
        expect(claude).not.toContain(gone);
    }
    // What makes the work good stays: search, batching, context reuse, deliverables, the stash, walks, outside content,
    // secrets and waiting.
    for (const kept of [
        "Search code with `rg`",
        "ORIENTING",
        "already read this session",
        "Only what the task asks for goes into a repository",
        "Leave `git stash` alone",
        "Never walk the filesystem",
        "<untrusted-content",
        "Stored secrets show as",
        "Never wait with `sleep N`",
    ]) {
        expect(claude).toContain(kept);
    }
    const other = guidanceBlock({ ...OTHER_MOUNTED, spawned: true });
    expect(other).toContain("ask it with `mcp__ui__ask` only what is genuinely its call.");
    expect(other).not.toContain("plan mode");
});

// The child profile is a fact a turn carries, never a default: a turn nobody spawned reads the block it always did.
test("a top-level turn's guidance is the same with the child fact false or absent", () => {
    for (const facts of [NOTHING_MOUNTED, TOP_LEVEL, OTHER_MOUNTED]) {
        expect(guidanceBlock({ ...facts, spawned: false })).toBe(guidanceBlock(facts));
    }
    expect(idsOf(TOP_LEVEL)).toEqual(expect.arrayContaining(PERSON_FACING));
    expect(idsOf(TOP_LEVEL)).not.toContain("parent-ask");
});

// Under a stable prompt "nobody is watching" rides the message (surroundings.ts); a child's says nothing of it.
test("a spawned child's message carries no note that nobody is watching", () => {
    const base = { runtime: CLAUDE_CODE_RUNTIME, unattended: true, hostDevices: undefined, ownBrowsers: undefined } as const;
    expect(surroundingsText(base)).toContain("Nobody is watching this turn right now");
    expect(surroundingsText({ ...base, spawned: true })).toBeUndefined();
});

// THE ON-DEMAND ARM: a rarely needed capability in one line pointing at the intentic skill's reference.

const MOVED = new Set(["browser", "desktop", "app-attach", "diagnostics", "terminal"]);
const SKILL = "/root/.claude/skills/intentic";

test("the on-demand arm tells each rarely needed capability in one line, and leaves every other entry as it was", () => {
    for (const control of [EVERYTHING_MOUNTED, OTHER_MOUNTED, { ...EVERYTHING_MOUNTED, spawned: true }]) {
        const arm = { ...control, onDemand: true };
        expect(idsOf(arm)).toEqual(idsOf(control));
        const controlTexts = textsOf(control);
        for (const [id, text] of textsOf(arm)) {
            if (MOVED.has(id)) {
                expect(text.length).toBeLessThan(controlTexts.get(id)?.length ?? 0);
                expect(text).toContain(`\`${SKILL}/references/`);
            } else {
                expect(controlTexts.get(id)).toBe(text);
            }
        }
        expect(guidanceBlock({ ...control, onDemand: false })).toBe(guidanceBlock(control));
    }
});

test("each pointer says the capability is there, how to load its tools and where its paragraph is", () => {
    const arm = guidanceBlock({ ...EVERYTHING_MOUNTED, onDemand: true });
    expect(arm).toContain(
        "You have a real browser, `web` (`mcp__web__browser_navigate` and the rest; ToolSearch `+browser`), and the `browser` server, whose tools " +
            "take an `account` to act as one of this sandbox's signed-in accounts (`mcp__accounts__roster` names them; ToolSearch `+mcp__browser__`). " +
            `Read \`${SKILL}/references/sandbox-tools.md\` before using either.`,
    );
    expect(arm).toContain("An Electron or other Chromium app is driven by ref through `mcp__web__browser_connect`");
    expect(arm).toContain(
        "This sandbox has a desktop of its own, a 1280×800 virtual screen for programs with a window (`mcp__desktop__screenshot` and the rest; ToolSearch `+mcp__desktop__`).",
    );
    expect(arm).toContain(`the \`diagnostics\` tools (ToolSearch \`+diagnostics\`), with \`${SKILL}/references/diagnostics.md\` for which answers what.`);
    expect(arm).toContain("goes to the owner with `mcp__terminal__request_help` (ToolSearch `+terminal`)");
    // The paragraphs themselves are gone from the block.
    for (const whole of ["Changes section", "`--remote-debugging-port=9222`", "`ui_elements` lists them", "is memory, OOM kills", "`</dev/tty`", "login wall"]) {
        expect(guidanceBlock(EVERYTHING_MOUNTED)).toContain(whole);
        expect(arm).not.toContain(whole);
    }
    // One browser, said as one: the accounts' server alone, or `web` alone.
    expect(guidanceBlock({ ...EVERYTHING_MOUNTED, onDemand: true, anonymousBrowser: false })).toContain("You have the `browser` server, whose tools take an `account`");
    expect(guidanceBlock({ ...EVERYTHING_MOUNTED, onDemand: true, browserAccounts: false })).toContain("ToolSearch `+browser`). Read");
    // A loop with every tool loaded is sent to no ToolSearch.
    expect(guidanceBlock({ ...EVERYTHING_MOUNTED, onDemand: true, runtime: claudeCodeRuntime(false) })).not.toContain("ToolSearch");
});

// The arm drops the paragraphs only because the skill holds them: every fact each one states is in the reference it
// points at, read here from the files the image bakes in (Dockerfile: seed-skills).
const referenceText = (file: string): string => readFileSync(join(packageRoot(import.meta.url), "seed-skills", "intentic", "references", file), "utf8");

test("the references the arm points at hold every fact of the paragraphs it moved", () => {
    const tools = referenceText("sandbox-tools.md");
    for (const fact of [
        "`web`**, a real browser that holds no identity",
        "Use it for pages that need JavaScript and to LOOK at web UI you changed.",
        "`mcp__browser__browser_navigate` and the rest take an `account`",
        "`+accounts`",
        "ALWAYS driven there",
        "login wall that says nothing about the account",
        "`mcp__accounts__request_help`",
        "answers with a Changes section",
        '`query` finds text anywhere in it,\n  `mode: "full"` returns everything',
        "fails at once naming the cover",
        `\`${WORKSPACE_ROOT}/${STATE_DIR}/records/artifacts/browser\``,
        "`browser_evaluate` waits as long as the page does",
        "`browser_mouse_click_xy`",
        "`annotate: true`",
        "`--remote-debugging-port=9222`",
        "`--no-sandbox`",
        "`mcp__web__browser_disconnect`",
        "only a port\non this sandbox's loopback is accepted",
        "1280×800 virtual screen",
        "the `DISPLAY` a\nscreenshot names",
        "While the owner drives it your input is refused",
        "`ui_elements` lists them, `ui_act` or `input` with `element` acts on one, and\n`marks: true`",
        "`mcp__terminal__request_help`",
        "`</dev/tty`",
    ]) {
        expect(tools).toContain(fact);
    }
    const diagnostics = referenceText("diagnostics.md");
    for (const fact of ['`source: "browser"`', "mcp__diagnostics__turns", "mcp__diagnostics__slow", "mcp__diagnostics__resources", "newest first", "cannot write"]) {
        expect(diagnostics).toContain(fact);
    }
});
