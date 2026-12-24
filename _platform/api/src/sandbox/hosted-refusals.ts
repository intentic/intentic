import type { HostedHours } from "@intentic/api-contract";
import { hostedTier } from "@intentic/constants";
import { ORPCError } from "@orpc/server";
import type { HostedBuildRefusal } from "./hosted/build/hosted-build.js";
import { HostedAppNotOurs, HostedNothingKept, HostedSlotsExhausted } from "./hosted/hosted.js";
import { HostedAtCapacity } from "./hosted/hosted-capacity.js";
import { HostedProvisionCancelled } from "./hosted/hosted-cleanup.js";
import type { HostedBudget } from "./hosted/hosted-usage.js";

// How the sandbox routes refuse a hosted machine on the wire: the status each build refusal maps to, and the sentences
// for spent hours, which a restart, a rollback, a new machine and a wake all say alike.

// Wire status per build refusal; `capacity` isn't the asker's fault, so it maps like provisioning does.
const REFUSAL_CODES = {
    off: `NOT_FOUND`,
    "no-machine": `NOT_FOUND`,
    mismatch: `CONFLICT`,
    invalid: `BAD_REQUEST`,
    busy: `TOO_MANY_REQUESTS`,
    daily: `TOO_MANY_REQUESTS`,
    ceiling: `TOO_MANY_REQUESTS`,
    budget: `PAYMENT_REQUIRED`,
    capacity: `SERVICE_UNAVAILABLE`,
} as const satisfies Record<HostedBuildRefusal, string>;

// PAYMENT_REQUIRED is this platform's own code, not oRPC's; the status must be set explicitly or oRPC's unknown-code
// fallback reports 500 for an ordinary, expected refusal.
export const paymentRequired = (message: string): ORPCError<`PAYMENT_REQUIRED`, undefined> => new ORPCError(`PAYMENT_REQUIRED`, { status: 402, message });

// The refusal for spent hours, in whichever kind the machine spends (hosted-usage.ts): whose, how many, and when they
// come back. Addressed to the owner where only the owner can be reading (a new machine, a restart), and to nobody in
// particular on a wake, since a guest waking a shared sandbox spends its owner's hours rather than their own.
export const hoursSpent = (budget: HostedBudget, reader: `owner` | `anyone`): string => {
    const hours = budget.allowanceMinutes / 60;
    if (budget.kind === `slot`) {
        return `this sandbox's ${hours} hours a month on its ${hostedTier(budget.tier).name} slot are used up; they come back on the 1st (UTC)`;
    }
    return reader === `owner`
        ? `your ${hours} free hosted hours for this month are used up; they come back on the 1st (UTC), or run it on your own computer, where nothing is metered`
        : `the ${hours} free hosted hours of this sandbox's owner are used up for this month; they come back on the 1st (UTC)`;
};

// The refusal's own sentence for `hours`; ISO on the wire, absent when the ceiling is the month's.
export const hoursOf = (budget: { allowanceMinutes: number; remainingMinutes: number; rampUntil?: Date }): HostedHours => {
    const hours: HostedHours = {
        allowance: Math.round(budget.allowanceMinutes / 60),
        remaining: Math.floor(budget.remainingMinutes / 60),
    };
    if (budget.rampUntil !== undefined) {
        hours.rampUntil = budget.rampUntil.toISOString();
    }
    return hours;
};

/* How a machine that could not be made or changed is refused on the wire, in the failure's own words; `fallback` for one
 * that carries none.
 *
 * No machine to give (hosted-capacity.ts) is never this caller's fault: SERVICE_UNAVAILABLE, not BAD_GATEWAY, since only
 * the first means come back or use another rung. Slots can be found taken only at the locked row write, by a concurrent
 * allocation or a plan with fewer slots than machines. An app holding a machine this platform did not make (hosted.ts
 * heldAppOf) is nobody's fault here, and nothing a retry changes until an operator says whose it is. */
export const machineRefusal = (error: unknown, fallback: string): ORPCError<string, unknown> => {
    if (error instanceof ORPCError) {
        return error;
    }
    const message = error instanceof Error ? error.message : fallback;
    if (error instanceof HostedAtCapacity) {
        return new ORPCError(`SERVICE_UNAVAILABLE`, { message });
    }
    if (error instanceof HostedSlotsExhausted) {
        return new ORPCError(`BAD_REQUEST`, { message });
    }
    if (error instanceof HostedProvisionCancelled || error instanceof HostedAppNotOurs || error instanceof HostedNothingKept) {
        return new ORPCError(`CONFLICT`, { message });
    }
    return new ORPCError(`BAD_GATEWAY`, { message });
};

export const buildRefusal = (code: HostedBuildRefusal, message: string): ORPCError<string, undefined> =>
    REFUSAL_CODES[code] === `PAYMENT_REQUIRED` ? paymentRequired(message) : new ORPCError(REFUSAL_CODES[code], { message });
