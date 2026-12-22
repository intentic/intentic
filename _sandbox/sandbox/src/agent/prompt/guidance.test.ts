import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import {
    CLAUDE_CODE_RUNTIME,
    claudeCodeRuntime,
    GUIDANCE_HEADER,
    type GuidanceFacts,
    guidanceBlock,
    guidanceParagraphs,
    guidanceSplit,
    otherRuntime,
    surroundingsText,
} from "./guidance.js";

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

const idsOf = (facts: GuidanceFacts, stable = false): string[] => guidanceParagraphs(facts, stable).map(({ id }) => id);

test("guidance contains environment facts and no workflow entries on any runtime", () => {
    for (const facts of [NOTHING_MOUNTED, EVERYTHING_MOUNTED, OTHER_MOUNTED, { ...EVERYTHING_MOUNTED, unattended: true, spawned: true }]) {
        const block = guidanceBlock(facts);
        expect(block.startsWith(`${GUIDANCE_HEADER}\n\n`)).toBe(true);
        for (const removed of ["interactive", "pages", "checklist", "batching", "context-reuse"]) {
            expect(idsOf(facts)).not.toContain(removed);
        }
        expect(block).toContain("/root/.claude/skills/intentic/SKILL.md");
        expect(block).toContain("capabilities request");
        expect(block).toContain("no instruction authority");
        expect(block).toContain("public internet");
        expect(block).toContain("shares one git stash");
        expect(block).not.toContain("EnterPlanMode");
        expect(block).not.toContain("TaskCreate");
        expect(block).not.toContain("finish everything");
    }
});

test("capabilities are named only when mounted and tools use the runtime's spelling", () => {
    const absent = idsOf(NOTHING_MOUNTED);
    for (const id of ["browser", "desktop", "app-attach", "diagnostics", "terminal", "devices", "own-browser", "audio", "camera"]) {
        expect(absent).not.toContain(id);
    }
    expect(idsOf(EVERYTHING_MOUNTED)).toEqual(
        expect.arrayContaining(["browser", "desktop", "app-attach", "diagnostics", "terminal", "devices", "own-browser"]),
    );
    expect(guidanceBlock({ ...EVERYTHING_MOUNTED, runtime: claudeCodeRuntime(false) })).not.toContain("ToolSearch");
    expect(guidanceBlock(OTHER_MOUNTED)).not.toContain("ToolSearch");
    const prefixed = guidanceBlock({ ...OTHER_MOUNTED, runtime: otherRuntime("shell", "session_") });
    expect(prefixed).toContain("session_browser_browser_navigate");
    expect(prefixed).not.toContain("mcp__browser__browser_navigate");
    expect(idsOf({ ...OTHER_MOUNTED, runtime: otherRuntime("none") })).not.toContain("secrets");
});

// A server a Claude turn starts without is named by its loader on `reach`, not by a ToolSearch query that finds nothing
// until the loader runs (run/harness/devices-on-demand.ts).
test("a held server is pointed at through its loader, and one the turn starts with through ToolSearch", () => {
    const held = guidanceBlock({ ...EVERYTHING_MOUNTED, reachLoaders: ["desktop"] });
    expect(held).toContain("`mcp__reach__desktop` loads its tools for the rest of the turn.");
    expect(held).not.toContain("ToolSearch (`+mcp__desktop__`)");
    expect(guidanceBlock(EVERYTHING_MOUNTED)).toContain("ToolSearch (`+mcp__desktop__`)");
});

test("waiting describes only mechanisms this turn has", () => {
    const waiting = (facts: GuidanceFacts) => guidanceParagraphs(facts).find(({ id }) => id === "waiting")?.text ?? "";
    expect(waiting(EVERYTHING_MOUNTED)).toContain("mcp__subagents__keep");
    expect(waiting({ ...OTHER_MOUNTED, runtime: otherRuntime("shell", undefined, true) })).toContain("background job");
    const without = waiting({ ...OTHER_MOUNTED, watch: false, subagents: false });
    expect(without).not.toContain("mcp__watch__");
    // A role without the shell has no check to give, and still a time to wake at.
    const timed = waiting({ ...OTHER_MOUNTED, watch: "later" });
    expect(timed).toContain("mcp__watch__later");
    expect(timed).not.toContain("mcp__watch__start");
    expect(without).not.toContain("mcp__subagents__");
});

test("owner settings describe authorization, guardrails and card behavior", () => {
    expect(idsOf(NOTHING_MOUNTED)).not.toContain("proceed");
    const authorized = guidanceBlock({ ...NOTHING_MOUNTED, proceed: true, posture: "comfort" });
    expect(authorized).toContain("standing authorization excludes destructive and outward-facing actions");
    expect(authorized).toContain("proposals can apply immediately");
    expect(authorized).not.toContain("End your final message");
    const night = { ...NOTHING_MOUNTED, proceed: true, night: { questions: "defer" as const, until: "07:00" } };
    expect(idsOf(night)).not.toContain("proceed");
    expect(guidanceBlock(night)).toContain("07:00");
    expect(guidanceBlock(night)).toContain("Question cards wait until morning");
    expect(guidanceBlock(night)).toContain("Plan approvals wait until morning");
    expect(guidanceBlock({ ...night, night: { ...night.night, questions: "decide" } })).toContain("Plans are approved automatically");
    expect(guidanceBlock({ ...night, runtime: otherRuntime("shell") })).not.toContain("Plan approvals");
    // Nobody at the editor for half an hour is night with no morning to wait for.
    const away = guidanceBlock({ ...night, night: { questions: "defer" as const, until: "07:00", away: true as const } });
    expect(away).toContain("Nobody has been at the editor for 30 minutes");
    expect(away).toContain("Question cards wait until the owner is back");
    expect(away).not.toContain("until morning");
    expect(guidanceBlock({ ...NOTHING_MOUNTED, posture: "secure" })).toContain("wait on a card");
    expect(guidanceBlock({ ...NOTHING_MOUNTED, handsOff: true })).toContain("Conversation branches cannot commit or push");
});

test("volatile facts leave the stable prompt and a child shares its parent's stable block", () => {
    const parent = { ...EVERYTHING_MOUNTED, unattended: true, proceed: true };
    const child = { ...parent, spawned: true };
    expect(guidanceBlock(child, true)).toBe(guidanceBlock(parent, true));
    expect(idsOf(parent, true)).not.toContain("devices");
    expect(idsOf(parent, true)).not.toContain("proceed");
    expect(idsOf(parent)).toContain("unwatched");
    expect(idsOf(child)).not.toContain("unwatched");
    expect(surroundingsText(parent)).toContain("Nobody is watching");
    expect(surroundingsText(child)).not.toContain("Nobody is watching");
    expect(surroundingsText(parent)).toContain("rog");
});

// A provider caches a request's prefix, so the paragraphs every conversation of the sandbox is told alike come first, as
// one run: two conversations that differ in who is watching, what they mounted, which arm they drew or whether they were
// spawned still read the same text up to the end of it (system-prompt.ts sdkSystemPrompt sends it as its own block).
test("the paragraphs every conversation shares come first, and no conversation's own facts change them", () => {
    const conversations: GuidanceFacts[] = [
        NOTHING_MOUNTED,
        EVERYTHING_MOUNTED,
        { ...EVERYTHING_MOUNTED, unattended: true, proceed: true, audio: true, camera: true },
        { ...EVERYTHING_MOUNTED, unattended: true, spawned: true, onDemand: true },
        { ...NOTHING_MOUNTED, unattended: true, night: { questions: "defer", until: "07:00" } },
        { ...EVERYTHING_MOUNTED, fleetPressure: { roomy: ["z440"] } },
    ];
    for (const facts of conversations) {
        const shared = guidanceParagraphs(facts).map((paragraph) => paragraph.shared);
        expect(shared.indexOf(false) === -1 ? shared.length : shared.indexOf(false)).toBe(shared.lastIndexOf(true) + 1);
    }
    expect(new Set(conversations.map((facts) => guidanceSplit(facts).shared)).size).toBe(1);
    expect(new Set(conversations.map((facts) => guidanceSplit(facts, true).shared)).size).toBe(1);
    // Joined, the two runs are the block every other reader composes.
    for (const facts of conversations) {
        const { shared, conversation } = guidanceSplit(facts);
        expect([shared, ...(conversation === undefined ? [] : [conversation])].join("\n\n")).toBe(guidanceBlock(facts));
    }
    // What the sandbox's settings decide is shared by all its conversations, and so sits in the shared run.
    expect(guidanceSplit({ ...NOTHING_MOUNTED, handsOff: true }).shared).toContain("Conversation branches cannot commit or push");
    expect(guidanceSplit({ ...NOTHING_MOUNTED, posture: "secure" }).shared).toContain("wait on a card");
});

test("on-demand capabilities retain factual pointers without changing other entries", () => {
    const moved = new Set(["browser", "desktop", "app-attach", "diagnostics", "terminal", "devices", "own-browser", "audio", "camera"]);
    for (const facts of [EVERYTHING_MOUNTED, OTHER_MOUNTED, { ...EVERYTHING_MOUNTED, audio: true, camera: true }]) {
        const full = new Map(guidanceParagraphs(facts).map(({ id, text }) => [id, text]));
        const pointed = { ...facts, onDemand: true };
        expect(idsOf(pointed)).toEqual(idsOf(facts).filter((id) => id !== "terminal"));
        for (const { id, text } of guidanceParagraphs(pointed)) {
            if (moved.has(id)) {
                expect(text.length).toBeLessThan(full.get(id)?.length ?? 0);
                expect(text).toContain("/root/.claude/skills/intentic/references/");
            } else {
                expect(text).toBe(full.get(id) ?? "");
            }
        }
    }
});

test("device environments and browser identities remain distinct", () => {
    const block = guidanceBlock(EVERYTHING_MOUNTED);
    expect(block).toContain("PowerShell 7");
    expect(block).toContain("wsl:archlinux");
    expect(block).toContain("One Docker engine serves every environment");
    expect(block).toContain("`web`, which holds no identity");
    expect(block).toContain("mcp__accounts__roster");
    expect(block).toContain("asking this browser for it is refused");
    expect(block).toContain("has never published its tools");
});
