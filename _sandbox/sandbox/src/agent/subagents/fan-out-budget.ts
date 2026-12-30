import type { SubagentWait } from "@intentic/sandbox-contract/schemas/subagent-wait";
import { fleetOf } from "@intentic/sandbox-contract/models/plan-pools";
import { withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import type { Services } from "../../composition.js";
import { sendableAt } from "../../conversations/actor/limit-booking.js";
import { opt } from "../../opt.js";
import { ACCOUNTS_ALL, type AccountReach, accountReachAllows, keepingOff } from "../../secrets/credential-reach.js";
import type { ConversationTurn } from "../../seams/turn-starter.js";
import { judgedAccounts } from "../../usage/serviceability/serviceability.js";
import { routedTurn } from "../run/frames/limits/limit-cause.js";
import { type BudgetClaim, claimBudget, dropClaim } from "../run/spend/budget-planner.js";
import { budgetHeldWords, budgetPlacedWords, budgetWait } from "../run/spend/budget-words.js";
import type { ChildSpawnResult, ChildSpawnSpec } from "./children.js";
import { CHILDREN, childRerunHorizonMs, parentOf, SEATS, SEAT_LINE } from "./child-records.js";
import { spentAsked } from "./child-listing.js";
import { runsAs } from "./child-spec.js";
import { laneHeldNote } from "./child-words.js";
import { FAN_OUT, type HeldWait, type Lane, siblingNewsWords } from "./fan-out-governor.js";
import { delegationLimits } from "./starting/limits.js";
import { noteSpawnedChild } from "./subagents.js";

/* WHAT THE FAN-OUT BUDGET SAYS OF ONE CHILD ABOUT TO START, as children.ts asks it: at the start its lane let through,
   and again each time the governor releases a held one. The planner (agent/run/spend/budget-planner.ts) places it on an
   account or holds it; this reads the accounts for it and puts the answer in the words its parent and its row read. */

// How old the provider's readings may be when a child is claimed against them, and how long a claim waits for a fresher
// one. Each endpoint's own read budget still bounds it (headroom.ts minAgeMs), so a fan-out of ten reads once.
const CLAIM_READING_MAX_AGE_MS = 5 * 60_000;
const CLAIM_READING_WAIT_MS = 3_000;

type Route = Pick<ChildSpawnSpec, "provider" | "model" | "account" | "avoidAccounts">;
interface Spent {
    readonly spent: string;
    readonly reopensAt: number | undefined;
    // None it may run on, whatever they have left: `spent` names them, which the records of its model cannot.
    readonly keptOff?: true;
}

// The accounts a child may be placed on, by the one rule its turn is then held to (agent/run/decide/account-reach.ts):
// planned over every account, a child was named one its turn would refuse. Read off its parent until it has a
// conversation of its own, with what its spawn keeps it off added. A reach that could not be read narrows nothing here:
// the turn itself refuses, saying so.
const reachOfChild = async (services: Services, childId: string, spec: Route, parent: string | undefined): Promise<AccountReach> => {
    const opened = services.agents.entry(childId) !== undefined;
    const reach = await services.accountReach(opened ? childId : parent);
    if (reach.kind === "some" && reach.unreadable !== undefined) {
        return ACCOUNTS_ALL;
    }
    const held = reach.kind === "some" ? (reach.avoided ?? []) : [];
    return opened ? reach : keepingOff(reach, new Set([...held, ...(spec.avoidAccounts ?? [])]));
};

// A claim on the provider's accounts, each judged for the child's model with every other (serviceability.ts), on readings
// no older than CLAIM_READING_MAX_AGE_MS where the provider answers in time: a reading days old said nothing of now, and a
// child held behind a probe is planned from the reading taken after the probe spent (budget-planner.ts). A child its
// spec already names an account for is placed on that account alone, and kept there, unless it now keeps off it. A
// provider whose accounts read no figure goes as it always did; so does a claim that fails, since a budget is advice.
const claimFor = async (
    services: Services,
    childId: string,
    spec: Route,
    // `parent`: who spawns it, which its record says only once it is let start.
    { laneCounted = true, parent = parentOf(services.conversations, childId) }: { readonly laneCounted?: boolean; readonly parent?: string | undefined } = {},
): Promise<BudgetClaim | Spent> => {
    try {
        await services.headroom.refresh({ scope: { providers: [spec.provider] }, maxAgeMs: CLAIM_READING_MAX_AGE_MS, withinMs: CLAIM_READING_WAIT_MS });
    } catch (error) {
        services.logger.warn({ err: error, childId, provider: spec.provider }, "subagents: could not refresh the allowance, checking the readings on file");
    }
    try {
        const [every, reach] = await Promise.all([judgedAccounts(services, spec.provider, { id: spec.model }), reachOfChild(services, childId, spec, parent)]);
        const all = every.filter((account) => accountReachAllows(reach, spec.provider, account.id));
        if (all.length === 0 && every.length > 0) {
            return { spent: `${spec.provider}/${spec.model} has no account this child may run on: ${every.map((account) => `"${account.label}"`).join(", ")} ${every.length === 1 ? "is" : "are"} kept off or not given`, reopensAt: undefined, keptOff: true };
        }
        const named = all.filter((account) => account.id === spec.account);
        const accounts = named.length === 0 && (spec.account === undefined || every.some((account) => account.id === spec.account)) ? all : named;
        if (accounts.length === 0) {
            return { go: true };
        }
        // A sibling may have spent the window since preflight. Read this *after* the refresh, including
        // for starts restored after a restart. No ready account would otherwise mean an unmetered start.
        const capacity = fleetOf(accounts.map((account) => account.facts), new Map(accounts.map((account) => [account.id, account.state])));
        if (capacity.kind === "spent" && spec.model !== "") {
            return { spent: `${spec.provider}/${spec.model} has no available account`, reopensAt: capacity.reopensAt };
        }
        // A start or move already counts on its lane. An automatic resume is adopted only at run.started.
        const childrenRunning = Math.max(0, FAN_OUT.runningOn(spec.provider) - (laneCounted ? 1 : 0));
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

/** A start the budget or its lane holds: why, in the words its parent reads and as its row draws it, and when the window
 *  that holds it reopens. */
export interface BudgetHeld {
    readonly held: string;
    readonly waits: SubagentWait;
    readonly retryAt: number | undefined;
}

interface Refused {
    readonly refused: string;
}

// The budget's answer for a child its lane let through; one it holds no longer counts as running on its provider.
const budgetGate = async (services: Services, childId: string, spec: ChildSpawnSpec, parent?: string): Promise<Placed | BudgetHeld | Refused> => {
    const claim = await claimFor(services, childId, spec, { parent });
    if ("spent" in claim) {
        FAN_OUT.retract(childId);
        const horizon = childRerunHorizonMs(services.conversations, childId);
        if (claim.reopensAt === undefined || horizon === undefined || claim.reopensAt * 1000 - Date.now() > horizon) {
            // Handed back to its parent, which places the task elsewhere: in the preflight's words, which say where there is room.
            return { refused: (claim.keptOff === true ? undefined : await spentAsked(services, spec)) ?? claim.spent };
        }
        const retryAt = sendableAt(claim.reopensAt);
        return { held: `${claim.spent}. It will retry after ${new Date(retryAt).toISOString()}`, waits: { on: "allowance", accounts: [], at: retryAt }, retryAt };
    }
    if (!claim.go) {
        FAN_OUT.retract(childId);
        return { held: budgetHeldWords(claim, spec), waits: budgetWait(claim), retryAt: claim.retryAt };
    }
    const placed = claim.account === undefined ? spec : { ...spec, account: claim.account };
    return { spec: placed, note: budgetPlacedWords(claim) };
};

/** A start as it is first asked: by its lane (a canary still unanswered holds it), then by the budget. */
export const startGate = async (services: Services, parent: string, childId: string, spec: ChildSpawnSpec, lane: Lane): Promise<Placed | BudgetHeld | Refused> => {
    const admission = FAN_OUT.admit(childId, lane);
    return admission.go ? budgetGate(services, childId, spec, parent) : { held: admission.reason, waits: { on: "siblings", ids: [admission.behind] }, retryAt: undefined };
};

// A long memory wait can outlive both a claim and the allowance it reserved. Replace the old
// reservation so this child cannot count against itself, including as an unmeasured account's probe.
export const recheckStart = (services: Services, childId: string, spec: ChildSpawnSpec): Promise<Placed | BudgetHeld | Refused> => {
    dropClaim(childId);
    return budgetGate(services, childId, spec);
};

/** A held start the governor released, asked of the budget again: placed, or still waiting, its row saying why. Only the
 *  first of a line is asked, so the rows behind it are told what it waits for now, and their place: on 2026-12-23 three
 *  starts behind another conversation's still read "90% left" once the account was at 58%. */
export const releasedGate = async (services: Services, childId: string, spec: ChildSpawnSpec): Promise<Placed | HeldWait | Refused> => {
    const gate = await budgetGate(services, childId, spec);
    if (!("held" in gate)) {
        return gate;
    }
    noteSpawnedChild(services.conversations, childId, { status: "pending", summary: `Held: ${gate.held}.`, waits: gate.waits });
    for (const [index, behind] of FAN_OUT.waiting({ provider: spec.provider, model: spec.model }).entries()) {
        const place = index === 0 ? "1 start is" : `${String(index + 1)} starts are`;
        noteSpawnedChild(services.conversations, behind, { status: "pending", summary: `Held: ${place} ahead of it in line, and the first waits: ${gate.held}.`, waits: gate.waits });
    }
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
    if (!("spent" in claim) && claim.go) {
        return undefined;
    }
    FAN_OUT.retract(childId);
    return "spent" in claim ? claim.spent : budgetHeldWords(claim, lane, true);
};

/** A move the budget let go whose turn did not start after all: no longer counted on the provider, nor measuring it. */
export const moveUndone = (childId: string): void => {
    FAN_OUT.retract(childId);
    dropClaim(childId);
};

// A reset makes a paused child eligible. Claim against the same budget as a new child before spending
// its booking, so a group of interrupted siblings cannot all restart on the same fresh allowance.
export const claimChildResume = async (
    services: Services,
    turn: ConversationTurn,
): Promise<{ go: false } | { go: true; account?: string; finish?: (started: boolean) => void }> => {
    const id = turn.conversationId;
    const records = services.conversations.holdings(CHILDREN);
    const kid = records.get(id);
    const parent = parentOf(services.conversations, id);
    if (kid === undefined || parent === undefined) {
        return { go: true };
    }
    if (kid.turn !== undefined) {
        return { go: false };
    }
    const { agent: provider, harness } = withRuntimeDefaults(turn);
    // A routed turn carries a label such as "codex-subscription". No individual account has that ID.
    const runs = runsAs(services.agents, id, kid);
    const account = routedTurn(provider, harness) ? undefined
        : turn.account ?? (provider === runs.provider ? services.agents.entry(id)?.profile.account ?? runs.account : undefined);
    const route = { provider, model: turn.model || runs.model, ...opt("account", account) };
    const claim = await claimFor(services, id, route, { laneCounted: false });
    if ("spent" in claim || !claim.go) {
        return { go: false };
    }
    const seats = services.conversations.holdings(SEATS);
    const ledger = seats.get(parent) ?? { live: 0, total: 0 };
    if (records.get(id) !== kid || kid.turn !== undefined || ledger.live >= delegationLimits(services.conversations).atOnce) {
        dropClaim(id);
        return { go: false };
    }
    // Reserve a live seat only. Adoption takes it over without charging a second lifetime turn.
    seats.hold(parent, parent, { ...ledger, live: ledger.live + 1 });
    kid.resumeSeat = true;
    const finish = (started: boolean): void => {
        if (!started) {
            dropClaim(id);
        }
        if (kid.resumeSeat) {
            kid.resumeSeat = false;
            const current = seats.get(parent);
            if (current !== undefined) {
                seats.hold(parent, parent, { ...current, live: Math.max(0, current.live - 1) });
                SEAT_LINE.freed(parent);
            }
        }
    };
    return { go: true, ...opt("account", claim.account), finish };
};
