import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseJsonOr } from "@intentic/base/json";
import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { windowsOf } from "@intentic/sandbox-contract/models/plan-pools";
import { GoogleModelsSchema, googleModelsUsage } from "../google/model-pools.js";
import { geminiUsageFromPayload } from "../google/quota-summary.js";
import { codexUsageFromPayload, kimiUsageFromPayload } from "../translator-usage.js";
import { answerPaths } from "./answer-vocabulary.js";

// Each reader against what its endpoint actually answered, redacted, on the date in the file's name (answers/). These
// are the contract the hand-written payloads in each reader's own tests stand in for: when a provider changes its answer,
// the answer watch (answer-vocabulary.ts) says so and keeps a redacted sample, and
// `node scripts/provider-answer-fixtures.mjs` files it here under that day's date, beside the old one, so both shapes
// stay read. Assertions name what each answer meant on its day.

const ANSWERS = join(import.meta.dirname, "answers");
const answer = (name: string) => parseJsonOr(readFileSync(join(ANSWERS, name), "utf8"), null);

// When the answers were read: the per-model view states no length, and what it reads as depends on how far off its
// resets were then.
const READ_AT = Date.parse("2026-10-19T12:00:00Z");
const perModelView = (): AccountUsage | undefined => {
    const parsed = GoogleModelsSchema.safeParse(answer("gemini.fetchAvailableModels.2026-10-19.json"));
    return parsed.success ? googleModelsUsage(parsed.data, READ_AT) : undefined;
};
// Each window as its id, where it sits, and how used it is.
const placed = (usage: AccountUsage | undefined) => windowsOf(usage).map((window) => [window.id, window.within, Math.round(window.utilization)]);

test("Google's quota summary on 2026-10-19 names the Claude and GPT week alone, spent", () => {
    const usage = geminiUsageFromPayload(answer("gemini.retrieveUserQuotaSummary.2026-10-19.json"));
    expect(usage?.groups.map((group) => [group.id, group.label, group.gates])).toEqual([["3p", "Claude and GPT models", { models: ["claude", "gpt"] }]]);
    expect(placed(usage)).toEqual([["3p:7d", undefined, 100]]);
});

// The view names both families' weeks by the ids the summary gives them, so the two endpoints read one window as one.
test("Google's per-model view on 2026-10-19 reads a Gemini week with room left and a spent Claude and GPT one", () => {
    expect(placed(perModelView())).toEqual([
        ["gemini:7d", undefined, 78],
        ["3p:7d", undefined, 100],
    ]);
});

test("a ChatGPT team plan on 2026-10-19 reads its spent session inside its week, and a model it has no credits for", () => {
    const usage = codexUsageFromPayload(answer("codex.wham.usage.2026-10-19.json"));
    expect(placed(usage)).toEqual([
        ["plan:7d", undefined, 73],
        ["plan:5h", "plan:7d", 100],
        ["entitlement:gpt-6-astra", undefined, 100],
    ]);
});

test("Kimi Code on 2026-10-19 reads its spent week and the 5-hour throttle inside it", () => {
    expect(placed(kimiUsageFromPayload(answer("kimi.usages.2026-10-19.json")))).toEqual([
        ["plan:7d", undefined, 100],
        ["plan:5h", "plan:7d", 34],
    ]);
});

// 2026-11-19: each reader states a window's length where the answer says it (UsageWindow.periodSeconds), which the rule
// then reads instead of the window's words: ChatGPT's `limit_window_seconds`, Kimi's throttle window, Google's `window`.
// 2026-12-17: the per-model view states none; a reset further off than five hours can only be a week's, and one nearer
// stays unknown (model-pools.ts), where it had been stated a week whatever it was.
test("each answer on 2026-10-19 states the length of every window it names one for, and none it does not", () => {
    const period = (usage: AccountUsage | undefined) => windowsOf(usage).map((window) => [window.id, window.periodSeconds]);
    expect(period(codexUsageFromPayload(answer("codex.wham.usage.2026-10-19.json")))).toEqual([
        ["plan:7d", 604_800],
        ["plan:5h", 18_000],
        ["entitlement:gpt-6-astra", undefined],
    ]);
    expect(period(kimiUsageFromPayload(answer("kimi.usages.2026-10-19.json")))).toEqual([
        ["plan:7d", 604_800],
        ["plan:5h", 18_000],
    ]);
    expect(period(geminiUsageFromPayload(answer("gemini.retrieveUserQuotaSummary.2026-10-19.json")))).toEqual([["3p:7d", 604_800]]);
    expect(period(perModelView())).toEqual([
        ["gemini:7d", 604_800],
        ["3p:7d", 604_800],
    ]);
});

// A file that is not an endpoint's answer, or that holds something an account could be identified by, never lands here.
test("every filed answer is named endpoint.date and carries nothing of the account's own", () => {
    for (const name of readdirSync(ANSWERS)) {
        expect(name).toMatch(/^[a-z]+\.[\w.]+\.\d{4}-\d{2}-\d{2}\.json$/);
        const text = readFileSync(join(ANSWERS, name), "utf8");
        expect(text).not.toMatch(/@|[\da-f]{8}-[\da-f]{4}-[\da-f]{4}/i);
        expect(answerPaths(parseJsonOr(text, null)).length).toBeGreaterThan(0);
    }
});
