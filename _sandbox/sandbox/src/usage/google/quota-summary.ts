import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { allowanceGroups, type GroupSpec, idWords, type MeterSpec, sameGates, wordsOf } from "@intentic/sandbox-contract/models/plan-pools";
import { GEMINI_GROUP, googleBucketPeriod, googleGates, THIRD_PARTY_GROUP } from "./model-pools.js";
import { asNumber, asRecord, asString, clampPercent, resetFromIso } from "../payload.js";

// Google's quota summary (`retrieveUserQuotaSummary`): named groups of buckets, each with the fraction left, its reset,
// and the window it meters. Each bucket is filed under the allowance group its words gate (the Gemini models, the
// third-party ones, else a group of its own named after it); the per-model view (model-pools.ts) fills in what it omits.

// The model a Gemini pool is set aside for, where its group's name and its bucket's id both name one. Every Gemini model
// shares one quota ("Gemini Models" over `gemini-weekly`) on a personal plan. The one exception so far was "Gemini 4 Argon" over
// `gemini-argon-wtu-weekly`: a week of its own on paid Pro alone, from 2026-10-13 until Google withdrew it on 2026-11-23.
// Argon is on no personal plan since 2026-11-30, so a spent Gemini week holds every Gemini model, Argon too. This only keeps
// such a pool, should Google send one again, from being read as the shared quota.
const setAsideFor = (groupName: string, bucketId: string): string | undefined => {
    const inId = new Set(wordsOf(bucketId));
    return wordsOf(groupName).find((word) => word !== "gemini" && !/^\d+$/u.test(word) && inId.has(word));
};

// A family is named as we name it whichever endpoint read it: Google spells one "Gemini Models" here and nothing at all
// on the per-model view.
const googleSummaryGroup = (groupName: string, bucketName: string | undefined, bucketId: string): GroupSpec => {
    const gates = googleGates(groupName, bucketName, bucketId);
    if (sameGates(gates, GEMINI_GROUP.gates)) {
        const model = setAsideFor(groupName, bucketId);
        // Filed as Gemini's, one model's spent week would read as every Gemini model's.
        return model === undefined ? GEMINI_GROUP : { id: `google:${idWords(groupName)}`, label: groupName, gates: { models: [model] } };
    }
    if (sameGates(gates, THIRD_PARTY_GROUP.gates)) {
        return THIRD_PARTY_GROUP;
    }
    return { id: `google:${idWords(groupName) || "quota"}`, label: groupName, gates: "all" };
};

export const geminiUsageFromPayload = (payload: unknown, measuredAt: number = Date.now()): AccountUsage | undefined => {
    const body = asRecord(payload);
    const rawGroups = body?.[`groups`];
    if (!Array.isArray(rawGroups)) {
        return undefined;
    }
    const meters: MeterSpec[] = [];
    for (const [groupIndex, item] of rawGroups.entries()) {
        const group = asRecord(item);
        if (group === undefined || !Array.isArray(group[`buckets`])) {
            continue;
        }
        const groupName = asString(group[`displayName`] ?? group[`display_name`]) ?? `Google quota ${groupIndex + 1}`;
        for (const [bucketIndex, bucketItem] of group[`buckets`].entries()) {
            const bucket = asRecord(bucketItem);
            if (bucket === undefined) {
                continue;
            }
            const remainingRaw = bucket[`remainingFraction`] ?? bucket[`remaining_fraction`];
            const remainingNumber = asNumber(remainingRaw);
            if (remainingNumber === undefined) {
                continue;
            }
            // A trailing `%` string is on a 0..100 scale; every other reading is a 0..1 fraction, normalized before the
            // utilization inversion.
            const remaining = typeof remainingRaw === "string" && remainingRaw.trim().endsWith("%") ? remainingNumber / 100 : remainingNumber;
            const bucketName = asString(bucket[`displayName`] ?? bucket[`display_name`]);
            const bucketId = asString(bucket[`bucketId`] ?? bucket[`bucket_id`]) ?? `${groupIndex + 1}-${bucketIndex + 1}`;
            const resetsAt = resetFromIso(bucket[`resetTime`] ?? bucket[`reset_time`]);
            const period = googleBucketPeriod(asString(bucket[`window`]), bucketId, bucketName);
            meters.push({
                group: googleSummaryGroup(groupName, bucketName, bucketId),
                // Only a window of no stated length needs Google's name for it: the rest are named by their length and
                // group, where "Weekly Limit Remaining" beside "100% left" said one thing twice.
                label: period.periodSeconds === undefined ? (bucketName ?? groupName) : undefined,
                utilization: clampPercent((1 - remaining) * 100),
                resetsAt,
                ...period,
            });
        }
    }
    const groups = allowanceGroups(meters);
    return groups.length === 0 ? undefined : { groups, measuredAt };
};
