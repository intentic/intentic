import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HISTORY_ROOT, STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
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
// most: without them a turn took 79% more calls to reach the file it edited and 34% more round trips. The lean form
// (below) drops them again, only where nobody reads along on a frontier model, which its experiment measures.
test("the batching and context-reuse paragraphs ride every runtime's full block", () => {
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


// 2026-12-04: how to keep a rule the owner states rides the message whose words read like one (remember-note.ts), not
// every turn's block.
test("no runtime's block carries the paragraph about keeping a lasting rule", () => {
    for (const facts of [NOTHING_MOUNTED, OTHER_MOUNTED, { ...EVERYTHING_MOUNTED, proceed: true, posture: "comfort" as const }]) {
        expect(guidanceBlock(facts)).not.toContain("instructions propose --text");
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
        // The rest of what a queued call means is the queued answer's own (guard/queue/queued-words.ts).
        expect(comfort).toContain("A call answered as queued did not run: its answer says what happens next, and only the owner changes the guardrails.");
        const secure = guidanceBlock({ ...facts, posture: "secure" });
        expect(secure).toContain("This sandbox's guardrails are on Secure: what a gate would ask about waits for the owner on a card.");
        expect(secure).not.toContain("propose only what you mean");
        expect(secure).toContain("only the owner changes the guardrails");
    }
    // Words about the posture, never about a narrow switch the owner no longer has.
    expect(guidanceBlock({ ...EVERYTHING_MOUNTED, posture: "comfort" })).not.toMatch(/runUnasked|Run commands without asking|host mode/);
});

// A SPAWNED CHILD: its parent briefed the task and reads its report, and no person reads along.

const idsOf = (facts: GuidanceFacts): string[] => guidanceParagraphs(facts).map(({ id }) => id);
const textsOf = (facts: GuidanceFacts): ReadonlyMap<string, string> => new Map(guidanceParagraphs(facts).map(({ id, text }) => [id, text]));

// Hands-off (settings `mode`): the sandbox lands, versions and backs up finished work itself, for people who never commit
// or push. Every runtime reads the same paragraph in place of "commit only when asked"; a hands-on turn reads that line,
// as every turn did before the mode. A boundary, so the lean form says it word for word (LEAN_CONTROLS holds a hands-off
// turn).
test("a hands-off sandbox's turn is told its work ships by itself and never to commit or push; a hands-on one is told to leave landing to the owner", () => {
    for (const facts of [NOTHING_MOUNTED, OTHER_MOUNTED]) {
        for (const handsOn of [facts, { ...facts, handsOff: false }]) {
            const text = guidanceBlock(handsOn);
            expect(text).toContain("The owner lands uncommitted work; commit only when asked.");
            expect(text).not.toContain("hands-off");
            expect(text).not.toContain("`backup status`");
        }
        const handsOff = guidanceBlock({ ...facts, handsOff: true });
        expect(handsOff).not.toContain("commit only when asked");
        expect(handsOff).toContain("This sandbox runs hands-off: when your turn ends cleanly, your work is accepted, saved as a version and backed up to its remote by itself.");
        expect(handsOff).toContain("Never commit or push yourself, even when asked to push, publish or save: say it happens as your turn ends.");
        expect(handsOff).toContain("Only a turn handed a backup problem to fix works on the remote itself.");
        expect(handsOff).toContain("`backup status` says whether everything is backed up and what stopped it; `backup now` sends what is saved");
        // In the one place the landing line stood, so the block's order and every other paragraph are unchanged.
        expect(idsOf({ ...facts, handsOff: true })).toEqual(idsOf(facts));
        // Stable: the mode is the sandbox's, not who is watching, so it stays in the system block.
        expect(guidanceBlock({ ...facts, handsOff: true }, true)).toContain("This sandbox runs hands-off");
    }
});

// Everything a turn can hold at once, unattended and with the page tools, so every gated entry would otherwise apply.
const TOP_LEVEL: GuidanceFacts = { ...EVERYTHING_MOUNTED, unattended: true, pages: true, proceed: true };

// The one entry a spawned child is not told: nobody is at the composer, which is its parent's card to answer. Volatile,
// so under a stable prompt it rides the message and never the block.
const PERSON_FACING = new Set(["unwatched"]);

// 2026-12-03: a child's block swapped the paragraphs written for a person (the question card, whose sandbox a message
// belongs in, a rule the owner states) for one saying its parent answers, so no child could read the system prompt its
// parent had cached. They stay now, and its brief's note says who they mean (child-preamble.ts answersLine).
test("a spawned child's stable guidance is its parent's word for word, and only 'nobody is watching' leaves the full block", () => {
    for (const top of [TOP_LEVEL, { ...OTHER_MOUNTED, unattended: true, pages: true }, NOTHING_MOUNTED]) {
        const child = { ...top, spawned: true };
        expect(guidanceBlock(child, true)).toBe(guidanceBlock(top, true));
        expect(idsOf(child)).toEqual(idsOf(top).filter((id) => !PERSON_FACING.has(id)));
        const topTexts = textsOf(top);
        for (const [id, text] of textsOf(child)) {
            expect(topTexts.get(id)).toBe(text);
        }
    }
    const claude = guidanceBlock({ ...TOP_LEVEL, spawned: true }, true);
    for (const kept of ["clickable card in the chat", "agents redirect", "Search code with `rg`", "Never wait with `sleep N`"]) {
        expect(claude).toContain(kept);
    }
    expect(claude).not.toContain("The conversation that spawned you");
});

// The child profile is a fact a turn carries, never a default: a turn nobody spawned reads the block it always did.
test("a top-level turn's guidance is the same with the child fact false or absent", () => {
    for (const facts of [NOTHING_MOUNTED, TOP_LEVEL, OTHER_MOUNTED]) {
        expect(guidanceBlock({ ...facts, spawned: false })).toBe(guidanceBlock(facts));
    }
    expect(idsOf(TOP_LEVEL)).toEqual(expect.arrayContaining(["interactive", "unwatched", "redirect"]));
});

// Under a stable prompt "nobody is watching" rides the message (surroundings.ts); a child's says nothing of it.
test("a spawned child's message carries no note that nobody is watching", () => {
    const base = { runtime: CLAUDE_CODE_RUNTIME, unattended: true, hostDevices: undefined, ownBrowsers: undefined } as const;
    expect(surroundingsText(base)).toContain("Nobody is watching this turn right now");
    expect(surroundingsText({ ...base, spawned: true })).toBeUndefined();
});

// THE ON-DEMAND ARM: a rarely needed capability in one line pointing at the intentic skill's reference.

const MOVED = new Set(["browser", "desktop", "app-attach", "diagnostics", "terminal", "devices", "own-browser", "audio", "camera"]);
const SKILL = "/root/.claude/skills/intentic";

test("the on-demand arm tells each rarely needed capability in one line, and leaves every other entry as it was", () => {
    for (const control of [EVERYTHING_MOUNTED, OTHER_MOUNTED, { ...EVERYTHING_MOUNTED, spawned: true }, { ...EVERYTHING_MOUNTED, audio: true, camera: true }]) {
        const arm = { ...control, onDemand: true };
        // The terminal hand-off leaves the arm's block whole: the shell's answer names it when a command waits at a prompt.
        expect(idsOf(arm)).toEqual(idsOf(control).filter((id) => id !== "terminal"));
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
            "A site one of those accounts is on is ALWAYS driven there: in `web` it shows a login wall that says nothing about the account. " +
            `Read \`${SKILL}/references/sandbox-tools.md\` before using either.`,
    );
    expect(arm).toContain("An Electron or other Chromium app is driven by ref through `mcp__web__browser_connect`");
    expect(arm).toContain(
        "This sandbox has a desktop of its own, a 1280×800 virtual screen for programs with a window (`mcp__desktop__screenshot` and the rest; ToolSearch `+mcp__desktop__`).",
    );
    expect(arm).toContain(`the \`diagnostics\` tools (ToolSearch \`+diagnostics\`), with \`${SKILL}/references/diagnostics.md\` for which answers what.`);
    expect(arm).not.toContain("mcp__terminal__request_help");
    // The paragraphs themselves are gone from the block.
    for (const whole of ["Changes section", "`--remote-debugging-port=9222`", "`ui_elements` lists them", "is memory, OOM kills", "`</dev/tty`", "`devices copy <from> <to>`", "ONE computer", "shut laptop"]) {
        expect(guidanceBlock(EVERYTHING_MOUNTED)).toContain(whole);
        expect(arm).not.toContain(whole);
    }
    // One browser, said as one: the accounts' server alone, or `web` alone.
    expect(guidanceBlock({ ...EVERYTHING_MOUNTED, onDemand: true, anonymousBrowser: false })).toContain("You have the `browser` server, whose tools take an `account`");
    expect(guidanceBlock({ ...EVERYTHING_MOUNTED, onDemand: true, browserAccounts: false })).toContain("ToolSearch `+browser`). Read");
    expect(arm).toContain(
        "The owner's own computers `rog` and `omen` are connected to this turn (this sandbox runs on `rog`). When something has to happen on one, DO IT",
    );
    expect(arm).toContain("their `mcp__devices__`… tools each take `device` (ToolSearch `+mcp__devices__`).");
    const loader = { ...EVERYTHING_MOUNTED, onDemand: true, hostDevices: { ...EVERYTHING_MOUNTED.hostDevices, ids: ["rog"], onDemand: true } };
    expect(guidanceBlock(loader)).toContain("call `mcp__reach__devices` first, which loads their tools and says each computer's environments.");
    expect(arm).toContain("ends your turn mid-sentence, so get a yes first");
    expect(arm).toContain("The owner's OWN browser is connected: `chrome` (`mcp__chrome__` tools; ToolSearch `+mcp__chrome__`).");
    expect(arm).toContain("never for a site this sandbox holds an account on (`mcp__accounts__roster` lists them)");
    const lent = guidanceBlock({ ...EVERYTHING_MOUNTED, audio: true, camera: true, onDemand: true });
    expect(lent).toContain('the `audio` tools transcribe a source; ToolSearch `+audio`, and `host-audio` records one. The computer shows "listening": never listen or record unasked');
    expect(lent).toContain("the `camera` tools take snapshots and watch; ToolSearch `+camera`, and `host-camera` records video. Its light comes on: never look");
    for (const whole of ["parecord", "cv2.VideoCapture"]) {
        expect(guidanceBlock({ ...EVERYTHING_MOUNTED, audio: true, camera: true })).toContain(whole);
        expect(lent).not.toContain(whole);
    }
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
    for (const fact of [
        "`mcp__reach__devices`",
        "DO IT and report what came back",
        "`devices copy <from> <to>`",
        "never `docker cp`",
        "`devices exec <device> -- <command>`",
        "`gpu-run --on <device>`",
        "`inspect_sandbox`",
        "`host-capabilities --all`",
        "ONE computer with several environments",
        '`in: "windows"`',
        "One Docker engine serves every environment of a computer",
        "ends your own turn\nmid-sentence",
        "`capabilities request <device> --set <switch>=on",
        "passkey, a page a datacentre IP cannot load",
        "asking this browser for it is refused",
        "that is a shut laptop",
        "`host-audio record <device>:output -o out.wav`",
        "`parecord -d <device>.mic`",
        "never through `gpu-run`",
        "never start listening or recording\nunasked",
        "`hearMic`",
        "`host-camera serve <device>:default --port 8090`",
        "set back any control you changed",
        "--set seeCamera=on",
    ]) {
        expect(tools).toContain(fact);
    }
    const diagnostics = referenceText("diagnostics.md");
    for (const fact of ['`source: "browser"`', "mcp__diagnostics__turns", "mcp__diagnostics__slow", "mcp__diagnostics__resources", "newest first", "cannot write"]) {
        expect(diagnostics).toContain(fact);
    }
});

/* THE LEAN FORM (decide/experiments.ts guidanceLean): on a turn nobody reads along whose model is frontier tier, the
   block keeps what is here and where, what each tool is for, every boundary and the owner's own settings, and leaves out
   the advice on how to work (FreeHand's principle, guidance.ts). */

// An unattended turn holding everything the owner can lend, so every entry the lean form touches applies.
const UNWATCHED_ALL: GuidanceFacts = {
    ...EVERYTHING_MOUNTED,
    unattended: true,
    pages: true,
    proceed: true,
    posture: "comfort",
    audio: true,
    camera: true,
    ownPhones: { phones: [{ id: "pixel" }], unlisted: ["iphone"] },
    fleetPressure: { roomy: ["omen"] },
};
const LEAN_CONTROLS: readonly GuidanceFacts[] = [
    UNWATCHED_ALL,
    { ...UNWATCHED_ALL, spawned: true },
    { ...UNWATCHED_ALL, onDemand: true },
    { ...UNWATCHED_ALL, night: { questions: "defer", until: "07:00" } },
    { ...UNWATCHED_ALL, runtime: claudeCodeRuntime(false) },
    { ...UNWATCHED_ALL, handsOff: true },
    { ...OTHER_MOUNTED, unattended: true, pages: true, proceed: true, fleetPressure: { roomy: ["omen"] } },
    { ...OTHER_MOUNTED, runtime: otherRuntime("shell", undefined, true), unattended: true },
];
const leanOf = (facts: GuidanceFacts): GuidanceFacts => ({ ...facts, lean: true });

// The entries that only prescribe how to work.
const LEAN_DROPPED = new Set(["interactive", "pages", "checklist"]);

// What each dropped or rewritten prescription says, none of which a lean block may carry.
const PRESCRIPTIONS = [
    "AskUserQuestion",
    "EnterPlanMode",
    "without waiting to be asked",
    "TaskCreate",
    "ONE response",
    "already read this session",
    "Never wait with `sleep N`",
    "never `grep -r`",
    "cite file and page",
    "Never walk",
    "read it first",
    "ask rather than direct",
    "instead of working around it",
    "instead of describing setup",
    "never poll",
    "Decide what you can yourself",
    "so start work that builds or tests",
    "DO IT",
    "Reach for it BEFORE",
    "before re-instrumenting",
    "click by ref",
    "clear that first",
    "its own deadline",
    "so wait and look again",
    "rather than writing the command out",
    `Read \`${SKILL}`,
];

test("the lean form drops each entry that prescribes how to work, and no prescription survives in what it keeps", () => {
    for (const control of LEAN_CONTROLS) {
        const lean = leanOf(control);
        expect(idsOf(lean)).toEqual(idsOf(control).filter((id) => !LEAN_DROPPED.has(id)));
        for (const stable of [false, true]) {
            const block = guidanceBlock(lean, stable);
            expect(block.length).toBeLessThan(guidanceBlock(control, stable).length);
            for (const prescription of PRESCRIPTIONS) {
                expect({ prescription, found: block.includes(prescription) }).toEqual({ prescription, found: false });
            }
        }
        for (const prescription of PRESCRIPTIONS) {
            expect(surroundingsText(lean) ?? "").not.toContain(prescription);
        }
    }
});

test("the lean form keeps the facts: what is here and where, what each tool is for, and how to ask for more", () => {
    const block = guidanceBlock(leanOf(UNWATCHED_ALL));
    for (const fact of [
        "You run inside Intentic",
        `\`${SKILL}/SKILL.md\``,
        "Any AGENTS.md from the workspace root down to where this turn started is the owner's instruction to you",
        "Nobody is watching this turn right now",
        "waits on its card until the owner answers",
        "`mcp__subagents__wait`",
        "`mcp__subagents__stop`",
        "`mcp__watch__start`",
        "`mcp__subagents__keep`",
        "reclaimed when the conversation stops",
        "`refs/` is a reference shelf, NOT part of the project",
        "`git clone --filter=blob:none`",
        "`$RIPGREP_CONFIG_PATH`",
        `\`${HISTORY_ROOT}/worktrees\` holds every conversation's checkout`,
        "/<name>/SKILL.md`; this workspace's own are links into",
        "`agents show <handle>`",
        "`agents redirect <sandbox>`",
        '`capabilities request <entry> --why "…"`',
        "`environment install <package>`",
        "the answer continues this conversation by itself",
        "Screenshots land in",
        "`browser_mouse_click_xy`",
        "desktop of its own",
        "`ui_elements` lists a window's controls",
        "`--remote-debugging-port=9222`",
        "`mcp__diagnostics__errors`",
        "`mcp__terminal__request_help`",
        "`</dev/tty`",
        "`devices copy <from> <to>`",
        "ONE computer",
        "This sandbox is full right now",
        "`remote-run",
    ]) {
        expect(block).toContain(fact);
    }
});

// Safety and permission boundaries and what the owner configured are said word for word in both forms.
const LEAN_WHOLE = ["public", "landing", "deliverables", "underfoot", "secrets", "guardrails", "outside", "proceed", "night", "app-attach", "unlisted-browser", "own-phone", "unlisted-phone"];

test("every boundary and every setting of the owner's reads word for word in the lean form", () => {
    for (const control of LEAN_CONTROLS) {
        const full = textsOf(control);
        const lean = textsOf(leanOf(control));
        for (const id of LEAN_WHOLE.filter((each) => full.has(each))) {
            expect({ id, text: lean.get(id) }).toEqual({ id, text: full.get(id) });
        }
    }
    // The capabilities' boundaries survive their rewrite.
    const lean = guidanceBlock(leanOf(UNWATCHED_ALL));
    for (const boundary of [
        "A site one of those accounts is on is ALWAYS driven there",
        "Two limits ride with it: anything that restarts, updates, rebuilds or removes THIS sandbox ends your own turn mid-sentence, so say so and get a yes first",
        "never routed around",
        "never `docker cp`",
        "asking this browser for it is refused",
        "never start listening or recording unasked",
        "never look, record or watch unasked",
    ]) {
        expect(lean).toContain(boundary);
    }
    const pointers = guidanceBlock(leanOf({ ...UNWATCHED_ALL, onDemand: true }));
    expect(pointers).toContain("ends your turn mid-sentence, so get a yes first.");
    expect(pointers).toContain("never listen or record unasked");
    expect(pointers).toContain(`\`${SKILL}/references/sandbox-tools.md\` documents both.`);
});

// A turn the lean arm does not reach composes the block it always did: the form reads `lean: true` and nothing else.
test("a block without the lean fact, or with it false, is byte for byte the full one", () => {
    for (const facts of [NOTHING_MOUNTED, EVERYTHING_MOUNTED, OTHER_MOUNTED, TOP_LEVEL, ...LEAN_CONTROLS]) {
        for (const stable of [false, true]) {
            expect(guidanceBlock({ ...facts, lean: false }, stable)).toBe(guidanceBlock(facts, stable));
        }
        expect(surroundingsText({ ...facts, lean: false })).toBe(surroundingsText(facts));
    }
});
