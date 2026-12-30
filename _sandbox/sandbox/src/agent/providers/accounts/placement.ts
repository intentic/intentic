import { isModelPlaced, type ModelPlacedProvider, providerTraits } from "@intentic/sandbox-contract/models/providers/provider-traits";
import { AgentHarnessSchema, type AgentHarness, type AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { accountServesLoop, loopDoor, loopDoors, loopOf, reportsPlanLimits } from "@intentic/sandbox-contract/models/agent-catalog";
import { moveDestination } from "@intentic/sandbox-contract/models/account-moves";
import { bestWithRoom, type ModelRef, preferredAccount, reopensAtOf } from "@intentic/sandbox-contract/models/plan-pools";
import { NATIVE_PROVIDERS } from "@intentic/sandbox-contract/models/provider-specs";
import { type KeyedProvider, KeyedProviderSchema } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import type { Services } from "../../../composition.js";
import type { PlacementNarrowing } from "../../../usage/serviceability/capacity-feed.js";
import { type JudgedAccount, judgedAccounts, serviceabilities, type ServiceabilityDeps } from "../../../usage/serviceability/serviceability.js";
import { cutShort, notePlaced as noteTurnPlaced, pickAccount, type PlanAccount, type PlannerDeps, turnsByAccount } from "../../run/spend/budget-planner.js";

/* WHICH ACCOUNT A TURN RUNS ON, decided here and nowhere else, for every question that asks it. Whether an account CAN
   serve is serviceability.ts's (the verdicts); which of the ones that can a turn goes on is this module's, over those
   verdicts, in four variants, because the four questions genuinely differ:
   - a turn naming no account (unnamedPlacement, unnamedAmong): the account the sandbox's rule prefers (plan-pools.ts
     preferredAccount: room, the allowance to spend first unless nearly out, then unmeasured, then spent), where the
     fan-out planner carries the provider (PLANNED_PLACEMENT) the one it places the turn on once what already runs on
     each account is counted, and between accounts the rule ranks alike, the one fewer turns run on (leastBusyFirst).
     Every runtime that holds its accounts' credentials asks it (Claude, Cursor, Devin, the
     minted keys, a vendor CLI's sign-ins), as do the reach's pin (account-reach.ts), the capacity every window draws
     (placementFor) and usage.placement;
   - a move off an account that cannot serve (moveTarget, moveDestinationFor): the limit move (sibling-account.ts), the
     move off a blocked account (blocked-account.ts) and off one the records call spent (account-placement.ts
     offSpentAccount). Only proven room, or where the provider publishes no allowance an account nothing has refused
     (account-moves.ts moveDestination), the planner's pick first where it carries the provider, fewer turns first
     between alike, and off an account that reopens by itself none that would run out within minutes (cutShort);
   - a cold conversation's re-placement (coldTarget): proven room only, by the same order, which account-placement.ts
     then weighs against staying;
   - a routed request's pin order (pinOrder): the gateway (translator-gateway.ts) asks every account that can serve the
     model best first by the same rule, then probes a spent one or two.

   2026-11-19: before this, each subsystem picked for itself. Nine pickers ran the rule their own way: the minted route,
   Cursor's runtime (on its refusals alone), the gateway, the limit move, the cold and spent moves, the blocked move, the
   reach's pin, and Claude's own pick; the spawn listing, the Auto offer and the planner each ran the verdict rule on raw
   facts. Only Claude's pick and the limit move counted load, so a member held to some accounts was pinned by the
   verdicts alone, a blocked or spent move could land on the account children crowded, and the browser predicted the
   pick from its own rows and was wrong whenever the daemon's differed. Keeping every picker and fixing each in place
   was rejected because a safeguard written twice drifts: the next fix would again reach only some. */

/** What a placement reads: the verdicts, and, where given, what the fan-out planner projects from. */
export type PlaceDeps = ServiceabilityDeps & Partial<PlannerDeps> & Partial<Pick<Services, "runnerParent">>;

/** What `placementFor` reads beyond a placement: the catalogs a turn naming no model resolves its default from. */
export type PlacementDeps = PlaceDeps & Pick<Services, "providerCatalogs">;

/* THE PROVIDERS THE FAN-OUT PLANNER PLACES, counting what already runs on each account against what each has left. Claude
   alone, for two reasons that hold for every other provider. The planner projects an account's readings
   (budget-planner.ts planAccounts places only an account the rule calls ready with room, which needs a reading), and
   every other provider whose accounts a turn names publishes none: Cursor, Devin, the minted keys and a vendor CLI's
   sign-ins are judged on their refusals alone. The other metered providers (Codex, Gemini, Kimi's subscriptions) are
   routed: the gateway pins each request on its own, under a session signed for the provider alone
   (translator-gateway-session.ts), and a routed turn carries no account (stream-agent.ts TurnState), so there is neither
   a load to count per account nor a turn that stays where it was placed. */
const PLANNED_PLACEMENT: ReadonlySet<AgentProvider> = new Set(["claude"]);

/* WHERE THE RULE CANNOT TELL TWO ACCOUNTS APART, THE ONE WITH FEWER OF THIS SANDBOX'S TURNS ON IT. An account that
   publishes no allowance is never read as room, so to the rule every unrefused Devin, Cursor or vendor CLI account is
   the same, and ties kept the provider's own order: ten Devin subagents started at once all went onto the first account
   nothing had refused, and stayed there until it refused one of them (2026-10-29). What this sandbox runs on each
   account it does know: every turn whose runtime is running, and every turn placed in the seconds before its runtime
   starts (budget-planner.ts turnsByAccount, notePlaced). That count orders the accounts the rule ranks alike, before the
   provider's order does; it never lifts an account over one the rule ranks above it (more room, an allowance to spend
   first, a steadier organisation), which only the planner weighs against load. */

/** The providers whose placement moves as turns start and end, so boot-schedulers.ts says their capacity again: every
 *  provider some loop of which runs a turn on one of its own accounts rather than each request pinned by the gateway. */
export const LOAD_AWARE_PLACEMENT: readonly AgentProvider[] = NATIVE_PROVIDERS.filter(
    (provider) => !KeyedProviderSchema.safeParse(provider).success || loopDoors(provider).length > 0 || providerTraits(provider)?.ownSignInLoop !== undefined,
);

// The rows in the order a pick breaks its ties by: the fewest of this sandbox's turns on the account first, the
// provider's own order between equals (toSorted is stable).
const leastBusyFirst = <R extends { readonly id: string }>(provider: AgentProvider, rows: readonly R[]): readonly R[] => {
    const turns = turnsByAccount(provider);
    return turns.size === 0 ? rows : rows.toSorted((one, other) => (turns.get(one.id) ?? 0) - (turns.get(other.id) ?? 0));
};

const modelRef = (model: string | undefined): ModelRef | undefined => (model === undefined || model === "" ? undefined : { id: model });

// The planner's pick among `rows`, for a provider it places and with what it projects from given: an account with proven
// room only, with what already runs on each counted (budget-planner.ts pickAccount). Undefined where it cannot say
// (another provider, no model to price, nothing ready with room, a record it could not read), which leaves the verdicts'
// own order to answer.
const planned = async <R extends PlanAccount>(services: PlaceDeps, provider: AgentProvider, model: string | undefined, rows: readonly R[]): Promise<R | undefined> => {
    const picked = await askPlanner(services, provider, model, rows, pickAccount);
    return rows.find((row) => row.id === picked);
};

// One question put to the planner; undefined where it has nothing to say (above).
const askPlanner = async <T>(
    services: PlaceDeps,
    provider: AgentProvider,
    model: string | undefined,
    accounts: readonly PlanAccount[],
    ask: (deps: PlannerDeps, input: { readonly provider: AgentProvider; readonly model: string; readonly accounts: readonly PlanAccount[] }) => Promise<T>,
): Promise<T | undefined> => {
    const { burnRates, runOuts } = services;
    if (!PLANNED_PLACEMENT.has(provider) || model === undefined || model === "" || accounts.length === 0) {
        return undefined;
    }
    if (burnRates === undefined || runOuts === undefined) {
        return undefined;
    }
    // the planner is advice on which ready account a turn goes on; the verdicts' order still answers.
    return ask({ burnRates, runOuts }, { provider, model, accounts }).catch(() => undefined);
};

/* ---- a turn naming no account ------------------------------------------------------------------------------- */

/** A turn placed on an account it names (a person's pick, a move) counts there too, as an unnamed one does (unnamedAmong). */
export const notePlaced = (services: PlaceDeps, turn: Parameters<typeof noteTurnPlaced>[1]): void => noteTurnPlaced(services, turn);

/** The turn a placement is made for, so the account it lands on counts its turn from that moment (notePlaced). */
export interface Placing {
    readonly conversationId: string;
}

/**
 * Where a turn naming no account runs among `rows`, already judged for its model (serviceability.ts judgedAccounts): the
 * planner's pick where it carries the provider, else the rule's preferred account, fewer turns first between alike. A
 * single row is not a choice. With `placing`, the account picked counts that turn from now, before anything else is
 * placed: ten placed in the same moment each see the ones before.
 */
export const unnamedAmong = async <R extends JudgedAccount>(
    services: PlaceDeps,
    provider: AgentProvider,
    rows: readonly R[],
    model: string | undefined,
    placing?: Placing,
): Promise<R | undefined> => {
    const picked = rows.length < 2 ? rows[0] : ((await planned(services, provider, model, rows)) ?? preferredAccount(leastBusyFirst(provider, rows)));
    if (picked !== undefined && placing !== undefined) {
        noteTurnPlaced(services, { conversationId: placing.conversationId, provider, model, account: picked.id });
    }
    return picked;
};

/**
 * The account a turn naming none runs on, among `accounts` (those its loop can serve, in the provider's own order),
 * judged for `model` where it names one. A single account is not a choice; verdicts that cannot be read keep the first,
 * as before, and say so. `placing` names the turn being placed, as unnamedAmong takes it; a caller asking where a turn
 * would go (placementFor) names none.
 */
export const unnamedPlacement = async <T extends { readonly id: string }>(
    services: PlaceDeps,
    provider: AgentProvider,
    accounts: readonly T[],
    model: string | undefined,
    placing?: Placing,
): Promise<T | undefined> => {
    if (accounts.length < 2) {
        return accounts[0];
    }
    try {
        // On a runner the accounts are its parent's, and so is all that is known of them.
        const parent = await services.runnerParent?.current?.signIns?.call({
            store: "placement",
            call: "unnamed",
            args: [provider, accounts.map(({ id }) => id), model ?? null, placing?.conversationId ?? null],
        });
        if (parent?.lends === true) {
            return accounts.find((account) => account.id === parent.value) ?? accounts[0];
        }
        const rows = (await judgedAccounts(services, provider, modelRef(model))).filter((row) => accounts.some((account) => account.id === row.id));
        const picked = await unnamedAmong(services, provider, rows, model, placing);
        return accounts.find((account) => account.id === picked?.id) ?? accounts[0];
    } catch (error) {
        services.logger?.warn({ err: error, provider }, "placement: the accounts' verdicts could not be read, the turn runs on the first connected");
        return accounts[0];
    }
};

// The model a pick is judged for where a turn names none: the catalog's default for a runtime that resolves it before
// it places the turn (Claude's CLI runs it; Cursor's turn asks for it, cursor-provider.ts planCursorTurn). Asked with no
// model, the rule answers whether SOME turn can run, and an account whose only full pool is the default model's own
// slice would win a pick it then loses. Every other runtime places a turn naming none on that question, as asked.
const pickModelOf = async (services: Pick<Services, "providerCatalogs">, provider: ModelPlacedProvider, model: string | undefined): Promise<ModelRef | undefined> => {
    if (model !== undefined && model !== "") {
        return { id: model };
    }
    // an unreadable catalog only leaves the pick asking whether SOME turn can run, never fails the turn.
    const fallback = await services.providerCatalogs[provider].models().then(
        (catalog) => catalog.default,
        () => undefined,
    );
    return fallback === undefined ? undefined : { id: fallback };
};

/** The model an unnamed Claude pick is judged for: the one the turn names, else the catalog's default (pickModelOf). */
export const claudePickModel = (services: Pick<Services, "providerCatalogs">, model: string | undefined): Promise<ModelRef | undefined> =>
    pickModelOf(services, "claude", model);

const turnModelOf = async (services: Pick<Services, "providerCatalogs">, provider: AgentProvider, model: string | undefined): Promise<string | undefined> =>
    isModelPlaced(provider) ? (await pickModelOf(services, provider, model))?.id : model;

// Whether this loop spends the provider's own default sign-in rather than the translator's (ownSignInLoop: Grok on OpenCode).
const spendsOwnSignIn = (provider: AgentProvider, harness: AgentHarness): boolean => {
    const own = providerTraits(provider)?.ownSignInLoop;
    return own !== undefined && own === loopOf(provider, harness);
};

// The provider whose subscriptions a turn on this loop spends, each request pinned by the gateway, rather than an account
// of the provider's own door; undefined for a door's. Grok on OpenCode runs on its own xAI sign-in. The editor reads the
// same split (access.ts subscriptionProviderOn).
const pinnedPerRequest = (provider: AgentProvider, harness: AgentHarness): KeyedProvider | undefined => {
    const keyed = KeyedProviderSchema.safeParse(provider);
    return keyed.success && loopDoor(provider, harness) === undefined && !spendsOwnSignIn(provider, harness) ? keyed.data : undefined;
};

// The accounts a turn on this loop is placed among, in the provider's own order: Claude's from its store, any other's
// from its own door, those whose sign-in serves the loop (agent-catalog.ts accountServesLoop: Kimi CLI's and Grok Build's
// sign-ins serve their own loop alone). The editor's rows narrow the same way (runServing.ts accountRows).
const accountsOnLoop = async (services: ServiceabilityDeps, provider: AgentProvider, harness: AgentHarness): Promise<readonly { readonly id: string }[]> => {
    if (provider === "claude") {
        return services.claudeStore.list();
    }
    const native = NATIVE_PROVIDERS.find((id) => id === provider);
    return native === undefined ? [] : (await services.providerAccounts(native)).filter((account) => accountServesLoop(provider, harness, account));
};

/* A MOVE STAYS ON THE KIND OF ACCOUNT THE TURN'S LOOP SPENDS. Grok and Kimi Code are routed providers on most loops (the
   gateway pins each request to one of the translator's credentials), but Grok Build and Kimi CLI run on sign-ins of
   their own, held at the provider's door, which a turn names as it names a Claude or a Devin account. Every move asked
   whether the PROVIDER was routed, so a Grok Build or Kimi CLI turn refused for a spent sign-in was never moved, and a
   chat already on one was sent to it to be refused again, with another of that CLI's sign-ins free beside it
   (2026-10-29). Asking it of the provider was the guard against a worse move: the provider's verdicts list the
   translator's credentials and every loop's sign-ins together, and a turn moved onto any but its own loop's cannot run. So
   the question is the loop's, and the candidates are the accounts that serve it. */

// Whether the accounts a turn on some loop of the provider is bound to can be fewer than the provider's verdicts list:
// translator credentials beside its door's sign-ins, or a sign-in per loop.
const listsOtherLoops = (provider: AgentProvider): boolean => KeyedProviderSchema.safeParse(provider).success || loopDoors(provider).length > 0;

/**
 * The provider's accounts a turn on this loop is bound to, each judged for `model` with every other account of the
 * provider (serviceability.ts judgedAccounts), in the provider's own order: those serving the loop (accountsOnLoop).
 * Undefined where the gateway pins each of the loop's requests (a routed subscription): its conversation is bound to no
 * account, and its gateway already tried every one before a refusal reached the turn, so no move or cold re-placement
 * asks about it. What every move off an account reads (blocked-account.ts, account-placement.ts, moveDestinationFor).
 */
export const judgedOnLoop = async (
    services: ServiceabilityDeps,
    provider: AgentProvider,
    harness: AgentHarness,
    model: string | undefined,
): Promise<readonly JudgedAccount[] | undefined> => {
    if (pinnedPerRequest(provider, harness) !== undefined) {
        return undefined;
    }
    const rows = await judgedAccounts(services, provider, modelRef(model));
    if (!listsOtherLoops(provider)) {
        return rows;
    }
    const serving = new Set((await accountsOnLoop(services, provider, harness)).map((account) => account.id));
    return rows.filter((row) => serving.has(row.id));
};

/**
 * The account a turn naming no account would run on now, for `provider` and `model` (absent: the turn names none): the
 * very pick the turn makes, on the loop `narrow` names (an AgentHarness; absent, or one this daemon does not know, the
 * provider's default) and among the accounts it allows (the asker's reach, account-reach.ts; absent, every one). A routed
 * loop answers the account the gateway would pin its next request to. Undefined where the provider has no account to
 * place on. What every window draws (capacity-feed.ts, with no narrowing) and usage.placement answers.
 */
export const placementFor = async (services: PlacementDeps, provider: AgentProvider, model: string | undefined, narrow: PlacementNarrowing = {}): Promise<string | undefined> => {
    const harness = AgentHarnessSchema.catch("native").parse(narrow.loop ?? "native");
    const allows = narrow.allows ?? (() => true);
    const routed = pinnedPerRequest(provider, harness);
    if (routed !== undefined) {
        // Among the translator's credentials alone: the provider's own door may hold sign-ins of another loop beside them.
        const credentials = new Set((await services.cliProxy.accounts())[routed].map((credential) => credential.name));
        return (await pinOrder(services, provider, model, (account) => credentials.has(account) && allows(account)))[0];
    }
    const accounts = (await accountsOnLoop(services, provider, harness)).filter((account) => allows(account.id));
    return (await unnamedPlacement(services, provider, accounts, await turnModelOf(services, provider, model)))?.id;
};

/* ---- a move off an account that cannot serve ------------------------------------------------------------------ */

/**
 * Where a turn goes off an account that cannot serve it, among `others` (judged for its model, the account it leaves
 * left out): the planner's pick where it carries the provider, else the move rule's (account-moves.ts moveDestination:
 * proven room, else, where the provider publishes no allowance or every account with a reading is refused, an account
 * nothing has refused), fewer turns first between alike. Off a `spent` account, which reopens by itself, never onto one
 * the turn would empty within minutes (budget-planner.ts cutShort); off any other, onto whatever room there is.
 * Undefined: nowhere to go.
 */
export const moveTarget = async <R extends JudgedAccount>(
    services: PlaceDeps,
    provider: AgentProvider,
    model: string | undefined,
    others: readonly R[],
    leaving: "spent" | "unservable",
): Promise<R | undefined> => {
    const short = leaving === "spent" ? await askPlanner(services, provider, model, others, cutShort) : undefined;
    const lasting = short === undefined ? others : others.filter((row) => !short.has(row.id));
    const target = (await planned(services, provider, model, lasting)) ?? moveDestination(leastBusyFirst(provider, others), reportsPlanLimits(provider));
    return target !== undefined && short?.has(target.id) === true ? undefined : target;
};

/**
 * Where a turn on `narrow.harness` moves off a spent `from` (moveTarget), reading the verdicts itself, among the accounts serving
 * its loop (judgedOnLoop) that `allows` admits. A loop whose requests the gateway pins answers nothing: it already tried
 * every account before a refusal reached the turn.
 */
export const moveDestinationFor = async (
    services: PlaceDeps,
    provider: AgentProvider,
    model: string | undefined,
    narrow: { readonly from: string | undefined; readonly harness: AgentHarness; readonly allows?: ((account: string) => boolean) | undefined },
): Promise<string | undefined> => {
    const allows = narrow.allows ?? (() => true);
    // verdicts that cannot be read move nothing; the turn stays held where it was refused.
    const rows = await judgedOnLoop(services, provider, narrow.harness, model).catch((): readonly JudgedAccount[] => []);
    return rows === undefined ? undefined : (await moveTarget(services, provider, model, rows.filter((row) => row.id !== narrow.from && allows(row.id)), "spent"))?.id;
};

/* ---- a cold conversation's re-placement ------------------------------------------------------------------------- */

/**
 * The account a cold conversation would be re-placed on among `others` (judged for its model, its own account left
 * out): proven room only, the planner's pick where it carries the provider, else the best by the rule (plan-pools.ts
 * bestWithRoom). Whether that is worth a move is account-placement.ts's to weigh.
 */
export const coldTarget = async <R extends JudgedAccount>(services: PlaceDeps, provider: AgentProvider, model: string | undefined, others: readonly R[]): Promise<R | undefined> =>
    (await planned(services, provider, model, others)) ?? bestWithRoom(others);

/* ---- a routed request's pin order -------------------------------------------------------------------------------- */

/* A SPENT ACCOUNT IS STILL ASKED, AFTER EVERY ONE WITH ROOM. A refusal the gateway filed names its account, and only an
   answer pinned to that account settles it (translator-gateway.ts settleOn): the turn's own answer names the
   subscription, not the account the request landed on (frame-effects.ts readingAccount), and a refusal that named its
   reset outranks every reading of the account until then (refusal-verdict.ts verdictOn). Left out of the ranking, a
   spent account was never asked again, so once every account read spent each request went unpinned, was answered, and
   settled nothing: a ChatGPT allowance OpenAI reset early read empty in every window while the person's forced Codex
   sends went through, and the composer kept booking them for the old reset (2026-11-13). So after every account with
   room, the spent ones that refused longest ago are asked too, at most SPENT_PROBES of them: one still spent refuses
   again at the cost of a round trip, and the one that answers is settled the moment its answer comes whole. A bench, a
   revoked sign-in or a lost seat is never asked: no window reopening lifts those. */
const SPENT_PROBES = 2;

/* AN ACCOUNT WHOSE PLAN HAS THE MODEL IS ASKED BEFORE A REQUEST ENDS ON ANOTHER'S PLAN LACKING IT. The translator's table
   of what each plan includes is its own (translator-models.ts), so an account it lists a model for can still be refused
   it by the provider. On 2026-12-20 GPT-6 Chat Thinking was on the Team sign-in's plan alone, the Team one was spent and
   benched until 13:07, and the translator listed the model for both Free sign-ins too: both read ready, both were asked,
   ChatGPT refused both as off their plan, and the loop was handed that refusal. The turn failed as "The
   'gpt-6-chat-thinking' model is not supported", a model the picker had just offered, where it should have been held
   until the Team allowance came back at 13:07. So an account that has the model and is only waiting for it (spent past
   the probes, or benched until an instant) is held back, and asked only when every account asked before it said its plan
   lacks the model (translator-gateway.ts placed): its own refusal, a spent allowance or the translator's bench, is what
   the loop gets, and the turn waits for its reopening. At most HELD_ASKS of them, the one back soonest first. */
const HELD_ASKS = 1;

/**
 * A routed request's pin order in its three parts: the accounts that can serve, best first; the spent ones probed after
 * them; and those that have the model but wait for it, asked only once every other said its plan lacks it.
 */
export interface PinGroups {
    readonly serving: readonly string[];
    readonly probes: readonly string[];
    readonly held: readonly string[];
}

/**
 * The accounts of a routed provider a request for `model` may be pinned to, in the order they are asked: those the
 * verdict says can serve it (ready, or nothing known against them) best first by the one rule every pick follows, then at
 * most SPENT_PROBES the verdict calls spent, the one refused longest ago first; only those `pinnable` admits (the
 * gateway's: the translator knows them by a prefix).
 */
export const pinOrder = async (
    services: ServiceabilityDeps,
    provider: AgentProvider,
    model: string | undefined,
    pinnable: (account: string) => boolean = () => true,
): Promise<readonly string[]> => {
    const { serving, probes } = await pinGroups(services, provider, model, pinnable);
    return [...serving, ...probes];
};

/* A REQUEST WITH NO ACCOUNT TO PIN MUST NOT LAND ON ONE WAITING ON ITS OWNER. With no candidate, the gateway sends the
   request unpinned and the translator picks the credential itself, by its own round robin, knowing only its own bench of
   an account Google wants verified, which lapses within the hour and with every restart of it (translator-verification.ts).
   So where every account the provider has is out of the pin order and some of them wait on their owner, the gateway
   answers with the provider's ask instead of sending it. An account that could serve but has no prefix keeps the
   unpinned send, since the translator may well pick it. */

/**
 * The accounts of a routed provider waiting on their owner's verification (blocked, `verify`), when none is left that a
 * request for `model` could land on: ready, unmeasured, or spent and so probed, whether the translator knows it by a
 * prefix or not. Empty otherwise, and empty where none waits.
 */
export const ownerWaitsOnAll = async (services: ServiceabilityDeps, provider: AgentProvider, model: string | undefined): Promise<readonly string[]> => {
    const rows = await serviceabilities(services, provider, modelRef(model));
    if (rows.some(({ state }) => state.kind === "ready" || state.kind === "unknown" || state.kind === "spent")) {
        return [];
    }
    return rows.flatMap(({ id, state }) => (state.kind === "blocked" && state.fix === "verify" ? [id] : []));
};

/**
 * The same order as its two parts (pinOrder), for the gateway, which reorders within each part (an account resting from
 * a throttle goes behind the others there) and never moves a spent probe ahead of an account that can serve; with the
 * accounts held back for a round every other account's plan refused (HELD_ASKS), which pinOrder leaves out.
 */
export const pinGroups = async (
    services: ServiceabilityDeps,
    provider: AgentProvider,
    model: string | undefined,
    pinnable: (account: string) => boolean = () => true,
): Promise<PinGroups> => {
    const [rows, onFile] = await Promise.all([serviceabilities(services, provider, modelRef(model)), services.providerRefusals.onFile()]);
    const left = rows.filter((row) => (row.state.kind === "ready" || row.state.kind === "unknown") && pinnable(row.id));
    const ranked: string[] = [];
    for (let best = preferredAccount(left); best !== undefined; best = preferredAccount(left)) {
        left.splice(left.indexOf(best), 1);
        ranked.push(best.id);
    }
    // When each account was last refused, so a probe goes round them rather than asking the same one every time.
    const refusedAt = (account: string): number =>
        Math.max(0, ...(onFile[provider] ?? []).flatMap((refusal) => (refusal.account === account ? [refusal.at] : [])));
    const probes = rows
        .filter((row) => row.state.kind === "spent" && pinnable(row.id))
        .toSorted((one, other) => refusedAt(one.id) - refusedAt(other.id))
        .map((row) => row.id)
        .slice(0, SPENT_PROBES);
    // Back soonest first; one that names no instant after every one that does.
    const backAt = (state: (typeof rows)[number]["state"]): number => reopensAtOf(state) ?? Number.POSITIVE_INFINITY;
    const held = rows
        .filter((row) => (row.state.kind === "spent" || (row.state.kind === "blocked" && row.state.fix === "wait")) && !probes.includes(row.id) && pinnable(row.id))
        .toSorted((one, other) => backAt(one.state) - backAt(other.state))
        .map((row) => row.id);
    return { serving: ranked, probes, held: held.slice(0, HELD_ASKS) };
};
