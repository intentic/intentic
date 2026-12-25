import { providerTraits } from "@intentic/sandbox-contract/models/providers/provider-traits";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { UsageWindow } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { gatingWindows, groupOfWindow, type ServiceFacts, windowPeriod } from "@intentic/sandbox-contract/models/plan-pools";
import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";
import { poolName, poolRunOut, type RunOut, type RunOuts } from "../../../usage/run-outs.js";
import type { JudgedAccount } from "../../../usage/serviceability/serviceability.js";
import { runningOn, type TurnPulse, turnPulseOf } from "../turn/turn-pulse.js";
import { type BudgetAccount, type BudgetWindow, capacity, type ChildCost, choose, leastShort, project, type Projection } from "./budget.js";
import { POOL_ACCOUNT } from "./burn-rates.js";
import { turnRate } from "./token-meter.js";
import { SUBAGENT_RESERVE_PERCENT } from "../../subagents/starting/limits.js";

/* THE FAN-OUT PLANNER: where a child goes, and whether it goes now, read off what the accounts can carry.

   The projection is budget.ts's; this gathers what it projects from. The accounts the serviceability rule calls ready
   with room (judged by its caller through serviceability.ts, every account of the provider together, so the planner
   never runs the rule on a subset of the facts itself), each window the model spends with what one of its points costs
   (learned per account, burn-rates.ts, else a prior); what runs on each account now (every turn of this sandbox's, read off its pulse, at the rate the meter
   measured once it ran long enough to have one, else its model's pace), and the children this planner placed whose
   turns have not begun yet; and what one more child of the model costs.

   Claude is the provider whose readings this projects, so a Claude child is PLACED: the account rides on its spec, and its
   conversation keeps it. Another provider whose accounts a turn can name (Cursor, Devin, the minted keys, a vendor CLI's
   sign-ins) publishes no reading to project, so its child is placed by the turn's own rule as it plans (placement.ts
   unnamedPlacement). A routed provider's requests are each placed by the daemon's gateway (translator-gateway.ts), which
   no turn is bound to, so its ready accounts are judged as one pool, and a child is only admitted or held.

   Among the accounts that carry a child, it goes on the one whose allowance renews first (budget.ts choose), steady
   accounts before flapping ones; a turn naming no account, and a turn moved off an account that cannot serve it, are
   placed the same way (pickAccount, read through agent/providers/accounts/placement.ts).

   Claims are made one at a time per provider: a fan-out of ten spawns in a few seconds, and each must see the ones
   before it, or ten reads of the same figure send ten children to the same account, which is the failure this is for.

   Where no window an account (or a routed provider's pool) spends has a learned cost per point, the projection is the
   prior's guess, and the account takes one child at a time, its probe (budget.ts): the rest wait as pending until a
   reading after the probe teaches the figure (burn-wiring.ts asks the held ones again as each reading lands), the probe
   ends, or it has run PROBE_PATIENCE_MS without a reading teaching anything, which is what a cheap child looks like.
   A provider whose allowance was read once but has no current reading (every window past its reset) is judged the same
   way, as one pool with no figure: on 2026-12-14 Kimi's last reading was four days old, the listing called it "not
   metered", and four children went at once onto a five-hour window they emptied in ten minutes. */

// What a turn spends an hour where nothing was learned of its model: an Opus child at extra-high effort, its helpers
// included, measured at 6M-13M on 2026-10-20 (agent/run/spend/burn-weight.ts's unit), 9M on average.
const PRIOR_TOKENS_PER_AGENT_HOUR = 9_000_000;
// Points of a five-hour window one such agent spends an hour where nothing was learned of the account: 84 points went in
// 62 minutes under about 10.5 of them (2026-10-20). A longer window spends fewer of its points an hour: the same agents
// moved the weekly one about one point an hour, which the exponent fits.
const PRIOR_FIVE_HOUR_POINTS = 8;
const PERIOD_EXPONENT = 0.6;
// A model whose name says it is a small one is priced at a share of that, until its own pace is learned.
const SMALL_MODEL = /haiku|flash|mini|nano|luna|lite/iu;
const MID_MODEL = /sonnet|terra|medium/iu;
// How long a child is expected to run where nothing was learned of its model: those children ran about an hour and a half.
const PRIOR_CHILD_HOURS = 1.5;
const CHILD_HOURS_BOUNDS = { least: 0.25, most: 4 };
// A turn past its model's estimate is still running, for nobody knows how long: it is planned as having this share of the
// estimate to go. Counted as the whole of a new child's, each nearly finished turn once held room for three more hours.
const OUTLASTED_SHARE = 0.5;
// Below this, a running turn's measured rate is a burst (its opening cache write), and its model's pace stands in.
const MEASURED_AFTER_MS = 10 * 60_000;
// A placed child counts on its account until its turn's pulse appears, at most this long.
const COMMITTED_FOR_MS = 15 * 60_000;
// A turn placed as it plans (notePlaced) counts on its account until its runtime starts, at most this long: planning and
// the runtime's start are seconds apart, and a turn refused in between must not count for a quarter of an hour.
const PLACED_FOR_MS = 2 * 60_000;
// A pulse stamped this much before its claim is still the claimed turn's: the two clocks are read a moment apart.
const CLOCK_SLACK_MS = 1_000;
// How long a probe holds its account's other children back with no reading having taught a figure: past this, what it
// spent moved the window too little to read (whole-percent readings, MIN_POINTS), and one more child may go to probe.
export const PROBE_PATIENCE_MS = 20 * 60_000;
// How long an account must last, with everything on it and the turn moved there, for a turn whose own account reopens to
// move onto it (cutShort): under this the move buys little more than the cache it writes again.
const MOVE_LASTS_HOURS = 0.25;
// How soon a child held behind a probe asks again by itself; a reading landing asks sooner (burn-wiring.ts).
const PROBE_RECHECK_MS = 5 * 60_000;

const priorPointsPerAgentHour = (window: Pick<UsageWindow, "periodSeconds">): number => {
    const period = windowPeriod(window);
    return period === undefined ? 1 : PRIOR_FIVE_HOUR_POINTS * (5 / Math.max(1 / 60, period.seconds / 3_600)) ** PERIOD_EXPONENT;
};

// The rate this window's last run-out shows (run-outs.ts poolRunOut, so never another pool's: 2026-11-08), where it
// named when the window opened: 100 points under its agents in the hours it lasted. Bounded by the generic prior's
// quarter and four times it, since the count of agents is only this sandbox's, at the moment it ran out.
const runOutPointsPerAgentHour = (window: UsageWindow, runOut: RunOut | undefined): number | undefined => {
    const agents = runOut === undefined ? 0 : Object.values(runOut.models).reduce((sum, count) => sum + count, 0);
    if (runOut?.openedAt === undefined || agents === 0) {
        return undefined;
    }
    const hours = Math.max(0.1, (runOut.at - runOut.openedAt) / 3_600_000);
    const generic = priorPointsPerAgentHour(window);
    return Math.min(generic * 4, Math.max(generic / 4, 100 / (agents * hours)));
};

const modelShare = (model: string | undefined): number => (model === undefined ? 1 : SMALL_MODEL.test(model) ? 0.3 : MID_MODEL.test(model) ? 0.6 : 1);

export type PlannerDeps = Pick<Services, "burnRates" | "runOuts">;

/** One account as a plan reads it: its facts, its verdict on the plan's model, and its flapping mark (serviceability.ts). */
export type PlanAccount = Pick<JudgedAccount, "id" | "state" | "flapping" | "facts">;

/**
 * What a plan is asked about: a provider, the model its child runs, and the accounts it may place on, each judged for that
 * model by the serviceability rule with every other account of the provider (serviceability.ts judgedAccounts).
 */
export interface PlanInput {
    readonly provider: AgentProvider;
    readonly model: string;
    readonly accounts: readonly PlanAccount[];
}

interface Committed {
    readonly provider: string;
    readonly account: string | undefined;
    readonly cost: ChildCost;
    readonly at: number;
    // How long it counts with no pulse of its turn: COMMITTED_FOR_MS for a claimed child, PLACED_FOR_MS for a placed turn.
    readonly forMs: number;
}

// The children placed whose turns have not begun yet, and the turns placed as they plan whose runtimes have not started
// yet, by conversation id (a child's id is its conversation's).
const committed = new Map<string, Committed>();

interface Probe {
    readonly provider: string;
    // The BudgetAccount it measures: an account's id, or the provider's for a pool.
    readonly account: string;
    readonly at: number;
}

// The children sent to measure an account nothing had measured, by child id, until each one's turn ends (dropClaim).
const probes = new Map<string, Probe>();

// The child still measuring this account, within its patience.
const probeOn = (provider: string, account: string, now: number): string | undefined =>
    [...probes].find(([, probe]) => probe.provider === provider && probe.account === account && now - probe.at < PROBE_PATIENCE_MS)?.[0];

// An account whose every window is priced by the prior is unmeasured, and holds back while its probe runs.
const probed = (provider: string, account: BudgetAccount, now: number): BudgetAccount => {
    if (account.unreadSince === undefined && (account.windows.length === 0 || account.windows.some((window) => window.measured === true))) {
        return account;
    }
    return { ...account, unmeasured: true, ...opt("probedBy", probeOn(provider, account.id, now)) };
};

// One claim at a time per provider.
const chains = new Map<string, Promise<unknown>>();

const serialized = <T>(provider: string, run: () => Promise<T>): Promise<T> => {
    const before = chains.get(provider) ?? Promise.resolve();
    const next = before.then(run, run);
    // allow(silent-catch): the caller is handed `next` itself and hears its failure; the chain only orders the next claim.
    chains.set(provider, next.catch(() => undefined));
    return next;
};

/**
 * What a child of this model is expected to spend an hour, and for how long: on the turn it opens with, the one a new
 * child is placed for, unless `opening` is false (burn-rates.ts learns the two apart).
 */
export const childCostOf = (deps: Partial<Pick<PlannerDeps, "burnRates">>, provider: string, model: string | undefined, opening = true): ChildCost => {
    const pace = model === undefined ? undefined : deps.burnRates?.modelPace(provider, model);
    const hours = (opening ? pace?.opening?.hours : pace?.childHours) ?? PRIOR_CHILD_HOURS;
    return {
        tokensPerHour: (opening ? pace?.opening?.tokensPerHour : undefined) ?? pace?.tokensPerHour ?? PRIOR_TOKENS_PER_AGENT_HOUR * modelShare(model),
        hours: Math.min(CHILD_HOURS_BOUNDS.most, Math.max(CHILD_HOURS_BOUNDS.least, hours)),
    };
};

// Every turn of this sandbox's on the provider: each whose runtime runs now, and each placed (a claimed child, a turn
// placed as it planned) whose runtime has not started yet. A claim whose turn began (and is counted by its pulse while it
// runs), or that never did in time, has done its work and is dropped as it is found.
const turnsOn = (provider: string, now: number): { readonly running: readonly TurnPulse[]; readonly placed: readonly Committed[] } => {
    const running = runningOn(provider);
    const pulsing = new Set(running.map((pulse) => pulse.conversationId));
    const placed: Committed[] = [];
    for (const [conversationId, claim] of committed) {
        const began = (turnPulseOf(conversationId)?.startedAt ?? Number.NEGATIVE_INFINITY) >= claim.at - CLOCK_SLACK_MS;
        if (began || now - claim.at > claim.forMs) {
            committed.delete(conversationId);
        } else if (claim.provider === provider && !pulsing.has(conversationId)) {
            placed.push(claim);
        }
    }
    return { running, placed };
};

// Keep each turn's horizon alongside its rate. Charging all the work at the new child's duration let a
// fifteen-minute Sonnet estimate release room already promised to much longer Opus tasks (2026-12-19).
type AccountLoad = ReadonlyMap<string | undefined, readonly ChildCost[]>;

const loadByAccount = (deps: Pick<PlannerDeps, "burnRates">, provider: string, now: number): AccountLoad => {
    const load = new Map<string | undefined, ChildCost[]>();
    const add = (account: string | undefined, cost: ChildCost): void => {
        const here = load.get(account) ?? [];
        here.push(cost);
        load.set(account, here);
    };
    const { running, placed } = turnsOn(provider, now);
    for (const pulse of running) {
        const measured = turnRate(pulse.conversationId, now);
        const estimate = childCostOf(deps, provider, pulse.model, pulse.opening === true);
        const elapsed = Math.max(0, now - pulse.startedAt) / 3_600_000;
        add(pulse.account, {
            tokensPerHour: measured !== undefined && measured.observedMs >= MEASURED_AFTER_MS ? measured.tokensPerHour : estimate.tokensPerHour,
            hours: Math.max(estimate.hours * OUTLASTED_SHARE, estimate.hours - elapsed),
        });
    }
    for (const claim of placed) {
        add(claim.account, claim.cost);
    }
    return load;
};

/**
 * How many of this sandbox's turns are on each of the provider's accounts now: running, or placed and about to start
 * (turnsOn). What a pick between accounts it cannot tell apart otherwise spreads by (placement.ts leastBusyFirst).
 */
export const turnsByAccount = (provider: string, now: number = Date.now()): ReadonlyMap<string, number> => {
    const { running, placed } = turnsOn(provider, now);
    const counts = new Map<string, number>();
    for (const account of [...running.map((pulse) => pulse.account), ...placed.map((claim) => claim.account)]) {
        if (account !== undefined) {
            counts.set(account, (counts.get(account) ?? 0) + 1);
        }
    }
    return counts;
};

/**
 * A turn of `conversationId` placed on `account` as it plans: counted there from now (turnsByAccount, and the load a
 * plan reads) until its runtime starts, so the next turn placed in the same moment sees it. A pulse appears only once a
 * runtime starts, seconds after its account was picked, and ten subagents spawned at once were each placed in those
 * seconds on the same account (2026-10-29, Devin's). Replaces a claim the planner made for the same child.
 */
export const notePlaced = (
    deps: Partial<Pick<PlannerDeps, "burnRates">>,
    turn: { readonly conversationId: string; readonly provider: string; readonly model: string | undefined; readonly account: string },
    now: number = Date.now(),
): void => {
    committed.set(turn.conversationId, {
        provider: turn.provider,
        account: turn.account,
        cost: childCostOf(deps, turn.provider, turn.model),
        at: now,
        forMs: PLACED_FOR_MS,
    });
};

// A short window that interrupted several turns early gets one recovery period. On 2026-12-19 the
// forecast offered 18 more children after a reset. The next two windows lasted 34 and 42 minutes.
// One spent over most of its period was used, not overrun: 2026-12-23 an account whose window had
// lasted all five hours was still held to two agents for the next five.
const recoveryLimit = (last: RunOut | undefined, seconds: number | undefined, now: number): number | undefined => {
    if (last?.reopensAt === undefined || seconds === undefined || seconds > 5 * 3_600) {
        return undefined;
    }
    if (last.openedAt !== undefined && last.at - last.openedAt >= (seconds * 1000) / 2) {
        return undefined;
    }
    const sinceReset = now / 1000 - last.reopensAt;
    const active = Object.values(last.models).reduce((sum, count) => sum + count, 0);
    return sinceReset >= 0 && sinceReset < seconds && active > 1 ? 2 : undefined;
};

// One window as the projection reads it: a window whose reset has passed has reopened, whatever its last reading said.
// `learnedAs` is the account its cost per point is learned under: the account's own, or POOL_ACCOUNT for a routed pool.
const budgetWindow = (
    deps: Pick<PlannerDeps, "burnRates">,
    input: { provider: string; learnedAs: string; runOuts: RunOuts; groupLabel?: string | undefined },
    window: UsageWindow,
    now: number,
): BudgetWindow => {
    const learned = deps.burnRates.tokensPerPoint(input.provider, input.learnedAs, window.id);
    const last = poolRunOut(input.runOuts, input.provider, window, input.learnedAs === POOL_ACCOUNT ? undefined : input.learnedAs);
    const pointsPerAgentHour = runOutPointsPerAgentHour(window, last) ?? priorPointsPerAgentHour(window);
    const resetsInHours = window.resetsAt === undefined ? undefined : (window.resetsAt * 1000 - now) / 3_600_000;
    const reopened = resetsInHours !== undefined && resetsInHours <= 0;
    const period = windowPeriod(window);
    return {
        ...opt("maxAgents", recoveryLimit(last, period?.seconds, now)),
        id: window.id,
        ...opt("pool", poolName({ label: window.label ?? input.groupLabel, periodSeconds: window.periodSeconds })),
        leftPoints: reopened ? 100 : Math.max(0, 100 - window.utilization),
        ...opt("resetsInHours", reopened ? (period === undefined ? undefined : period.seconds / 3_600) : resetsInHours),
        tokensPerPoint: learned ?? PRIOR_TOKENS_PER_AGENT_HOUR / pointsPerAgentHour,
        measured: learned !== undefined,
        ...opt("periodHours", period === undefined ? undefined : period.seconds / 3_600),
    };
};

/** The provider's accounts as the projection reads them, and whether a child on it is placed on one. */
export interface PlanAccounts {
    readonly accounts: readonly BudgetAccount[];
    // Claude's: the sandbox picks the account, so a child is placed on one. A routed provider's ready accounts are one pool.
    readonly placed: boolean;
    readonly child: ChildCost;
    readonly reserve: number;
}

const planAccounts = async (deps: PlannerDeps, input: PlanInput, now: number = Date.now()): Promise<PlanAccounts> => {
    await deps.burnRates.ready();
    // allow(silent-catch): an unreadable run-out record only costs the planner a prior; the generic one stands.
    const runOuts = await deps.runOuts.read().catch((): RunOuts => ({}));
    const model = { id: input.model };
    const ready = input.accounts.filter((account) => account.state.kind === "ready" && account.state.room > 0);
    const load = loadByAccount(deps, input.provider, now);
    const child = childCostOf(deps, input.provider, input.model);
    const placed = providerTraits(input.provider)?.childPlacement === "per-account";
    const reserve = SUBAGENT_RESERVE_PERCENT;
    if (placed) {
        const accounts = ready.map(({ facts: reading, flapping }): BudgetAccount => {
            return {
                id: reading.account,
                ...opt("label", reading.label),
                windows: gatingWindows(reading.usage, model).map((window) =>
                    budgetWindow(deps, { provider: input.provider, learnedAs: reading.account, runOuts, groupLabel: groupOfWindow(reading.usage, window.id)?.label }, window, now),
                ),
                load: load.get(reading.account) ?? [],
                ...opt("flapping", flapping),
            };
        });
        if (accounts.length > 0) {
            return { accounts: accounts.map((account) => probed(input.provider, account, now)), placed, child, reserve };
        }
    } else if (ready.length > 0) {
        return { accounts: [probed(input.provider, pooled(deps, input, ready.map((account) => account.facts), load, runOuts, now), now)], placed, child, reserve };
    }
    const unread = unreadPool(input, load, now);
    return { accounts: unread === undefined ? [] : [probed(input.provider, unread, now)], placed, child, reserve };
};

// The provider's accounts as one with no figure, where none is ready but one was read for this model once and every
// window of that reading has closed since (plan-pools.ts usageAt): its allowance is there, and unread.
const unreadPool = (input: PlanInput, load: AccountLoad, now: number): BudgetAccount | undefined => {
    const lapsed = input.accounts.filter((account) => account.state.kind === "unknown" && gatingWindows(account.facts.usage, { id: input.model }).length > 0);
    if (lapsed.length === 0) {
        return undefined;
    }
    const readAt = Math.max(...lapsed.map((account) => account.facts.usage?.measuredAt ?? 0));
    return { id: input.provider, windows: [], load: [...load.values()].flat(), unreadSince: readAt };
};

// A routed provider's ready accounts as one: each window's points summed across them, its reset the latest of theirs.
const pooled = (
    deps: Pick<PlannerDeps, "burnRates">,
    input: PlanInput,
    ready: readonly ServiceFacts[],
    load: AccountLoad,
    runOuts: RunOuts,
    now: number,
): BudgetAccount => {
    const byId = new Map<string, BudgetWindow>();
    for (const reading of ready) {
        for (const window of gatingWindows(reading.usage, { id: input.model })) {
            const one = budgetWindow(
                deps,
                { provider: input.provider, learnedAs: POOL_ACCOUNT, runOuts, groupLabel: groupOfWindow(reading.usage, window.id)?.label },
                window,
                now,
            );
            const kept = byId.get(window.id);
            byId.set(
                window.id,
                kept === undefined
                    ? one
                    : {
                          ...kept,
                          leftPoints: kept.leftPoints + one.leftPoints,
                          ...opt("resetsInHours", Math.max(kept.resetsInHours ?? 0, one.resetsInHours ?? 0) || undefined),
                      },
            );
        }
    }
    return { id: input.provider, windows: [...byId.values()], load: [...load.values()].flat() };
};

/** What a claim answers: the child goes (on this account, where it is placed), or waits, with why and when to ask again. */
export type BudgetClaim =
    // `probe`: it goes alone onto an account nothing has measured, and its siblings wait for what it spends.
    | { readonly go: true; readonly account?: string; readonly projection?: Projection; readonly short?: true; readonly probe?: true }
    | { readonly go: false; readonly projections: readonly Projection[]; readonly retryAt?: number };

// The soonest a window that decided a refusal reopens, epoch ms: when a held start is worth asking about again. One held
// behind a probe asks again within PROBE_RECHECK_MS, by when a reading may have taught the figure or its patience run out.
const soonestReopening = (projections: readonly Projection[], now: number): number | undefined => {
    const hours = projections.flatMap((projection) => projection.windows.filter((window) => !window.fits).flatMap((window) => (window.window.resetsInHours === undefined ? [] : [window.window.resetsInHours])));
    const reopens = hours.length === 0 ? undefined : now + Math.max(0, Math.min(...hours)) * 3_600_000 + 60_000;
    const probing = projections.some((projection) => projection.account.probedBy !== undefined);
    return probing ? Math.min(reopens ?? Number.POSITIVE_INFINITY, now + PROBE_RECHECK_MS) : reopens;
};

export interface ClaimInput extends PlanInput {
    readonly childId: string;
    // With no sibling, an uncertain or distant reset need not hold up the only child.
    readonly childrenRunning: number;
}

/**
 * Whether a child may start now, and where. A child that goes is counted on its account from this moment, so the next
 * claim on the provider sees it; `drop` takes it back when its start fails.
 */
export const claimBudget = (deps: PlannerDeps, input: ClaimInput, now: () => number = Date.now): Promise<BudgetClaim> =>
    serialized(input.provider, async () => {
        const at = now();
        const plan = await planAccounts(deps, input, at);
        if (plan.accounts.length === 0) {
            // Nothing ready reads a figure: the old path decides (the spent gate, the credential's own pick).
            return { go: true };
        }
        const best = choose(plan.accounts, plan.child, plan.reserve);
        // The first child used to go even when a measured window would cut it off minutes before a
        // known reset. Keep the progress exception for uncertain estimates and long waits.
        const first = best === undefined && input.childrenRunning === 0 ? leastShort(plan.accounts, plan.child, plan.reserve) : undefined;
        const wait = first?.account.probedBy !== undefined || first?.windows.some(({ window, fits, full }) =>
            full || (!fits && window.measured && window.resetsInHours !== undefined && window.resetsInHours <= PRIOR_CHILD_HOURS),
        );
        const pick = best ?? (wait ? undefined : first);
        if (pick === undefined) {
            const projections = plan.accounts.map((account) => leastShort([account], plan.child, plan.reserve)).filter((projection) => projection !== undefined);
            return { go: false, projections, ...opt("retryAt", soonestReopening(projections, at)) };
        }
        // A pool with no current reading stands in for the provider's accounts, and places on none of them.
        const account = plan.placed && pick.account.unreadSince === undefined ? pick.account.id : undefined;
        committed.set(input.childId, { provider: input.provider, account, cost: plan.child, at, forMs: COMMITTED_FOR_MS });
        const probe = pick.account.unmeasured === true;
        if (probe) {
            probes.set(input.childId, { provider: input.provider, account: pick.account.id, at });
        }
        return { go: true, ...opt("account", account), projection: pick, ...opt("short", best === undefined ? (true as const) : undefined), ...opt("probe", probe ? (true as const) : undefined) };
    });

/** A claimed child whose turn ended, or that did not start after all: it no longer counts on its account, nor probes it. */
export const dropClaim = (childId: string): void => {
    committed.delete(childId);
    probes.delete(childId);
};

/** What the provider carries for children of this model: each account's standing, and how many more fit between them. */
export interface BudgetForecast {
    readonly plan: PlanAccounts;
    readonly projections: readonly Projection[];
    readonly more: number;
}

export const forecastBudget = async (deps: PlannerDeps, input: PlanInput, now: number = Date.now()): Promise<BudgetForecast | undefined> => {
    const plan = await planAccounts(deps, input, now);
    if (plan.accounts.length === 0) {
        return undefined;
    }
    const projections = plan.accounts.map((account) => leastShort([account], plan.child, plan.reserve)).filter((projection) => projection !== undefined);
    return { plan, projections, more: capacity(plan.accounts, plan.child, plan.reserve) };
};

/**
 * Where a Claude turn the planner places should run, among `accounts`: the account renewing first of those that carry it
 * with what already runs on them (budget.ts choose), else the one that holds out longest. Only an account with proven
 * room is ever picked. Asked through agent/providers/accounts/placement.ts, for a turn naming no account and for one
 * moved off an account that cannot serve it. Undefined where nothing is placed.
 */
export const pickAccount = async (deps: PlannerDeps, input: PlanInput): Promise<string | undefined> => {
    const plan = await planAccounts(deps, input);
    if (!plan.placed) {
        return undefined;
    }
    return (choose(plan.accounts, plan.child, plan.reserve) ?? leastShort(plan.accounts, plan.child, plan.reserve))?.account.id;
};

/* ROOM IS NOT TIME. The same few points left are minutes on one account and hours on another, by which window they are of
   and what runs there. On 2026-12-25 a turn moved onto the last 3% of a five-hour window three others were spending was
   refused again three minutes later, its whole context written to a second cache for nothing; three moved the same night
   onto another account's last 2%, all of it weekly, ran for up to three hours each, and that account lasted eight. A
   floor in points would have kept those three waiting, so what is asked is how long the points last. */

/**
 * The accounts among `accounts` that would run out within MOVE_LASTS_HOURS of one more turn of the model going on them,
 * before any window that short of room resets: no place for a turn whose own account reopens by itself. Empty where the
 * planner places no turn of the provider.
 */
export const cutShort = async (deps: PlannerDeps, input: PlanInput, now: number = Date.now()): Promise<ReadonlySet<string>> => {
    const plan = await planAccounts(deps, input, now);
    if (!plan.placed) {
        return new Set();
    }
    // Without the reserve: it is what children leave for the owner's own conversations, and these are those too.
    const short = plan.accounts.filter((account) =>
        project(account, plan.child, 0).windows.some(
            ({ window, lastsHours }) => lastsHours !== undefined && lastsHours < Math.min(MOVE_LASTS_HOURS, window.resetsInHours ?? Number.POSITIVE_INFINITY),
        ),
    );
    return new Set(short.map((account) => account.id));
};

/** Every claim forgotten: a suite's clean slate. */
export const resetBudgetPlanner = (): void => {
    committed.clear();
    probes.clear();
    chains.clear();
};
