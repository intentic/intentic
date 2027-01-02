import type { AccountState, AccountUsage, AllowanceGroup, ProviderRefusal, UsageWindow } from "../schemas/providers/plan-limits.js";
import { humanizeModelId } from "./model-label.js";
import { gatesModel, gatingWindows, type ModelRef, pinnedFull, provenFull, SPENT_UTILIZATION } from "./verdict/pool-gates.js";
import { factsAt, usageLapsesAt } from "./verdict/current-windows.js";
import { type RefusalsOnFile, refusedInstant, refusedWindow, type ServiceFacts, standingOver } from "./verdict/refusal-verdict.js";
import { closesInHours, longestWindows, PLENTY_LEFT, spendOf, spendOrder, type SpendWindow } from "./verdict/spend-order.js";
import { windowPeriod } from "./verdict/window-period.js";
import { groupOfWindow, mapWindows, withWindows } from "./allowances/walk.js";
import { windowFor } from "./allowances/flat-readings.js";

// Which pool gates a model (verdict/pool-gates.ts) and how each refusal on file stands over each account
// (verdict/refusal-verdict.ts), kept beside this module and served from it, so every caller reads the one rule through
// one door.
export {
    answerCovers,
    bindingWindow,
    gatesModel,
    gatingWindows,
    type ModelRef,
    pinnedFull,
    provenFull,
    runOfWords,
    sameGates,
    scopedWindow,
    SPENT_UTILIZATION,
    uncoveredModels,
    wordsOf,
} from "./verdict/pool-gates.js";
export {
    type RefusedInstant,
    refusedInstant,
    refusalVerdict,
    refusedPoolOf,
    refusedPoolReset,
    refusedWindow,
    type RefusalsOnFile,
    type ServiceFacts,
    stampedRefusal,
    standingOver,
} from "./verdict/refusal-verdict.js";
export { namedPeriod, periodWords, statedPeriod, type WindowPeriod, windowPeriod } from "./verdict/window-period.js";
export { PLENTY_LEFT, renewsInHours, type Spend, spendOf, spendOrder } from "./verdict/spend-order.js";
export { factsAt, isModelEntitlement, usageAt, usageLapsesAt, windowLive } from "./verdict/current-windows.js";
export { RESET_GRACE_MS, sendableAt } from "./verdict/reset-grace.js";
export * from "./allowances/index.js";

// Whether an account can serve a turn, and what one provider's accounts can serve together: the one rule every picker,
// gate, listing and surface reads. The daemon and the editor run it on the same facts (the account rows and every
// refusal on file) at the instant each passes, the sandbox's own clock: every reading is first taken as it stands then
// (factsAt), so a window past its reset reads lapsed on both sides whoever re-read it last.


// The account reopens for this question when the pools holding it shut do: all of them for a model's own question (or
// the pools gating every model), the first to reopen when only per-model slices are full. Unknown if any is unpublished.
const reopening = (full: readonly UsageWindow[], first: boolean): number | undefined => {
    const resets = full.flatMap((window) => (window.resetsAt === undefined ? [] : [window.resetsAt]));
    return resets.length === full.length && resets.length > 0 ? (first ? Math.min(...resets) : Math.max(...resets)) : undefined;
};

// Spent until the pools holding it reopen, named by the one that decides when, where the plan meters it apart (an
// undivided allowance is just "the allowance").
const spentOn = (usage: AccountUsage | undefined, holding: readonly UsageWindow[], first: boolean): AccountState => {
    const state: AccountState & { kind: "spent" } = { kind: "spent" };
    const reopensAt = reopening(holding, first);
    if (reopensAt !== undefined) {
        state.reopensAt = reopensAt;
    }
    const deciding = holding.find((window) => window.resetsAt === reopensAt) ?? holding[0];
    // Its own name, else its family's: Google's windows are named by the models they meter ("Claude and GPT models").
    const pool = deciding === undefined || deciding.gates === "all" ? undefined : (deciding.label ?? groupOfWindow(usage, deciding.id)?.label);
    if (pool !== undefined) {
        state.pool = pool;
    }
    return state;
};

// A turn on the model this reading was contradicted for went through while the pool read full: the pool is at the line,
// not proven empty, exactly as a rounded one is (provenFull). Never on paid credits (AccountUsage.paidCredits): such a
// turn may have been billed to them, and they are the owner's to spend, never room.
const answeredDespite = (usage: AccountUsage | undefined, window: UsageWindow): boolean =>
    usage?.contradicted !== undefined && usage.paidCredits !== true && gatesModel(window.gates, { id: usage.contradicted.model });

// The pools holding the account shut: for a model, every full pool it spends; with none, the full pools gating every
// model, else every per-model slice once all of them are full; nothing while one is open.
const holdingPools = (full: readonly UsageWindow[], open: readonly UsageWindow[], model: ModelRef | undefined): readonly UsageWindow[] => {
    if (model !== undefined) {
        return full;
    }
    const wholePlan = full.filter((window) => window.gates === "all");
    if (wholePlan.length > 0) {
        return wholePlan;
    }
    return open.length === 0 ? full : [];
};

/* WHEN AN ACCOUNT'S ALLOWANCE RENEWS, which decides a pick between two accounts with room that are otherwise alike
   (preferredAccount; spend-order.ts says what makes them differ). What is left of a pool when it resets is gone: on
   2026-11-17, with Claude's Ultra plan metering no five-hour window, the pick kept every turn on the account with the most
   weekly room, resetting six days out, while another account's 40% reset unspent ten hours later. The pool that decides is
   the longest the turn spends; among several of that length (Claude's weekly pool beside its weekly Opus slice), the first
   to reset. Undefined where those publish no reset, or no pool names its length and none resets. */
export const renewalOf = (windows: readonly UsageWindow[]): number | undefined => {
    const resets = longestWindows(windows, (window) => windowPeriod(window)?.seconds).flatMap((window) => window.resetsAt ?? []);
    return resets.length === 0 ? undefined : Math.min(...resets);
};

/**
 * What a reading says, at the contract's one spent line, never whether the account can serve: that is `serviceStates`,
 * which first lays every standing refusal on the reading (judgedReading). A provider that rounds its percentages (Claude
 * does, every pool) is never proven spent here, so a caller reading a polled reading's verdict as the account's sees every
 * spent account as open: a pick between two spent accounts re-booked a held turn for "now" that way (2026-10-19).
 * Imported only by the few modules lint allows (.oxlintrc.json, no-restricted-imports).
 *
 * With a model, the pools that model spends: spent once any is full, else the room the fullest leaves. With none, whether
 * the account can serve SOME turn: spent once a pool gating every model is full, or every per-model slice is; a full
 * slice alone (Opus at 100%) leaves the other models their room, which is then read off the fullest pool still open.
 */
export const readingHeadroom = (usage: AccountUsage | undefined, model?: ModelRef): AccountState => {
    const windows = gatingWindows(usage, model).map((window) => (answeredDespite(usage, window) ? { ...window, rounded: true } : window));
    if (windows.length === 0) {
        return { kind: "unknown" };
    }
    const full = windows.filter(provenFull);
    const open = windows.filter((window) => !provenFull(window));
    const holding = holdingPools(full, open, model);
    if (holding.length === 0) {
        const room = Math.max(0, SPENT_UTILIZATION - Math.max(...open.map((window) => window.utilization)));
        const renewsAt = renewalOf(open);
        return renewsAt === undefined ? { kind: "ready", room } : { kind: "ready", room, renewsAt };
    }
    const sliced = model === undefined && !holding.some((window) => window.gates === "all");
    // Every per-model slice this reading names is full, but it names none for some models the account serves: whether
    // those can run is unknown, not spent. Reading the account spent on this is how every Google account read out of
    // allowance while its Gemini models, whose pool the provider had stopped reporting, still served.
    if (sliced && (usage?.uncovered?.length ?? 0) > 0) {
        return { kind: "unknown" };
    }
    return spentOn(usage, holding, sliced);
};

// What a person calls a refused pool no reading names: the model it refused, or the allowance as a whole.
const REFUSED_ALLOWANCE = "Allowance";

// The window a limit refusal proves full where no window of the reading gates the model it refused: a plan that publishes
// nothing (Cursor's, Devin's) or names no window for that model. A group of its own, gating only that model (every model,
// where it named none), reopening when the provider said; its length is unknown.
interface RefusedPool {
    readonly group: AllowanceGroup;
    readonly window: UsageWindow;
}

const refusedPool = (refusal: ProviderRefusal): RefusedPool => {
    const id = `refused:${refusal.model ?? "all"}`;
    const label = refusal.model === undefined ? REFUSED_ALLOWANCE : humanizeModelId(refusal.model);
    const gates = refusal.model === undefined ? "all" : { models: [refusal.model] };
    const window: UsageWindow = { id, label, utilization: SPENT_UTILIZATION, gates };
    if (refusal.resetsAt !== undefined) {
        window.resetsAt = refusal.resetsAt;
    }
    return { group: { id, label, gates, windows: [] }, window };
};

// The pool one limit refusal is laid on, or `own` where it is a pool of its own (refusedPool). The pool the ledger
// resolved it to as it filed it (refusal-verdict.ts refusedPoolOf), where it did and the reading still names that pool:
// exactly that one, whatever reset the reading now shows for it or which pool now binds; resolved to none the reading
// published, its own. One filed unresolved (before 2026-11-19, a translator's bench, a reading that could not say, an
// instant never named) is worked out here as it always was: the pool the refused turn's model spends (else the one asked
// about, else the tightest), unless its instant is the reset of no pool a reading `polled` since publishes
// (refusedInstant `unpublished`): a Codex refusal on GPT 6.1 Sol naming a reset neither window had pinned the weekly
// window, which gates every model, so every Codex model read spent for four days while both windows showed most of the
// allowance free (2026-11-14).
const refusedIn = (usage: AccountUsage | undefined, refusal: ProviderRefusal, model: ModelRef | undefined, polled: AccountUsage | undefined): UsageWindow | "own" => {
    if (refusal.poolUnpublished === true) {
        return "own";
    }
    const resolved = refusal.pool === undefined ? undefined : windowFor(usage, refusal.pool);
    if (resolved !== undefined) {
        return resolved;
    }
    const binding = refusedWindow(refusal, usage, model);
    // A refusal resolved to a pool the reading no longer names (retired or renamed) only pins a replacement pool that
    // still resets at its instant; otherwise it holds the refused model alone rather than hijacking a renewed pool.
    if (refusal.pool !== undefined) {
        return binding !== undefined && refusedInstant(refusal, polled) === "published" ? binding : "own";
    }
    return binding === undefined || refusedInstant(refusal, polled) === "unpublished" ? "own" : binding;
};

/**
 * Whether one refusal on file applies to `model` on an account with reading `usage`: auth, entitlement and
 * provider-wide refusals apply to every model; a model-scoped limit refusal applies only to the refused model itself or
 * to models gated by the pool that refusal pins (so a Google third-party Opus limit never annotates Gemini rows).
 */
export const refusalGatesModel = (refusal: ProviderRefusal, usage: AccountUsage | undefined, model: ModelRef | undefined): boolean => {
    if (model === undefined || refusal.kind !== "limit" || refusal.model === undefined || refusal.model === model.id) {
        return true;
    }
    const target = refusedIn(usage, refusal, undefined, usage);
    const gates = target === "own" ? refusedPool(refusal).window.gates : target.gates;
    return gatesModel(gates, model);
};

/** Whether a refusal on file applies to `model` on any account it covers at `now` (refusalGatesModel). */
export const refusalAppliesToModel = (
    refusal: ProviderRefusal,
    accounts: readonly ServiceFacts[],
    model: ModelRef | undefined,
    now: number,
): boolean => {
    if (model === undefined || refusal.kind !== "limit" || refusal.model === undefined || refusal.model === model.id) {
        return true;
    }
    const covered = accounts.map((facts) => factsAt(facts, now)).filter((facts) => (refusal.account ?? facts.account) === facts.account);
    return covered.length === 0 ? true : covered.some((facts) => refusalGatesModel(refusal, facts.usage, model));
};

/** The refusals on file that apply to `model` at `now` (refusalAppliesToModel); every one where no model is named. */
export const refusalsForModel = (refusals: RefusalsOnFile, accounts: readonly ServiceFacts[], model: ModelRef | undefined, now: number): RefusalsOnFile =>
    model === undefined ? refusals : refusals.filter((refusal) => refusalAppliesToModel(refusal, accounts, model, now));

// A reading whose contradiction (a turn answered on a model while every pool it spends read empty) a refusal filed after
// it has outlived, on a pool that model spends: the provider refusing since is the newer word on that pool, which the
// refusal proves empty (pinnedFull). Before 2026-12-03 the contradiction held every such pool at the line whatever was
// laid on it later, so an account refused after a turn went through read ready to try until a new reading landed.
const outlivedBy = (judged: AccountUsage, refusal: ProviderRefusal, pinned: UsageWindow): AccountUsage => {
    const { contradicted, ...rest } = judged;
    return contradicted !== undefined && refusal.at > contradicted.at && gatesModel(pinned.gates, { id: contradicted.model }) ? rest : judged;
};

// A plan can exclude a whole family or a specific model. An exact id keeps Flash Lite available when Flash is disabled.
const disabledOnPlan = (usage: AccountUsage | undefined, model: ModelRef): boolean =>
    gatesModel(usage?.unavailableModels ?? "none", model) || usage?.disabledModels?.includes(model.id) === true;

/** Whether the account's plan excludes this model or the provider retired it. */
export const ruledOut = (usage: AccountUsage | undefined, model: ModelRef): boolean =>
    disabledOnPlan(usage, model) || usage?.retiredModels?.includes(model.id) === true;

// One limit refusal laid on a reading: the pool it was refused in (refusedIn) read full, since a polled reading freezes
// the moment a pool actually empties, and reopening when the provider said to try again, where it said, over whatever
// the polled pool last said. Never another model's allowance.
const pinRefusal = (usage: AccountUsage | undefined, refusal: ProviderRefusal, model: ModelRef | undefined, polled: AccountUsage | undefined): AccountUsage => {
    const refused = refusedIn(usage, refusal, model, polled);
    // A retired model's refusal names no allowance anyone spends. 2026-12-18: one agent's turn on `paper-volcano-eap`, an
    // image model Google had retired, was refused on five accounts and drawn as "Paper Volcano 0%" beside Gemini's own
    // allowance for a week. Refused in a pool the reading does publish, it still proves that pool full.
    if (refused === "own" && refusal.model !== undefined && usage?.retiredModels?.includes(refusal.model) === true) {
        return usage;
    }
    if (usage === undefined || refused === "own") {
        const own = refusedPool(refusal);
        return outlivedBy(withWindows(usage ?? { groups: [], measuredAt: refusal.at }, [own]), refusal, own.window);
    }
    const pinned = pinnedFull(refused);
    // Reopening when the refusal ends (refusalVerdict), so the "back at" every surface draws is when it flips.
    const over = refusal.resetsAt ?? refusal.poolResetsAt;
    if (over !== undefined) {
        pinned.resetsAt = over;
    }
    return outlivedBy(
        mapWindows(usage, (window) => (window === refused ? pinned : window)),
        refusal,
        pinned,
    );
};

/**
 * An account's reading as the refusals standing over it leave it: what every surface draws and every verdict judges,
 * never the polled reading alone. Each standing limit refusal is laid on it, oldest first so the newest says when its
 * pool reopens. `standing` is what standingOver answers for the account; a refusal of another kind pins nothing.
 */
export const judgedReading = (usage: AccountUsage | undefined, standing: RefusalsOnFile, model?: ModelRef): AccountUsage | undefined =>
    standing
        .filter((refusal) => refusal.kind === "limit" && (refusal.model === undefined || !disabledOnPlan(usage, { id: refusal.model })))
        .toSorted((left, right) => left.at - right.at)
        .reduce<AccountUsage | undefined>((reading, refusal) => pinRefusal(reading, refusal, model, usage), usage);

/** The newest of some refusals: the latest word, where a surface says one line about a provider or an account. */
export const newestRefusal = (refusals: RefusalsOnFile): ProviderRefusal | undefined =>
    refusals.reduce<ProviderRefusal | undefined>((newest, refusal) => (newest === undefined || refusal.at > newest.at ? refusal : newest), undefined);

/**
 * One account's verdict on everything on file over it. `standing` is the refusals still standing over it (standingOver).
 * Precedence: a revoked sign-in outranks a lost seat (reconnecting fixes one, nothing here fixes the other), both outrank
 * the newest standing refusal where it refused the account itself, then a translator bench, then the plan limits on the
 * reading the refusals leave (judgedReading), on the account's reading as it stands at `now` (factsAt).
 */
export const serviceState = (facts: ServiceFacts, standing: RefusalsOnFile, model: ModelRef | undefined, now: number): AccountState =>
    stateOf(factsAt(facts, now), standing, model, now);

// serviceState on facts already read at `now`.
const stateOf = (facts: ServiceFacts, standing: RefusalsOnFile, model: ModelRef | undefined, now: number): AccountState => {
    if (facts.needsReauth === true) {
        return { kind: "blocked", fix: "reconnect", reason: facts.detail ?? "sign-in expired" };
    }
    if (facts.seatRefusal !== undefined) {
        return { kind: "blocked", fix: "admin", reason: facts.seatRefusal };
    }
    // The newest word on the account: a sign-in or an entitlement refused after any spent allowance blocks it, and a
    // spent allowance refused after either says the account authenticated and was served, so that one is over.
    const newest = newestRefusal(standing);
    if (newest?.kind === "auth") {
        return { kind: "blocked", fix: "reconnect", reason: newest.message };
    }
    if (newest?.kind === "entitlement") {
        return { kind: "blocked", fix: "admin", reason: newest.message };
    }
    const reading = judgedReading(facts.usage, standing, model);
    const plan = inOrder(reading, model, now, facts);
    return facts.cooling === undefined ? plan : benched(facts.cooling, plan, now);
};

const HOUR_SECONDS = 3_600;

// The pools with room a turn on the model spends, as the order between accounts reads them at `now`.
const spendWindows = (usage: AccountUsage | undefined, model: ModelRef | undefined, now: number): readonly SpendWindow[] =>
    gatingWindows(usage, model)
        .filter((window) => !provenFull(window))
        .map((window) => {
            const period = windowPeriod(window);
            return {
                leftPoints: Math.max(0, SPENT_UTILIZATION - window.utilization),
                periodHours: period === undefined ? undefined : period.seconds / HOUR_SECONDS,
                resetsInHours: window.resetsAt === undefined ? undefined : (window.resetsAt - now / 1000) / HOUR_SECONDS,
            };
        });

// The verdict with the allowance's place in the spending order.
const inOrder = (usage: AccountUsage | undefined, model: ModelRef | undefined, now: number, facts: ServiceFacts): AccountState => {
    const state = readingHeadroom(usage, model);
    const free = (usage?.freeTier ?? facts.freeTier) === true;
    // Some free plans publish no meter. For a named model the account's own list must confirm it can run it.
    if (state.kind === "unknown" && free && (model === undefined || facts.models?.includes(model.id) === true)) {
        return { ...state, freeTier: true };
    }
    if (state.kind !== "ready") {
        return state;
    }
    const spend = spendOf(spendWindows(usage, model, now), (window) => window.leftPoints >= PLENTY_LEFT);
    const ordered = spend === undefined ? state : { ...state, spend };
    return free ? { ...ordered, freeTier: true } : ordered;
};

// A translator bench over the plan verdict. One the provider wants a person for: the account's owner confirms it on the
// provider's page, and no wait or reconnect here lifts it, whatever the retry instant says. One with no instant is one no
// wait lifts either (a Google account with no project): somebody has to connect again. One with an instant is the
// translator's own retry, a floor rather than the reopening: a Kimi credential benched for thirty minutes with its
// five-hour window two hours from reopening was re-run at thirty minutes and refused again (2026-10-17), so it lifts once
// its pools have reopened too. Past its instant it is over, and the plan speaks.
const benched = (cooling: NonNullable<ServiceFacts["cooling"]>, plan: AccountState, now: number): AccountState => {
    if (cooling.verify !== undefined) {
        return { kind: "blocked", fix: "verify", reason: cooling.reason ?? "the provider wants this account verified", url: cooling.verify };
    }
    if (cooling.until === undefined) {
        return { kind: "blocked", fix: "reconnect", reason: cooling.reason ?? "benched by the translator" };
    }
    if (cooling.until * 1000 <= now) {
        return plan;
    }
    const until = plan.kind === "spent" && plan.reopensAt !== undefined ? Math.max(cooling.until, plan.reopensAt) : cooling.until;
    return { kind: "blocked", fix: "wait", reason: cooling.reason ?? "cooling down", until };
};

/* A MODEL AN ACCOUNT'S PLAN DOES NOT INCLUDE IS NOT ITS TO SERVE, HOWEVER MUCH ROOM IT HAS. Two ChatGPT Free sign-ins
   back from their monthly reset read 100% left while the translator routed GPT-6.2-Sol only to the Team one, spent for
   two hours: every Sol request skipped both Free ones and met the Team one's bench, the turn was refused, the re-read
   showed both Free ones full of room, the held turn was re-timed to now, and it went round again every two minutes
   (2026-11-19). So an account the source lists models for, without this one, is `blocked` with the `plan` fix for it,
   and for no other model. Judged only where some account of the provider lists the model under exactly this id: a
   listing that names it otherwise (an alias, a thinking suffix) or none at all says nothing about any account.
   An account the provider itself refused the model as off its plan (`refusedModels`) is off it whatever any listing says.
   Until 2026-12-23 that refusal named no account and hid the model from all of them for a day; now that the others keep
   offering it, an unnamed turn has to pass over the one that was refused. */
const offPlan = (accounts: readonly ServiceFacts[], model: ModelRef | undefined): ((facts: ServiceFacts) => boolean) => {
    if (model === undefined) {
        return () => false;
    }
    const refused = (facts: ServiceFacts): boolean => facts.refusedModels?.includes(model.id) === true;
    const listed = (facts: ServiceFacts): facts is ServiceFacts & { readonly models: readonly string[] } => (facts.models?.length ?? 0) > 0;
    if (!accounts.some((facts) => listed(facts) && facts.models.includes(model.id))) {
        return refused;
    }
    return (facts) => refused(facts) || (listed(facts) && !facts.models.includes(model.id));
};

const offPlanState = (model: ModelRef): AccountState => ({
    kind: "blocked",
    fix: "plan",
    reason: `${model.label ?? humanizeModelId(model.id)} is not on this account's plan`,
});

/** Whether a verdict says the account's plan does not include the model it was judged on: outside that model's fleet. */
export const offPlanVerdict = (state: AccountState): boolean => state.kind === "blocked" && state.fix === "plan";

/**
 * Every account of one provider, judged together, since a refusal naming no account is answered by any of them. `now` is
 * the sandbox's clock (epoch ms), never defaulted: a window's reset, a refusal's instant and a bench's end are all judged
 * against it, so a caller holding another clock (a browser's) passes the sandbox's reading of it.
 */
export const serviceStates = (
    accounts: readonly ServiceFacts[],
    refusals: RefusalsOnFile | undefined,
    model: ModelRef | undefined,
    now: number,
): ReadonlyMap<string, AccountState> => serviceJudge(accounts, refusals, now).statesFor(model);

/** One provider's accounts read once at an instant, to be judged for as many models as are asked (serviceStates). */
export interface ServiceJudge {
    readonly statesFor: (model: ModelRef | undefined) => ReadonlyMap<string, AccountState>;
    /** The refusals standing over an account (standingOver). */
    readonly standing: (account: string) => RefusalsOnFile;
}

/**
 * serviceStates with everything that does not depend on the model read once: each account's reading at `now` and the
 * refusals standing over it. A picker asks about every model a provider lists, and reading both again for each made
 * opening it a freeze of a quarter of a second (2026-12-22).
 */
export const serviceJudge = (accounts: readonly ServiceFacts[], refusals: RefusalsOnFile | undefined, now: number): ServiceJudge => {
    const current = accounts.map((facts) => factsAt(facts, now));
    const over = standingOver(current, refusals ?? [], now);
    const stood = new Map<string, RefusalsOnFile>();
    const standing = (account: string): RefusalsOnFile => {
        const known = stood.get(account) ?? over(account);
        stood.set(account, known);
        return known;
    };
    const statesFor = (model: ModelRef | undefined): ReadonlyMap<string, AccountState> => {
        const excluded = offPlan(current, model);
        return new Map(
            current.map((facts) => [
                facts.account,
                model !== undefined && (excluded(facts) || ruledOut(facts.usage, model))
                    ? offPlanState(model)
                    : stateOf(facts, standing(facts.account), model, now),
            ]),
        );
    };
    return { statesFor, standing };
};

/** When an account that cannot serve says it can again, in epoch seconds; undefined where its verdict names no instant. */
export const reopensAtOf = (state: AccountState): number | undefined => {
    if (state.kind === "spent") {
        return state.reopensAt;
    }
    return state.kind === "blocked" && state.fix === "wait" ? state.until : undefined;
};

/**
 * What one provider's accounts can do for one model, together: the answer every gate, listing, picker and offer reads,
 * so none can call a model spent that another lets through. An unmeasured account may still answer, so it keeps the
 * model servable; only every account spent or blocked makes it spent.
 */
export type FleetCapacity =
    // No account to judge: nothing on file says either way, so the model is asked.
    | { readonly kind: "unknown" }
    // `serving` of the `accounts` are ready or unmeasured; `roomMeasuredAt` is the newest reading with room among them.
    | { readonly kind: "serving"; readonly serving: number; readonly accounts: number; readonly roomMeasuredAt?: number | undefined }
    // Every account is spent or blocked: `reopensAt` is the soonest any is back (any one unblocks the turn), where one
    // says when, and `pool` what holds that one.
    | { readonly kind: "spent"; readonly accounts: number; readonly reopensAt?: number | undefined; readonly pool?: string | undefined };

/**
 * A provider's capacity for one model from its accounts as already judged on that model (serviceStates). An account whose
 * plan does not include the model is no part of its fleet: never counted, never the reopen.
 */
export const fleetOf = (accounts: readonly ServiceFacts[], states: ReadonlyMap<string, AccountState>): FleetCapacity => {
    const judged = accounts
        .map((facts) => ({ facts, state: states.get(facts.account) ?? ({ kind: "unknown" } as const) }))
        .filter(({ state }) => !offPlanVerdict(state));
    if (judged.length === 0) {
        return { kind: "unknown" };
    }
    const serving = judged.filter(({ state }) => state.kind === "ready" || state.kind === "unknown");
    if (serving.length > 0) {
        const room = serving.flatMap(({ facts, state }) => (state.kind === "ready" && facts.usage !== undefined ? [facts.usage.measuredAt] : []));
        return { kind: "serving", serving: serving.length, accounts: judged.length, roomMeasuredAt: room.length === 0 ? undefined : Math.max(...room) };
    }
    // The soonest instant any account names; one with none only decides the pool where nothing names an instant.
    const soonest = judged.reduce<AccountState | undefined>((best, { state }) => {
        const at = reopensAtOf(state);
        const bestAt = best === undefined ? undefined : reopensAtOf(best);
        return best === undefined || (at !== undefined && (bestAt === undefined || at < bestAt)) ? state : best;
    }, undefined);
    return {
        kind: "spent",
        accounts: judged.length,
        reopensAt: soonest === undefined ? undefined : reopensAtOf(soonest),
        pool: soonest?.kind === "spent" ? soonest.pool : undefined,
    };
};

/** A provider's capacity for one model, judged on its accounts and every refusal on file, at `now` (serviceStates). */
export const fleetCapacity = (accounts: readonly ServiceFacts[], refusals: RefusalsOnFile | undefined, model: ModelRef | undefined, now: number): FleetCapacity =>
    fleetOf(
        accounts.map((facts) => factsAt(facts, now)),
        serviceStates(accounts, refusals, model, now),
    );

/** A free allowance this turn can use, including a confirmed model on a plan without a meter. */
export const hasFreeAllowance = (state: AccountState): boolean =>
    (state.kind === "unknown" || (state.kind === "ready" && state.room > 0)) && state.freeTier === true;

// Spend free allowances first, even when a subscription renews sooner or has more room. Within each tier,
// proven room beats an unmeasured allowance. A pool at the line, spent or blocked gets no free-tier priority.
const preference = (state: AccountState): number => {
    switch (state.kind) {
        case "ready":
            return hasFreeAllowance(state) ? -2 : state.room > 0 ? 0 : 2;
        case "unknown":
            return hasFreeAllowance(state) ? -1 : 1;
        case "spent":
            return 3;
        case "blocked":
            return 4;
    }
};

/* WHICH ACCOUNTS FLAP, judged from the switch-off instants the daemon publishes beside the refusals on file (its
   entitlement-history.ts records them, the refusals feed carries them), so the daemon's pick and every window that
   draws where a turn would run read one rule over one set of facts. Before 2026-11-15 only the daemon knew which
   accounts flapped: the picker ticked a flapping account as where the next turn ran, while the daemon ranked it behind
   a steady one and ran the turn there. Facts rather than a verdict, since a switch-off ages out of the week on the
   clock alone, with nothing pushed when it does. */

// How far back a switch-off counts, and how many in that span make an account flap: once is an organisation's decision,
// a second time within the week is a habit, and the next turn would meet it again.
export const FLAPPING_WINDOW_MS = 7 * 24 * 60 * 60_000;
export const FLAPPING_AFTER = 2;

/** Each account's switch-offs (epoch ms, oldest first), keyed by account id. */
export type SwitchOffs = Readonly<Record<string, readonly number[]>>;

/** The accounts switched off FLAPPING_AFTER times or more in the window before `now`. */
export const flappingAccounts = (switchOffs: SwitchOffs | undefined, now: number): ReadonlySet<string> =>
    new Set(
        Object.entries(switchOffs ?? {}).flatMap(([account, instants]) =>
            instants.filter((at) => at > now - FLAPPING_WINDOW_MS && at <= now).length >= FLAPPING_AFTER ? [account] : [],
        ),
    );

/** What a pick reads of an account: its verdict, and whether its organisation keeps switching it off. */
interface RankedAccount {
    readonly state: AccountState;
    // Refused its entitlement twice or more in the last week (flappingAccounts). Absent: steady.
    readonly flapping?: boolean | undefined;
}

/* A FLAPPING ACCOUNT RANKS BEHIND EVERY STEADY ONE OF ITS TIER, whatever its room, for the week after it serves again.
   Claude account d8561075…'s organisation switched Claude Code off at 2026-10-27 08:44, let it serve from 21:17 to
   00:39, and switched it off again at 10-28 08:48. Each time it served, the answered turn settled its refusal, its
   reading showed the most room, and the pick put the next turns back on it until it was refused again. The tier still
   comes first: a flapping account with proven room beats an unmeasured, spent or blocked one. */
const ranksAbove = (next: RankedAccount, best: RankedAccount): boolean => {
    const tier = preference(next.state) - preference(best.state);
    if (tier !== 0) {
        return tier < 0;
    }
    if ((next.flapping === true) !== (best.flapping === true)) {
        return best.flapping === true;
    }
    return next.state.kind === "ready" && best.state.kind === "ready" && readyAbove(next.state, best.state);
};

/** An account at or below this many points ranks after others of its tier with more room. */
export const NEARLY_OUT_ROOM = 10;

/* BETWEEN TWO ACCOUNTS WITH ROOM, THE ONE TO SPEND FIRST (spend-order.ts), unless it is nearly out: an allowance about to
   reset with much of it left, then one whose five-hour window has plenty, then one metered by the week alone, then one whose
   five-hour window is short; between two alike, the first to renew. Most room decides only between accounts renewing at the
   same moment, between accounts no reset is known for, and among accounts nearly out, where room is what keeps the next
   turn from being refused. This reads no load: the daemon's own Claude pick (budget-planner.ts pickAccount) orders the
   same way among the accounts its projection says carry the turn with what already runs on them. */
const readyAbove = (next: AccountState & { kind: "ready" }, best: AccountState & { kind: "ready" }): boolean => {
    const nextOpen = next.room > NEARLY_OUT_ROOM;
    if (nextOpen !== best.room > NEARLY_OUT_ROOM) {
        return nextOpen;
    }
    const order = nextOpen ? spendOrder({ spend: next.spend, renews: next.renewsAt }, { spend: best.spend, renews: best.renewsAt }) : 0;
    return order === 0 ? next.room > best.room : order < 0;
};

/**
 * An unnamed turn tries free allowances first, then the rest. Each time it prefers ready accounts to unmeasured ones.
 * Accounts at the line, spent and blocked come last. Within each rank, steady accounts come first, then readyAbove
 * orders accounts with room. Ties keep the caller's order.
 */
export const preferredAccount = <T extends RankedAccount>(entries: readonly T[]): T | undefined =>
    entries.reduce<T | undefined>((best, next) => (best === undefined || ranksAbove(next, best) ? next : best), undefined);

/**
 * The best account with proven room, by the same order, or none: what a move off a refused account may land on. Ties keep
 * the caller's order. An account at the line is left out: a move there could be refused in turn, and two such accounts
 * would hand the turn back and forth.
 */
export const bestWithRoom = <T extends RankedAccount>(entries: readonly T[]): T | undefined =>
    preferredAccount(entries.filter((entry) => entry.state.kind === "ready" && entry.state.room > 0));

/* WHEN THE CLOCK ALONE NEXT CHANGES A PROVIDER'S PICTURE, so whoever holds it judges again then rather than on its next
   read: a window resetting (or outliving the length it is trusted for), an account's reopening, a translator bench ending,
   a refusal's own instant or the stamped reset of the pool it was refused in, an allowance that starts `closing`
   (spend-order.ts), and a switch-off ageing out of the week that ranks an account as flapping. A refusal's own end
   (`until`) is not here: the ledger forgets it on read and says so as it does (provider-refusals.ts horizonWatch). Every instant at or before `now` is already judged. */

const closesAt = (usage: AccountUsage | undefined, now: number): number | undefined => {
    const hours = closesInHours(spendWindows(usage, undefined, now));
    return hours === undefined ? undefined : Math.ceil(now + hours * HOUR_SECONDS * 1000);
};

/** The soonest instant after `now` at which the clock alone changes any verdict on these facts, in epoch ms. */
export const capacityValidUntil = (
    accounts: readonly ServiceFacts[],
    states: ReadonlyMap<string, AccountState>,
    refusals: RefusalsOnFile,
    switchOffs: SwitchOffs | undefined,
    now: number,
): number | undefined => {
    const seconds = (at: number | undefined): number | undefined => (at === undefined ? undefined : at * 1000);
    const instants = [
        ...accounts.flatMap((facts) => [
            usageLapsesAt(facts.usage, now),
            seconds(facts.cooling?.until),
            ...(facts.cooldowns ?? []).map((cooldown) => cooldown.until * 1000),
            closesAt(facts.usage, now),
        ]),
        ...[...states.values()].map((state) => seconds(reopensAtOf(state))),
        ...refusals.flatMap((refusal) => [seconds(refusal.resetsAt), seconds(refusal.poolResetsAt)]),
        ...Object.values(switchOffs ?? {}).flatMap((offs) => offs.map((at) => at + FLAPPING_WINDOW_MS)),
    ].filter((at): at is number => at !== undefined && at > now);
    return instants.length === 0 ? undefined : Math.min(...instants);
};
