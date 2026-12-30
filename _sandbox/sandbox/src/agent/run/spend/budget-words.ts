import type { SubagentWait } from "@intentic/sandbox-contract/schemas/subagent-wait";
import { opt } from "../../../opt.js";
import type { Projection, WindowProjection } from "./budget.js";
import { type BudgetClaim, type BudgetForecast, PROBE_PATIENCE_MS } from "./budget-planner.js";

/* WHAT A PARENT READS OF THE FAN-OUT PLANNER: where its child went, why one waits, and what the provider still carries.
   Said as the outcome, never as figures for the parent to do arithmetic on: the listing printed "84% left" and a
   sentence that a fan-out of N spends N times as fast, and ten children went onto that one account anyway (2026-10-20).
   Every figure is the planner's estimate and is said as one ("about"). */

// "about 40 min", "about 2h 10m": as coarse as an estimate deserves.
const hoursWords = (hours: number): string => {
    const minutes = Math.max(1, Math.round(hours * 60));
    if (minutes < 90) {
        return `about ${String(minutes)} min`;
    }
    const whole = Math.floor(minutes / 60);
    const rest = Math.round((minutes - whole * 60) / 10) * 10;
    return rest === 0 || whole >= 10 ? `about ${String(whole)}h` : `about ${String(whole)}h ${String(rest)}m`;
};

const agentsWords = (count: number): string => (count === 1 ? `1 agent` : `${String(count)} agents`);

// "about 4 days ago": when a reading that no longer says anything of now was taken.
const agoWords = (at: number, now: number): string => {
    const hours = Math.max(0, (now - at) / 3_600_000);
    return hours < 36 ? `${hoursWords(hours)} ago` : `about ${String(Math.round(hours / 24))} days ago`;
};

const PATIENCE_WORDS = hoursWords(PROBE_PATIENCE_MS / 3_600_000);

const whose = (projection: Projection): string => projection.account.label ?? projection.account.id;

// "five-hour 26% left, reopens in about 1h 10m": a window as the words name it.
const windowWords = (window: WindowProjection): string => {
    const pool = window.window.pool ?? window.window.id;
    const reopens = window.window.resetsInHours === undefined ? `` : `, reopens in ${hoursWords(window.window.resetsInHours)}`;
    return `${pool} ${String(Math.round(window.window.leftPoints))}% left${reopens}`;
};

// One account's standing with one more child on it: its binding window, its load, and how long it lasts at that.
const standingWords = (projection: Projection, now: number = Date.now()): string => {
    const binding = projection.binding;
    const limit = projection.windows.find(({ window }) => window.maxAgents !== undefined)?.window.maxAgents;
    const recovery = limit === undefined ? "" : `, up to ${agentsWords(limit)} at once after the previous window ran out`;
    const load = `${agentsWords(projection.account.load.length)} on it now${recovery}`;
    if (projection.account.unreadSince !== undefined) {
        return `${whose(projection)} has no current reading of its allowance, the last taken ${agoWords(projection.account.unreadSince, now)} (${load})`;
    }
    if (binding === undefined) {
        return `${whose(projection)} (${load})`;
    }
    // How long it lasts is the prior's guess on an account nothing has measured, so it is not said there.
    const lasts = binding.full || binding.lastsHours === undefined || projection.account.unmeasured === true ? `` : `, lasting ${hoursWords(binding.lastsHours)} with one more`;
    return `${whose(projection)} ${windowWords(binding)} (${load}${lasts})`;
};

// The child measuring an account, where one is (budget.ts probedBy; empty only inside a count).
const probeOf = (projection: Projection): string | undefined => (projection.account.probedBy === undefined || projection.account.probedBy === `` ? undefined : projection.account.probedBy);

/** Why a child waits on the budget, and what starts it: for its spawn result and its pending row. With `moving`, for a
 *  child a parent asked to move onto the provider, which is not moved, so what would have started it is what to wait for. */
export const budgetHeldWords = (claim: Extract<BudgetClaim, { readonly go: false }>, lane: { readonly provider: string; readonly model: string }, moving = false): string => {
    const probing = claim.projections.filter((projection) => probeOf(projection) !== undefined);
    const short = claim.projections.filter((projection) => probeOf(projection) === undefined);
    if (short.length === 0 && probing.length > 0) {
        const probes = probing.map((projection) => `\`${probeOf(projection) ?? ``}\``).join(` or `);
        const first = `${probes}, the first ${lane.model} child on ${probing.map((projection) => whose(projection)).join(`, `)}`;
        const reason = `nothing here has measured that yet, so one goes first and the rest are planned from what it spent rather than all spending a guess at once`;
        return moving
            ? `${first}, has not yet shown what one costs of the allowance: ${reason}. Send it again naming ${lane.provider} once a reading shows what ${probes} spent (\`agents providers\` says how many more fit then), once it ends, or ${PATIENCE_WORDS} into it`
            : `it waits for ${first}, to show what one costs of the allowance: ${reason}. It starts by itself, as many at once as the measured figure leaves room for, when a reading shows what ${probes} spent (asked again every few minutes), when it ends, or ${PATIENCE_WORDS} into it if neither has`;
    }
    const measuring = probing.map((projection) => `\`${probeOf(projection) ?? ``}\` is measuring ${whose(projection)}`).join(`; `);
    const accounts = short.map((projection) => standingWords(projection)).join(`; `);
    const beside = probing.length === 0 ? `` : `; ${measuring}, which takes no second child until a reading shows what one costs`;
    const why = `no ${lane.provider} account carries one more ${lane.model} child through its allowance windows right now (${accounts}${beside})`;
    return moving
        ? `${why}. Send it again naming ${lane.provider} once one of the running ones ends, a reading shows room again, or the window that holds it reopens (\`agents providers\` says how many fit)`
        : `it waits for room: ${why}. It starts by itself, on the first account that can carry it, when one of the running ones ends, a reading shows room again, or the window that holds it reopens`;
};

/** The same hold as facts, for the child's row to draw (subagent-wait.ts): the child it goes after where every account is
 *  being measured, else each account's room. */
export const budgetWait = (claim: Extract<BudgetClaim, { readonly go: false }>, now: number = Date.now()): SubagentWait => {
    const probes = claim.projections.flatMap((projection) => probeOf(projection) ?? []);
    if (probes.length > 0 && probes.length === claim.projections.length) {
        return { on: "siblings", ids: probes };
    }
    return {
        on: "allowance",
        accounts: claim.projections.map((projection) => {
            const window = projection.binding?.window;
            return {
                name: whose(projection),
                running: projection.account.load.length,
                ...opt("leftPercent", window === undefined ? undefined : Math.round(Math.min(100, window.leftPoints))),
                ...opt("reopensAt", window?.resetsInHours === undefined ? undefined : Math.round(now + window.resetsInHours * 3_600_000)),
                ...opt("most", projection.binding?.full === true ? window?.maxAgents : undefined),
            };
        }),
    };
};

// What a probe's siblings do, for the words of the probe itself and of the listing.
const PROBE_RULE = `any siblings you start on it wait as pending until a reading shows what this one spent, then start as many at once as that leaves room for`;

// Why the planner took that account of those that carry the child (spend-order.ts), as its spawn result says it.
const standsFirst = ({ spend }: Projection): string => {
    switch (spend) {
        case "closing":
            return `which resets with much of it unspent unless it is used now`;
        case "paced":
            return `whose allowance refills within the day`;
        case "short":
        case undefined:
            return `the first to renew of those that carry it`;
    }
};

/** Where a child that goes was placed, when the planner placed it or let it go short; undefined for nothing worth saying. */
export const budgetPlacedWords = (claim: Extract<BudgetClaim, { readonly go: true }>): string | undefined => {
    const projection = claim.projection;
    if (projection === undefined) {
        return undefined;
    }
    const probe =
        claim.probe === true
            ? projection.account.unreadSince === undefined
                ? ` It goes first: nothing here has measured what a child costs of ${whose(projection)}'s allowance yet, so ${PROBE_RULE}.`
                : ` It goes first: ${whose(projection)}'s allowance has no current reading, so ${PROBE_RULE}.`
            : ``;
    if (claim.short === true) {
        return `It started on ${standingWords(projection)} although no account carries it through its windows: nothing else of yours runs on that provider, so it goes rather than wait on an estimate. Expect it to be stopped when the window empties.${probe}`;
    }
    if (claim.account === undefined) {
        return probe === `` ? undefined : probe.trim();
    }
    return `Placed on ${standingWords(projection)}, ${standsFirst(projection)}.${probe}`;
};

// How many more children start now, as the listing says it: the planner's count, or, where nothing has measured what a
// child costs of any account, the probe rule in its place, since a count multiplied from the prior is the guess it holds back.
const moreWords = (forecast: BudgetForecast, model: string, unmeasured: readonly Projection[]): string => {
    const probe = unmeasured.map(probeOf).find((id) => id !== undefined);
    if (unmeasured.length === forecast.projections.length && probe !== undefined) {
        return `\`${probe}\` is measuring what a ${model} child costs of it: any you start wait as pending until a reading shows that, then start as many as it leaves room for`;
    }
    if (forecast.more === 0) {
        return `no more ${model} children fit through their windows now: any you start wait as pending until room is back`;
    }
    if (unmeasured.length === forecast.projections.length) {
        return `nothing here has measured what a ${model} child costs of this allowance: the first you start goes alone, and the rest wait as pending until a reading shows what it spent, then start as many as that leaves room for`;
    }
    const beside = unmeasured.length === 0 ? `` : ` (${unmeasured.map((projection) => whose(projection)).join(`, `)} not measured yet, so one child at a time there)`;
    return `about ${String(forecast.more)} more ${model} children fit now${beside}; any past that wait as pending and start as room comes back`;
};

/** The provider's budget for children of a model, as the spawn listing says it. */
export const forecastWords = (forecast: BudgetForecast, model: string, now: number = Date.now()): string => {
    const each = forecast.projections.map((projection) => standingWords(projection, now)).join(`; `);
    const unmeasured = forecast.projections.filter((projection) => projection.account.unmeasured === true);
    return `budget: ${each}; ${moreWords(forecast, model, unmeasured)} (each estimated at ${hoursWords(forecast.plan.child.hours)} of work)`;
};
