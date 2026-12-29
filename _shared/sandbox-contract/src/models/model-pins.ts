import type { AgentProvider, ModelPin } from "../schemas/agent.js";
import { EFFORT_TIER_VALUES } from "../schemas/endpoint-reasoning.js";
import { drawsNatively, isEndpointProvider } from "./agent-catalog.js";
import { kindsOf, takesKind } from "./endpoints/model-kinds.js";
import { latestInLine } from "./model-order.js";
import { jobAccepts, jobStaysHere, type ModelRole } from "./model-roles.js";
import type { FleetCapacity, ModelRef } from "./plan-pools.js";

// The order to try models in for a job's setup (model-setups.ts), shared by daemon and browser so both agree what a job
// will spend before it runs. An empty list resolves to nothing: the caller decides what that means (a helper is off; a
// run falls back to the chat's own pick).

// One provider's standing in the decision: can a turn go, and what its catalog holds. ACP agents have no rung here (an
// empty model id), but endpoint/<id> providers must be included, matching the picker's own options.
export interface ModelSource {
    // AgentProvider, not NativeProvider: an endpoint's id is user-created, no fixed union; nothing here ranks cost.
    readonly provider: AgentProvider;
    // Same connection predicate every surface gates on; a nonempty catalog does not imply ready to send.
    readonly ready: boolean;
    // The models it can run a turn on, newest-first order not assumed. readyChain never reads it (a pin is verbatim);
    // a preset setup is worked out from it (model-setups.ts `presetPins`) and an entry on the latest of its line is
    // resolved against it (followLatest), so a helper-only model is left out, and so is an id folded into another.
    readonly models: readonly string[];
    // The effort tiers each of those models publishes, by id; a model that publishes none, or a caller that read none, is
    // absent.
    readonly efforts?: Readonly<Record<string, readonly string[]>> | undefined;
    // What its models give back, by id, where its server says (endpoints/model-kinds.ts): a decision model it serves is named here
    // and not in `models`, which are the ones that write text. A model absent here writes text.
    readonly produces?: Readonly<Record<string, readonly string[]>> | undefined;
    // Weights this sandbox downloaded and serves itself, rather than a server the owner pointed it at.
    readonly installed?: boolean | undefined;
    // Its connected accounts by id, where the caller has read them: an entry naming an account not among them is stepped
    // over (readyChain). Absent where nobody read them, which judges no entry's account; a caller walking a list that
    // names one reads them (the daemon's run-role-model.ts, the editor's roleModel.ts).
    readonly accounts?: readonly string[] | undefined;
}

export interface ModelChoice {
    readonly provider: AgentProvider;
    readonly model: string;
    // The account that pays, where the entry names one (ModelPinSchema `account`); absent is the one with the most room.
    readonly account?: string | undefined;
}

// The account an entry names, or undefined where it leaves the account to the sandbox. An empty string, which a
// hand-edited file can hold, names none, as an empty knob does (turn-routing.ts).
export const pinnedAccount = (choice: Pick<ModelChoice, "account">): string | undefined =>
    choice.account === undefined || choice.account === `` ? undefined : choice.account;

// A (provider, model) pair on the wire: `${provider}:${modelId}`, the same key shape the picker mints. Used to compare
// entries and dedupe a role list.
export const modelPinKey = (choice: ModelChoice): string => `${choice.provider}:${choice.model}`;

// Splits on the first colon only: a provider id never contains one, a model id might. Exported since a stored key
// stores these keys.
export const parsePinned = (pinned: string): ModelChoice | undefined => {
    const separator = pinned.indexOf(`:`);
    if (separator <= 0 || separator === pinned.length - 1) {
        return undefined;
    }
    return { provider: pinned.slice(0, separator), model: pinned.slice(separator + 1) };
};

// One rung of a ladder: its model and the account it names. Two entries on one model are two rungs when they name
// different accounts ("Opus on the work account, then Opus on any"), and one when they name the same.
export const rungKey = (choice: ModelChoice): string => {
    const account = pinnedAccount(choice);
    return account === undefined ? modelPinKey(choice) : `${modelPinKey(choice)}\u0000${account}`;
};

// Whether an entry's account is still connected: one naming none is, and so is any while the caller read no accounts.
const accountConnected = (source: ModelSource, choice: ModelChoice): boolean => {
    const account = pinnedAccount(choice);
    return account === undefined || source.accounts === undefined || source.accounts.includes(account);
};

/** Whether an entry names an account its provider no longer has, as far as `sources` read them: stepped over by readyChain. */
export const accountGone = (sources: readonly ModelSource[], choice: ModelChoice): boolean => {
    const source = sources.find((candidate) => candidate.provider === choice.provider);
    return source !== undefined && !accountConnected(source, choice);
};

// The effort `wanted` becomes on a model offering `offered`: itself, else the strongest tier below it, else the weakest
// one there is. The editor clamps what it draws by the same rule (effortScale.ts `clampEffort`).
export const nearestEffort = (wanted: string, offered: readonly string[]): string => {
    const tiers: readonly string[] = EFFORT_TIER_VALUES;
    const ranked = offered.toSorted((left, right) => tiers.indexOf(left) - tiers.indexOf(right));
    return offered.includes(wanted) ? wanted : (ranked.findLast((tier) => tiers.indexOf(tier) <= tiers.indexOf(wanted)) ?? ranked[0] ?? wanted);
};

const onLatest = (pin: ModelPin, sources: readonly ModelSource[]): ModelPin => {
    const source = pin.latest === true ? sources.find((candidate) => candidate.provider === pin.provider) : undefined;
    const model = source === undefined ? undefined : latestInLine(source.models, pin.model);
    if (model === undefined || model === pin.model) {
        return pin;
    }
    const offered = source?.efforts?.[model];
    return { ...pin, model, ...(pin.effort === undefined || offered === undefined ? {} : { effort: nearestEffort(pin.effort, offered) }) };
};

/**
 * A list as it stands today, for a page that shows and edits it: each entry on the latest of its line (ModelPinSchema
 * `latest`) names the newest model its provider lists there, and stays on the latest. One whose provider's list was not
 * read, or no longer holds its line, keeps the model it was stored with.
 */
export const withLatest = (pins: readonly ModelPin[], sources: readonly ModelSource[]): readonly ModelPin[] => pins.map((pin) => onLatest(pin, sources));

/** A list as a run takes it: withLatest's models, as plain entries, since a run is on one model. */
export const followLatest = (pins: readonly ModelPin[], sources: readonly ModelSource[]): readonly ModelPin[] =>
    withLatest(pins, sources).map(({ latest: _latest, ...pin }) => pin);

/** Whether a list has an entry that must be resolved against its provider's models before it runs. */
export const followsLatest = (pins: readonly ModelPin[]): boolean => pins.some((pin) => pin.latest === true);

/** What an entry's model gives back: what its server says, else text, and pictures where its loop draws. */
export const pinKinds = (sources: readonly ModelSource[], pin: ModelPin): readonly string[] => {
    const kinds = kindsOf({ produces: sources.find((source) => source.provider === pin.provider)?.produces?.[pin.model] });
    return drawsNatively(pin.provider, pin.harness ?? "native") ? [...kinds, "image"] : kinds;
};

/**
 * Whether a picture can be drawn on an entry: its loop has a picture tool of its own, or its model is one of a connection's
 * that makes pictures, which the daemon asks itself. The Images job's rule on both sides (the daemon's
 * agent/run/images/image-backends.ts, the settings page's chip).
 */
export const pinDraws = (sources: readonly ModelSource[], pin: ModelPin): boolean =>
    drawsNatively(pin.provider, pin.harness ?? "native") || (isEndpointProvider(pin.provider) && pinKinds(sources, pin).includes("image"));

/** The entries of a list that can run a turn: a setup is shared with jobs that take a decision model, and no turn can. */
export const turnPins = (pins: readonly ModelPin[], sources: readonly ModelSource[]): readonly ModelPin[] =>
    pins.filter((pin) => pinKinds(sources, pin).includes("text"));

// The decision models this sandbox serves itself, as entries of a list.
const installedDeciders = (sources: readonly ModelSource[]): readonly ModelPin[] =>
    sources
        .filter((source) => source.ready && source.installed === true)
        .flatMap((source) =>
            Object.entries(source.produces ?? {}).flatMap(([model, produces]) => (produces.includes("decisions") ? [{ provider: source.provider, model }] : [])),
        );

/**
 * What one job makes of its setup, which other jobs share: the models of a kind it takes, in the setup's order. A job
 * that takes decisions asks this sandbox's own decision model first, unless the setup already says where one goes:
 * downloading one is asking for these jobs to run on it, and a setup worked out from what is connected could not name it.
 * A list written empty is a job switched off, which is read before this (model-setups.ts `ladderIsEmpty`). A job that
 * stays on this machine takes nothing of its setup but the sandbox's own decision models.
 */
export const jobPins = (role: ModelRole, pins: readonly ModelPin[], sources: readonly ModelSource[]): readonly ModelPin[] => {
    const accepts = jobAccepts(role);
    if (jobStaysHere(role)) {
        const own = installedDeciders(sources);
        const named = pins.filter((pin) => own.some((held) => held.provider === pin.provider && held.model === pin.model));
        return named.length > 0 ? named : own;
    }
    const taken = pins.filter((pin) => takesKind(accepts, pinKinds(sources, pin)));
    const named = taken.some((pin) => pinKinds(sources, pin).includes("decisions"));
    return !accepts.includes("decisions") || named ? taken : [...installedDeciders(sources), ...taken];
};

// Filters pinned entries to ready providers only, and an entry naming an account to one still connected; there is no
// floor beneath a written list, so an account left unnamed is never reached. Returns whole pins, not bare pairs, since
// the account, effort, thinking and harness must survive with the pick.
export const readyChain = (sources: readonly ModelSource[], pinned: readonly ModelPin[]): readonly ModelPin[] => {
    const ready = new Map(sources.filter((source) => source.ready).map((source) => [source.provider, source]));
    // Taken verbatim, unvalidated: the picker's custom-id escape hatch must run exactly the id it names.
    const requested = pinned.filter((pin) => {
        const source = ready.get(pin.provider);
        return source !== undefined && accountConnected(source, pin);
    });
    // First occurrence wins, whole: two entries can name one rung with different knobs, and the earlier is meant.
    const chain: ModelPin[] = [];
    for (const pin of requested) {
        if (!chain.some((held) => rungKey(held) === rungKey(pin))) {
            chain.push(pin);
        }
    }
    return chain;
};

// The model a rung asks capacity about (plan-pools.ts fleetCapacity): an ACP agent's empty id asks about the provider's
// accounts as a whole.
export const rungModel = (choice: ModelChoice): ModelRef | undefined => (choice.model === `` ? undefined : { id: choice.model });

// The accounts a rung's capacity is judged over: its own alone where it names one, so that account spent or blocked
// steps the rung over whatever room its siblings have; undefined (every account of the provider) where it names none.
export const rungAccounts = (choice: ModelChoice): ((account: string) => boolean) | undefined => {
    const account = pinnedAccount(choice);
    return account === undefined ? undefined : (candidate) => candidate === account;
};

// The rung a ready chain opens on: the first whose capacity (over rungAccounts) no connected account is spent on and that
// `steppedOver` (what else the caller knows, the daemon's failing streaks) lets through, else the head, since every
// reading that stepped one over is a snapshot that may already be stale. The daemon's run roles open on it
// (run-role-model.ts) and the editor names it on the job's button (roleModel.ts), each over the same capacity verdict,
// so the button never names a rung the run would step over. 2026-10-20: the editor took the head by readiness alone, and named a spent
// account's model while the run opened on the next.
export const openingRung = <T extends ModelChoice>(
    chain: readonly T[],
    capacityOf: (rung: T) => FleetCapacity | undefined,
    steppedOver: (rung: T) => boolean = () => false,
): T | undefined => chain.find((rung) => capacityOf(rung)?.kind !== `spent` && !steppedOver(rung)) ?? chain[0];
