import type { Services } from "../../composition.js";
import { judgedAccounts } from "../../usage/serviceability/serviceability.js";
import { type BudgetClaim, claimBudget, dropClaim } from "../run/spend/budget-planner.js";
import { budgetHeldWords, budgetPlacedWords } from "../run/spend/budget-words.js";
import type { ChildSpawnResult, ChildSpawnSpec } from "./children.js";
import { laneHeldNote } from "./child-words.js";
import { FAN_OUT, type HeldWait, type Lane, siblingNewsWords } from "./fan-out-governor.js";
import { noteSpawnedChild } from "./subagents.js";

/* WHAT THE FAN-OUT BUDGET SAYS OF ONE CHILD ABOUT TO START, as children.ts asks it: at the start its lane let through,
   and again each time the governor releases a held one. The planner (agent/run/spend/budget-planner.ts) places it on an
   account or holds it; this reads the accounts for it and puts the answer in the words its parent and its row read. */

// How old the provider's readings may be when a child is claimed against them, and how long a claim waits for a fresher
// one. Each endpoint's own read budget still bounds it (headroom.ts minAgeMs), so a fan-out of ten reads once.
const CLAIM_READING_MAX_AGE_MS = 5 * 60_000;
const CLAIM_READING_WAIT_MS = 3_000;

// A claim on the provider's accounts, each judged for the child's model with every other (serviceability.ts), on readings
// no older than CLAIM_READING_MAX_AGE_MS where the provider answers in time: a reading days old said nothing of now, and a
// child held behind a probe is planned from the reading taken after the probe spent (budget-planner.ts). A child its
// spec already names an account for is placed on that account alone, and kept there. A provider whose accounts read no
// figure goes as it always did; so does a claim that fails, since a budget is advice.
const claimFor = async (services: Services, childId: string, spec: ChildSpawnSpec): Promise<BudgetClaim> => {
    try {
        await services.headroom.refresh({ scope: { providers: [spec.provider] }, maxAgeMs: CLAIM_READING_MAX_AGE_MS, withinMs: CLAIM_READING_WAIT_MS });
        const all = await judgedAccounts(services, spec.provider, { id: spec.model });
        const accounts = spec.account === undefined ? all : all.filter((account) => account.id === spec.account);
        if (accounts.length === 0) {
            return { go: true };
        }
        // The child itself was counted as running by its lane's admission a moment ago.
        const childrenRunning = Math.max(0, FAN_OUT.runningOn(spec.provider) - 1);
        return await claimBudget(services, { provider: spec.provider, model: spec.model, accounts, childId, childrenRunning });
    } catch (error) {
        services.logger.warn({ err: error, childId, provider: spec.provider }, "subagents: the fan-out budget could not be read, the child starts unplanned");
        return { go: true };
    }
};

/** A start the budget let go: its spec with the account it was placed on, and what its parent hears of the placement. */
export interface Placed {
    readonly spec: ChildSpawnSpec;
    readonly note: string | undefined;
}

/** A start the budget holds: why, in the words its row and its parent read, and when the window that holds it reopens. */
export interface BudgetHeld {
    readonly held: string;
    readonly retryAt: number | undefined;
}

// The budget's answer for a child its lane let through; one it holds no longer counts as running on its provider.
const budgetGate = async (services: Services, childId: string, spec: ChildSpawnSpec, lane: Lane): Promise<Placed | BudgetHeld> => {
    const claim = await claimFor(services, childId, spec);
    if (!claim.go) {
        FAN_OUT.retract(childId);
        return { held: budgetHeldWords(claim, lane), retryAt: claim.retryAt };
    }
    const placed = claim.account === undefined || spec.account !== undefined ? spec : { ...spec, account: claim.account };
    return { spec: placed, note: budgetPlacedWords(claim) };
};

/** A start as it is first asked: by its lane (a canary still unanswered holds it), then by the budget. */
export const startGate = async (services: Services, childId: string, spec: ChildSpawnSpec, lane: Lane): Promise<Placed | BudgetHeld> => {
    const admission = FAN_OUT.admit(childId, lane);
    return admission.go ? budgetGate(services, childId, spec, lane) : { held: admission.reason, retryAt: undefined };
};

/** A held start the governor released, asked of the budget again: placed, or still waiting, its row saying why. */
export const releasedGate = async (services: Services, childId: string, spec: ChildSpawnSpec, lane: Lane): Promise<Placed | HeldWait> => {
    const gate = await budgetGate(services, childId, spec, lane);
    if (!("held" in gate)) {
        return gate;
    }
    noteSpawnedChild(services.conversations, childId, { status: "pending", summary: `Held: ${gate.held}.` });
    return { wait: true, retryAt: gate.retryAt };
};

/** A held start's spawn result: why it waits, and what its siblings on the provider just ran into. */
export const heldResult = (id: string, reason: string, lane: Lane): ChildSpawnResult => {
    const news = siblingNewsWords(FAN_OUT.news(lane.provider));
    return { ok: true, id, held: true, note: [laneHeldNote(id, reason), news].filter((part) => part !== undefined).join(" ") };
};

/**
 * Whether a child its parent moves onto another provider may run its next turn there now: undefined to go, counted as
 * running on the provider from here until that turn ends (children.ts settleChildTurn), else why not, in words for the
 * refusal. A move never asked the budget, and a parent moving four children off a spent provider sent all four at once
 * onto a Kimi window nothing had measured, which they emptied in ten minutes (2026-12-14). A move it would hold is not
 * held but refused, the child left where it is, since nothing yet keeps a follow-up waiting on a lane.
 */
export const moveGate = async (services: Services, childId: string, spec: ChildSpawnSpec): Promise<string | undefined> => {
    const lane: Lane = { provider: spec.provider, model: spec.model };
    FAN_OUT.adopt(childId, lane);
    const claim = await claimFor(services, childId, spec);
    if (claim.go) {
        return undefined;
    }
    FAN_OUT.retract(childId);
    return budgetHeldWords(claim, lane, true);
};

/** A move the budget let go whose turn did not start after all: no longer counted on the provider, nor measuring it. */
export const moveUndone = (childId: string): void => {
    FAN_OUT.retract(childId);
    dropClaim(childId);
};
