import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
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
    expect(prefixed).toContain("session_web_browser_navigate");
    expect(prefixed).not.toContain("mcp__web__browser_navigate");
    expect(idsOf({ ...OTHER_MOUNTED, runtime: otherRuntime("none") })).not.toContain("secrets");
});

test("waiting describes only mechanisms this turn has", () => {
    const waiting = (facts: GuidanceFacts) => guidanceParagraphs(facts).find(({ id }) => id === "waiting")?.text ?? "";
    expect(waiting(EVERYTHING_MOUNTED)).toContain("mcp__subagents__keep");
    expect(waiting({ ...OTHER_MOUNTED, runtime: otherRuntime("shell", undefined, true) })).toContain("background job");
    const without = waiting({ ...OTHER_MOUNTED, watch: false, subagents: false });
    expect(without).not.toContain("mcp__watch__");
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
    expect(block).toContain("That browser holds no identity");
    expect(block).toContain("mcp__accounts__roster");
    expect(block).toContain("asking this browser for it is refused");
    expect(block).toContain("has never published its tools");
});
