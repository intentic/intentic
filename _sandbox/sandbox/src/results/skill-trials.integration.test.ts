import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { type SkillTrialReading, TRIAL_SIDE } from "@intentic/sandbox-contract/schemas/results";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../composition.js";
import { createHoldingsIndex } from "../conversations/actor/conversation-holdings.js";
import type { PersistedAgent } from "../conversations/registry/agents-store.js";
import { conversationEntry } from "../conversations/registry/agents-store.testing.js";
import { testConfig } from "../env.config.testing.js";
import { readSkillUses } from "../store/skills/skill-uses.js";
import { readResultLedger, recordEnded } from "./result-ledger.js";
import { heldOutRefusal, skillTrialHooks } from "./skill-trial-hooks.js";
import { recordTurnSkills, skillsHeldOut, type SkillTrialsDeps } from "./skill-trials.js";

const SINCE = "2026-12-30T00:00:00.000Z";
const TRIAL = { skill: "house-ui", since: SINCE };
const KEY = `house-ui@${SINCE}`;
const AFTER = Date.parse(SINCE) + 1_000;
const ADA = { startedBy: "ada@example.com" };

const said = (text: string): TranscriptRow => ({ role: "user", text, speaker: { kind: "person", email: "ada@example.com" } });

const world = (entries: readonly PersistedAgent[], words: Record<string, string> = {}, over: { readonly runner?: boolean } = {}) => {
    const historyRoot = mkdtempSync(join(tmpdir(), "skill-trials-"));
    const warned: unknown[] = [];
    const deps: SkillTrialsDeps = {
        agents: unstubbed<Services["agents"]>("agents", { entry: (id) => entries.find((entry) => entry.id === id) }),
        config: { ...testConfig, historyRoot },
        conversations: unstubbed<Services["conversations"]>("conversations", { holdings: createHoldingsIndex(() => undefined).holdings }),
        logger: unstubbed<Services["logger"]>("logger", { warn: ((details: unknown) => void warned.push(details)) as never }),
        runnerParent: over.runner === true ? { current: {} as never } : {},
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => SandboxSettingsSchema.parse({ skillTrials: [TRIAL] }) }),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", { rows: async ({ id }) => [said(words[id] ?? "make the list calmer")] }),
    };
    return { deps, historyRoot, warned };
};

const mine = (id: string, over: Partial<PersistedAgent> = {}): PersistedAgent => conversationEntry({ id, identity: ADA, createdAt: AFTER, ...over });

test("about half the conversations that reach for a skill under test go without it, each keeping its half", async () => {
    const entries = Array.from({ length: 200 }, (_, n) => mine(`c${n}`));
    const { deps, historyRoot, warned } = world(entries);
    const held: string[] = [];
    for (const { id } of entries) {
        if ((await skillsHeldOut(deps, id, ["house-ui"])).length > 0) {
            held.push(id);
        }
    }
    expect(held.length).toBeGreaterThan(75);
    expect(held.length).toBeLessThan(125);
    const { conversations } = await readResultLedger(historyRoot);
    expect(Object.keys(conversations)).toHaveLength(200);
    expect(Object.entries(conversations).filter(([, row]) => row.trials?.[KEY]?.held === true).map(([id]) => id)).toEqual(held);
    expect(await skillsHeldOut(deps, held[0] ?? "", ["house-ui", "motion"])).toEqual(["house-ui"]);
    expect(warned).toEqual([]);
});

// The first conversation the draw holds out, for the cases that need one.
const heldId = async (): Promise<string> => {
    for (const id of Array.from({ length: 30 }, (_, n) => `h${n}`)) {
        if ((await skillsHeldOut(world([mine(id)]).deps, id, ["house-ui"])).length > 0) {
            return id;
        }
    }
    throw new Error("no conversation was held out");
};

test("a subagent goes without what the conversation it works for goes without, and only that one is counted", async () => {
    const id = await heldId();
    const child = conversationEntry({ id: "child", identity: { startedBy: `agent:${id}` }, createdAt: AFTER });
    const { deps, historyRoot } = world([mine(id), child]);
    expect(await skillsHeldOut(deps, "child", ["house-ui"])).toEqual(["house-ui"]);
    expect(Object.keys((await readResultLedger(historyRoot)).conversations)).toEqual([id]);
});

test.each<{ readonly which: string; readonly over: Partial<PersistedAgent>; readonly words?: string }>([
    { which: "whose person names the skill", over: {}, words: "Read /house-ui first" },
    { which: "that began before the test", over: { createdAt: Date.parse(SINCE) - 1 } },
    { which: "nobody started", over: { identity: {} } },
    { which: "an automation started", over: { identity: { ...ADA, origin: { kind: "automation", id: "nightly" } as never } } },
    { which: "that is private", over: { seal: {} as never } },
    { which: "carried on from another", over: { identity: { ...ADA, forkedFrom: "c9" as never } } },
])("a conversation $which is given the skill and stays out of the test", async ({ over, words }) => {
    const id = await heldId();
    const { deps, historyRoot } = world([mine(id, over)], words === undefined ? {} : { [id]: words });
    expect(await skillsHeldOut(deps, id, ["house-ui"])).toEqual([]);
    expect((await readResultLedger(historyRoot)).conversations).toEqual({});
});

test("a person who names the skill later has it from then on, and their conversation stays in its half", async () => {
    const id = await heldId();
    const words: Record<string, string> = {};
    const { deps, historyRoot } = world([mine(id)], words);
    expect(await skillsHeldOut(deps, id, ["house-ui"])).toEqual(["house-ui"]);
    words[id] = "why did you not use the house-ui skill?";
    expect(await skillsHeldOut(deps, id, ["house-ui"])).toEqual([]);
    expect((await readResultLedger(historyRoot)).conversations[id]?.trials?.[KEY]?.held).toBe(true);
});

test("a test that has its answer holds nothing out of a new conversation, and a runner never does", async () => {
    const id = await heldId();
    const over: SkillTrialReading = {
        since: SINCE,
        outcome: "same",
        with: { judged: TRIAL_SIDE, right: 1, failed: 0 },
        without: { judged: TRIAL_SIDE, right: 1, failed: 0 },
        side: TRIAL_SIDE,
    };
    const { deps, historyRoot } = world([mine(id)]);
    await recordEnded(historyRoot, TRIAL, over);
    expect(await skillsHeldOut(deps, id, ["house-ui"])).toEqual([]);
    expect(await skillsHeldOut(world([mine(id)], {}, { runner: true }).deps, id, ["house-ui"])).toEqual([]);
});

test("a settled turn counts the skills it had, not the one it was refused, and draws nothing itself", async () => {
    const id = await heldId();
    const { deps, historyRoot } = world([mine(id)]);
    // A loop with no door to refuse at loaded it: it had it, and is in neither half.
    await recordTurnSkills(deps, id, ["house-ui"]);
    expect((await readResultLedger(historyRoot)).conversations[id]).toMatchObject({ skills: ["house-ui"] });
    expect((await readResultLedger(historyRoot)).conversations[id]?.trials).toBeUndefined();

    const refused = world([mine(id)]);
    await skillsHeldOut(refused.deps, id, ["house-ui"]);
    await recordTurnSkills(refused.deps, id, ["house-ui", "motion"]);
    expect((await readResultLedger(refused.historyRoot)).conversations[id]?.skills).toEqual(["motion"]);
    expect([...(await readSkillUses(refused.historyRoot)).keys()]).toEqual(["motion"]);
});

const asked = async (tool: string, input: unknown): Promise<{ readonly reason?: string; readonly asked: readonly (readonly string[])[] }> => {
    const names: (readonly string[])[] = [];
    const hooks = skillTrialHooks(async (skills) => {
        names.push(skills);
        return skills.filter((skill) => skill === "house-ui");
    });
    const call = { hook_event_name: "PreToolUse", tool_name: tool, tool_input: input } as unknown as HookInput;
    const answer = await hooks.PreToolUse[0]?.hooks[0]?.(call);
    const reason = (answer as { readonly hookSpecificOutput?: { readonly permissionDecisionReason?: string } } | undefined)?.hookSpecificOutput?.permissionDecisionReason;
    return { asked: names, ...(reason === undefined ? {} : { reason }) };
};

test.each([
    ["Skill", { skill: "house-ui" }],
    ["Read", { file_path: "/work/.claude/skills/house-ui/SKILL.md" }],
    ["Bash", { command: "cat .agents/skills/house-ui/SKILL.md | head -50" }],
])("a call to %s that would load a held skill is refused before it runs", async (tool, input) => {
    expect((await asked(tool, input)).reason).toBe(heldOutRefusal(["house-ui"]));
});

test("a call that loads another skill, or none, goes through", async () => {
    expect(await asked("Skill", { skill: "motion" })).toEqual({ asked: [["motion"]] });
    expect((await asked("Bash", { command: "ls" })).reason).toBeUndefined();
    expect((await asked("Edit", { file_path: "/work/.claude/skills/house-ui/SKILL.md" })).asked).toEqual([]);
});
