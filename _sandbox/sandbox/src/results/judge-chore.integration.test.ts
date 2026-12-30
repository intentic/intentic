import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import type { ActivityEvent } from "@intentic/sandbox-contract/schemas/activity";
import { TRIAL_SIDE } from "@intentic/sandbox-contract/schemas/results";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../composition.js";
import type { PersistedAgent } from "../conversations/registry/agents-store.js";
import { conversationEntry } from "../conversations/registry/agents-store.testing.js";
import { readRoleAnswer } from "../engines/role-answer.js";
import { testConfig } from "../env.config.testing.js";
import { DAY_MS } from "../system/chore-clock.js";
import { JUDGE_ANSWER } from "./judge.js";
import { type JudgeDeps, judgeQuietConversations } from "./judge-chore.js";
import { readResultLedger, recordEnded, recordJudged, recordReach, recordSkillsHad } from "./result-ledger.js";

const prompts: string[] = [];
const failedAt = new Map<string, number>();
const model = { set: true, answer: (_prompt: string): string => "right\ncorrections: 0\nwhy: Nothing said after." };

const NOW = Date.parse("2026-12-30T12:00:00.000Z");
const TRIAL = { skill: "house-ui", since: "2026-12-01T00:00:00.000Z" };
const ADA = { startedBy: "ada@example.com" };

const said = (text: string): TranscriptRow => ({ role: "user", text, speaker: { kind: "person", email: "ada@example.com" } });
// Answered `days` ago, begun an hour before that.
const quiet = (id: string, days: number, over: Partial<PersistedAgent> = {}): PersistedAgent =>
    conversationEntry({ id, identity: ADA, createdAt: NOW - days * DAY_MS - 3_600_000, updatedAt: NOW, answeredAt: NOW - days * DAY_MS, ...over });

const world = (entries: readonly PersistedAgent[]) => {
    const historyRoot = mkdtempSync(join(tmpdir(), "judge-chore-"));
    const activity: Omit<ActivityEvent, "id" | "at">[] = [];
    const warned: unknown[] = [];
    const rowsOf = async ({ id }: { readonly id: string }) => [said(`ask of ${id}`), { role: "assistant" as const, text: `answer of ${id}` }];
    const deps: JudgeDeps = {
        activity: unstubbed<Services["activity"]>("activity", { append: async (event) => void activity.push(event) }),
        agents: unstubbed<Services["agents"]>("agents", { entry: (id) => entries.find((entry) => entry.id === id), list: (() => entries.map(({ id }) => ({ id }))) as never }),
        config: { ...testConfig, historyRoot },
        conversations: unstubbed<Services["conversations"]>("conversations", { state: () => undefined }),
        logger: unstubbed<Services["logger"]>("logger", { warn: ((details: unknown) => void warned.push(details)) as never }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => SandboxSettingsSchema.parse({ skillTrials: [TRIAL] }) }),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", { rows: rowsOf, page: (async (entry: PersistedAgent) => ({ rows: await rowsOf(entry) })) as never }),
        ask: async (_id, prompt) => {
            if (!model.set) {
                return undefined;
            }
            prompts.push(prompt);
            return readRoleAnswer(JUDGE_ANSWER, model.answer(prompt));
        },
    };
    return { deps, historyRoot, activity, warned };
};

beforeEach(() => {
    prompts.length = 0;
    failedAt.clear();
    model.set = true;
    model.answer = () => "right\ncorrections: 0\nwhy: Nothing said after.";
});

test("a conversation is judged once it has been quiet for two days, with what its person opened meanwhile", async () => {
    const other = quiet("theirs", 3, { identity: { startedBy: "grace@example.com" }, createdAt: NOW - 2.5 * DAY_MS });
    const { deps, historyRoot } = world([quiet("old", 3), quiet("next", 1, { createdAt: NOW - 2.5 * DAY_MS }), other]);
    await recordSkillsHad(historyRoot, "old", ["house-ui"], NOW);
    for (const id of ["old", "next"]) {
        await recordReach(historyRoot, id, TRIAL, false, NOW);
    }
    model.answer = () => "corrected\ncorrections: 1\nwhy: They wrote 'broken again'.";
    expect(await judgeQuietConversations(deps, failedAt, NOW)).toBe(1);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("PERSON: ask of old\n\nAGENT: answer of old");
    expect(prompts[0]).toContain("ELSEWHERE:\n- ask of next\n");
    const { conversations } = await readResultLedger(historyRoot);
    expect(conversations["old"]).toMatchObject({ skills: ["house-ui"], judged: { result: "corrected", corrections: 1, why: "They wrote 'broken again'." } });
    expect(conversations["next"]?.judged).toBeUndefined();
});

test("one judged already is left alone until somebody comes back to it", async () => {
    const entry = quiet("a", 5);
    const { deps, historyRoot } = world([entry]);
    await recordReach(historyRoot, "a", TRIAL, false, NOW);
    await recordJudged(historyRoot, "a", { at: NOW - 2 * DAY_MS, result: "right", corrections: 0, why: "" });
    expect(await judgeQuietConversations(deps, failedAt, NOW)).toBe(0);
    const back = world([quiet("a", 2.5)]);
    await recordReach(back.historyRoot, "a", TRIAL, false, NOW);
    await recordJudged(back.historyRoot, "a", { at: NOW - 4 * DAY_MS, result: "right", corrections: 0, why: "" });
    expect(await judgeQuietConversations(back.deps, failedAt, NOW)).toBe(1);
});

test("nothing is read while the job is on no model, and a reply that says none of the words is not asked for again", async () => {
    const { deps, historyRoot, warned } = world([quiet("a", 3)]);
    await recordReach(historyRoot, "a", TRIAL, false, NOW);
    model.set = false;
    expect(await judgeQuietConversations(deps, failedAt, NOW)).toBe(0);
    expect(prompts).toEqual([]);
    model.set = true;
    model.answer = () => "It went well.";
    expect(await judgeQuietConversations(deps, failedAt, NOW)).toBe(1);
    expect(await judgeQuietConversations(deps, failedAt, NOW)).toBe(0);
    expect(prompts).toHaveLength(1);
    expect(warned).toEqual([]);
    expect((await readResultLedger(historyRoot)).conversations["a"]?.judged).toMatchObject({ result: "unclear" });
});

test("a reading that failed is tried again a day later, not every hour", async () => {
    const { deps, historyRoot, warned } = world([quiet("a", 3)]);
    await recordReach(historyRoot, "a", TRIAL, false, NOW);
    model.answer = () => {
        throw new Error("timed out");
    };
    expect(await judgeQuietConversations(deps, failedAt, NOW)).toBe(0);
    expect(await judgeQuietConversations(deps, failedAt, NOW + DAY_MS / 2)).toBe(0);
    expect(prompts).toHaveLength(1);
    expect(warned).toHaveLength(1);
    model.answer = () => "right";
    expect(await judgeQuietConversations(deps, failedAt, NOW + DAY_MS)).toBe(1);
});

// Judging costs what a test costs, and nothing between tests.
test("only what a running test counts is read: not work in no test, in one that was stopped, or in one that has its answer", async () => {
    const { deps, historyRoot } = world(["untested", "stopped", "answered"].map((id) => quiet(id, 3)));
    await recordSkillsHad(historyRoot, "untested", ["house-ui"], NOW);
    await recordReach(historyRoot, "stopped", { ...TRIAL, since: "2026-11-01T00:00:00.000Z" }, false, NOW);
    await recordReach(historyRoot, "answered", TRIAL, false, NOW);
    const told = { judged: TRIAL_SIDE, right: 120, failed: 0 };
    await recordEnded(historyRoot, TRIAL, { since: TRIAL.since, outcome: "same", with: told, without: told, side: TRIAL_SIDE });
    expect(await judgeQuietConversations(deps, failedAt, NOW)).toBe(0);
    expect(prompts).toEqual([]);
});

test("a test whose two halves are full says its answer once", async () => {
    const { deps, historyRoot, activity } = world([]);
    for (let n = 0; n < TRIAL_SIDE; n += 1) {
        for (const held of [true, false]) {
            const id = `${held}-${n}`;
            await recordReach(historyRoot, id, TRIAL, held, NOW + n);
            await recordJudged(historyRoot, id, { at: NOW, result: held && n < 60 ? "corrected" : "right", corrections: 0, why: "" });
        }
    }
    await judgeQuietConversations(deps, failedAt, NOW);
    await judgeQuietConversations(deps, failedAt, NOW);
    expect(activity).toEqual([
        {
            direction: "system",
            type: "skills.trial_ended",
            content:
                "The test of the house-ui skill is over: it helps. Conversations with it came out right the first time in 100% of 150, the ones without in 60% of 150.",
            extra: { skill: "house-ui", outcome: "helps" },
        },
    ]);
    expect(Object.values((await readResultLedger(historyRoot)).ended)).toMatchObject([{ outcome: "helps", difference: { points: 40 } }]);
});
