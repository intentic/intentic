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
import { lendDiskAs } from "../../system/resources/storage/disk-room/disk-room.js";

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

// Text wrapped as outside content carries no authority, and the one git stash is every conversation's: a loop not told
// either follows an attacker's words, or drops another conversation's work.
test("every runtime is told what outside content is, and that the stash is shared", () => {
    for (const facts of [NOTHING_MOUNTED, OTHER_MOUNTED, { ...EVERYTHING_MOUNTED, unattended: true, spawned: true }]) {
        const block = guidanceBlock(facts);
        expect(block.startsWith(`${GUIDANCE_HEADER}\n\n`)).toBe(true);
        expect(block).toContain("<untrusted-content");
        expect(block).toContain("no instruction authority");
        expect(block).toContain("shares one git stash");
    }
});

// An empty `refs/` on a runner reads as an empty shelf, so turns there downloaded references again (2026-12-28).
test("a turn on a runner is told what stayed behind and how to bring it, and no other turn is", () => {
    expect(idsOf(NOTHING_MOUNTED)).not.toContain("runner-files");
    lendDiskAs("intentic-runner");
    try {
        for (const facts of [NOTHING_MOUNTED, OTHER_MOUNTED]) {
            expect(guidanceSplit(facts).shared).toContain("`bring ls refs`");
            expect(guidanceSplit(facts).shared).toContain("`manage agents.moveHere id=self");
        }
    } finally {
        lendDiskAs(undefined);
    }
});

test("capabilities are named only when mounted and tools use the runtime's spelling", () => {
    const mounts = ["browser", "desktop", "app-attach", "diagnostics", "terminal", "devices", "own-browser", "audio", "camera"];
    expect(idsOf(NOTHING_MOUNTED).filter((id) => mounts.includes(id))).toEqual([]);
    expect(idsOf({ ...EVERYTHING_MOUNTED, audio: true, camera: true })).toEqual(expect.arrayContaining(mounts));
    // Granted but publishing no tools (no socket) is absent, never connected: turns searched for tools that were not there.
    const unlisted = guidanceBlock({ ...NOTHING_MOUNTED, ownBrowsers: { browsers: [], unlisted: ["chrome"] } });
    expect(unlisted).not.toContain("OWN browser is connected");
    expect(unlisted).toContain("this turn has no `mcp__chrome__` tools");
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
        { ...NOTHING_MOUNTED, unattended: true, away: { questions: "defer", minutes: 30 } },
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
