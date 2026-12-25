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
// Each window as its id, where it sits, how used it is, and its length where the answer (or a reset too far off for any
// shorter one) says it: a length is never guessed (UsageWindow.periodSeconds, 2026-11-19, 2026-12-17).
const placed = (usage: AccountUsage | undefined) => windowsOf(usage).map((window) => [window.id, window.within, Math.round(window.utilization), window.periodSeconds]);
const WEEK = 604_800;
const FIVE_HOURS = 18_000;

test("Google's quota summary names the Claude and GPT week alone, spent, gating both families", () => {
    const usage = geminiUsageFromPayload(answer("gemini.retrieveUserQuotaSummary.2026-10-19.json"));
    expect(usage?.groups.map((group) => [group.id, group.label, group.gates])).toEqual([["3p", "Claude and GPT models", { models: ["claude", "gpt"] }]]);
    expect(placed(usage)).toEqual([["3p:7d", undefined, 100, WEEK]]);
});

test.each<[string, () => AccountUsage | undefined, ReturnType<typeof placed>]>([
    // Both families' weeks by the ids the summary gives them, so the two endpoints read one window as one.
    ["Google's per-model view", perModelView, [["gemini:7d", undefined, 78, WEEK], ["3p:7d", undefined, 100, WEEK]]],
    [
        "a ChatGPT team plan, with a model it has no credits for",
        () => codexUsageFromPayload(answer("codex.wham.usage.2026-10-19.json")),
        [["plan:7d", undefined, 73, WEEK], ["plan:5h", "plan:7d", 100, FIVE_HOURS], ["entitlement:gpt-6-astra", undefined, 100, undefined]],
    ],
    ["Kimi Code", () => kimiUsageFromPayload(answer("kimi.usages.2026-10-19.json")), [["plan:7d", undefined, 100, WEEK], ["plan:5h", "plan:7d", 34, FIVE_HOURS]]],
])("%s reads as its windows were on 2026-10-19", (_name, read, windows) => {
    expect(placed(read())).toEqual(windows);
});

// Kimi's first answer with a month in it, filed as the fuller of its two shares, and with every count of zero left out.
test("Kimi Code reads its month, and an untouched pool as empty rather than missing", () => {
    expect(placed(kimiUsageFromPayload(answer("kimi.usages.2026-12-22.json")))).toEqual([
        ["plan:1mo", undefined, 75, 2_592_000],
        ["plan:7d", "plan:1mo", 0, WEEK],
        ["plan:5h", "plan:7d", 0, FIVE_HOURS],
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
