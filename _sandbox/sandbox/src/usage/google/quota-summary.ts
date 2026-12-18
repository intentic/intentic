import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import {
    allowanceGroups,
    GOOGLE_GEMINI_GROUP,
    GOOGLE_THIRD_PARTY_GROUP,
    type GroupSpec,
    idWords,
    type MeterSpec,
    sameGates,
} from "@intentic/sandbox-contract/models/plan-pools";
import { GOOGLE_THIRD_PARTY_GATES, googleBucketPeriod, googleGates } from "./model-pools.js";
import { asNumber, asRecord, asString, clampPercent, resetFromIso } from "../payload.js";

// Google's quota summary (`retrieveUserQuotaSummary`): named groups of buckets, each with the fraction left, its reset,
// and the window it meters. Each bucket is filed under the allowance group its words gate (the Gemini models, the
// third-party ones, else a group of its own named after it); the per-model view (model-pools.ts) fills in what it omits.

const googleSummaryGroup = (groupName: string, bucketName: string | undefined, bucketId: string): GroupSpec => {
    const gates = googleGates(groupName, bucketName, bucketId);
    if (sameGates(gates, googleGates("gemini"))) {
        return { id: GOOGLE_GEMINI_GROUP, label: groupName, gates };
    }
    if (sameGates(gates, GOOGLE_THIRD_PARTY_GATES)) {
        return { id: GOOGLE_THIRD_PARTY_GROUP, label: groupName, gates };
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
            meters.push({
                group: googleSummaryGroup(groupName, bucketName, bucketId),
                label: bucketName === undefined || bucketName === groupName ? groupName : `${groupName} · ${bucketName}`,
                utilization: clampPercent((1 - remaining) * 100),
                resetsAt,
                ...googleBucketPeriod(asString(bucket[`window`]), bucketId, bucketName),
            });
        }
    }
    const groups = allowanceGroups(meters);
    return groups.length === 0 ? undefined : { groups, measuredAt };
};
