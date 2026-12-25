import type { AccountUsage, ProviderRefusal, UsageWindow } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { AgentLoop, AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { loopsOf, PROVIDERS } from "@intentic/sandbox-contract/models/agent-catalog";
import { newerRelease } from "@intentic/sandbox-contract/models/model-order";
import { drawingLoop } from "@intentic/sandbox-contract/models/providers/provider-traits";
import { bindingWindow, gatingWindows, groupOfWindow, SPENT_UTILIZATION, type ModelRef } from "@intentic/sandbox-contract/models/plan-pools";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { NATIVE_PROVIDERS, type NativeProvider } from "@intentic/sandbox-contract/models/provider-specs";
import type { Services } from "../../composition.js";
import { type AccountsJudge, accountsJudge, type JudgedAccount } from "../../usage/serviceability/serviceability.js";
import { opt } from "../../opt.js";
import { modelRunOut, poolName, type RunOut, type RunOuts } from "../../usage/run-outs.js";
import { runningOn } from "../run/turn/turn-pulse.js";
import { childCostOf, forecastBudget } from "../run/spend/budget-planner.js";
import { forecastWords } from "../run/spend/budget-words.js";
import { hearPoolSignalsSoon } from "../../usage/pool-signal-hearing.js";

// What a parent may spend on a child right now: connected providers, their models' headroom, and how much. Reads happen
// once per provider, not per model, and every model is judged on that reading by the one rule the spawn gate, the role
// ladder and the picker read (serviceability.ts accountsJudge, over plan-pools.ts fleetOf): servable with room measured,
// servable unmeasured (marked unmetered), or spent (left out, by name). The gate refuses a spawn the same rule calls
// spent (child-listing.ts, spentRung).

/** Remaining headroom in the pool gating this model, when the plan publishes one, and whose reading it is. */
export interface ModelHeadroom {
    // 0-100, from the account with the most room left. Rounded: the reading is only an estimate.
    readonly percentLeft: number;
    // What the plan calls this pool ("Weekly", "Opus", "five-hour"); absent for an undivided allowance. Named whenever
    // the account has another pool the model spends too, so the figure says which one it is.
    readonly pool?: string;
    // The account's other pools this model spends, with what each has left: "84% left" read as the five-hour window
    // when it was the weekly one, and the five-hour one fresh, is how a fan-out misjudges what one window holds.
    readonly others?: readonly { readonly pool: string; readonly percentLeft: number }[];
    // Whose figure it is: that account's label, since several accounts of one provider read differently.
    readonly account?: string;
    // When that reading was taken, epoch ms: a figure is only as current as its reading.
    readonly readAt?: number;
    // Present while re-reading that account keeps failing: the figure is its last good reading, and may be well past.
    readonly stale?: { readonly since: number; readonly reason: string };
    // How the provider's other accounts stand for this model, present only when some cannot serve it: a figure off the
    // best account says nothing of the rest. Gemini read "83% left" off one of three ready accounts while 22 others were
    // benched for a week, and a fan-out spent the three in twelve minutes (2026-10-17).
    readonly fleet?: AccountsStanding;
}

/** How many of a provider's accounts can serve a model, and when the first of the others is back. */
export interface AccountsStanding {
    readonly ready: number;
    readonly total: number;
    // Epoch seconds when the first account that cannot serve now is back, where any says; absent for none named.
    readonly backAt?: number;
}

export interface SpawnableModel {
    readonly id: string;
    readonly label: string;
    // Absent means nothing on file measures this model's allowance; not the same as no room.
    readonly headroom?: ModelHeadroom;
    // Epoch ms of the last reading of its allowance, where there is no headroom because every window of that reading has
    // closed since: metered, and unread. Kimi's read "not metered" four days after its last reading, and a fan-out of four
    // spent its five-hour window in ten minutes (2026-12-14).
    readonly lastReadAt?: number;
}

export interface SpawnableProvider {
    readonly id: AgentProvider;
    readonly label: string;
    // In the provider's own preference order, with spent models and older releases (`older`) removed.
    readonly models: readonly SpawnableModel[];
    // Those with room that a connected provider, this one or another, serves a newer release of: counted rather than
    // offered, and still spawned when named. Absent when there is none.
    readonly older?: readonly SpawnableModel[];
    // How many models were left out because every connected account is at the cap for them.
    readonly spent: number;
    // Those same models by name, so a spawn naming one can be refused for the right reason rather than for being absent
    // from `models` (a catalog that failed to read also leaves it empty). Optional like `reopensAt`: `spent` is the
    // count every reader needs, this is the detail a refusal quotes.
    readonly spentModels?: readonly { readonly id: string; readonly label: string; readonly reopensAt?: number }[];
    // Epoch seconds when the soonest one reopens, where the provider said; meaningful only with `spent > 0`.
    readonly reopensAt?: number;
    // Accounts past their plan that hold paid credits (AccountUsage.paidCredits), by name: said beside a spent model, so
    // the owner knows the credits are there and that nothing here spends them unasked. Absent when none does.
    readonly paidCredits?: readonly string[];
    // The loops a spawn may name as its harness, the default first; absent or one long means there is no choice.
    readonly loops?: readonly AgentLoop[];
    // The loop on which its models make pictures with a tool of their own (contract provider-traits.ts `draws`): a
    // child that must draw is spawned there. Absent for a provider whose models do not draw.
    readonly draws?: AgentLoop;
    // This sandbox's agents running on the provider right now, by model; absent when none is. What a fan-out adds to.
    readonly running?: Readonly<Record<string, number>>;
    // When its allowance last ran out, and under how many of this sandbox's agents (usage/run-outs.ts): the rate beside
    // the level, so a parent can see how fast a fan-out on it spends a window. The pool the budget line's model spends,
    // never another one of the provider's (2026-11-08); the newest of any where the line names no model.
    readonly lastRunOut?: RunOut;
    // The fan-out planner's projection for children of its heaviest model, in words (agent/run/spend/budget-words.ts): each
    // account's standing and how many more fit now. Absent for a provider whose accounts read no figure.
    readonly budget?: string;
    // Epoch ms of the newest spent allowance on one of its accounts that another of the owner's sandboxes on the same
    // account met, still standing (agent/providers/accounts/pool-signals.ts): said beside the level, since it is no refusal of this one's.
    readonly heardRunOut?: number;
}

// A provider's accounts read once and judged on each model of its catalog by the serviceability rule (accountsJudge): the
// same facts for every provider, Claude's seat marks, the translator's benches and a door's plain rows alike, with every
// refusal on file. An unreadable list leaves the provider with nothing on file, read as unmetered rather than empty.
const NOTHING_ON_FILE: AccountsJudge = { facts: [], accounts: () => [], capacity: () => ({ kind: "unknown" }) };
const judgeOf = (services: Services, provider: AgentProvider): Promise<AccountsJudge> =>
    // allow(silent-catch): the listing is advice, and one provider's trouble must not silence the rest.
    accountsJudge(services, provider).catch(() => NOTHING_ON_FILE);

// The pool a figure is about, by the name a person uses: always where the account has another pool the model spends,
// else only one the plan scopes to some models (an undivided allowance is just "the allowance").
const namedPool = (pool: UsageWindow, label: string | undefined, amongOthers: boolean): string | undefined =>
    amongOthers ? poolName({ label, periodSeconds: pool.periodSeconds }) : pool.gates === "all" || label === undefined ? undefined : label;

// Every other window on the account this model spends, roomiest last, each named and with what it has left. A pool the
// plan meters for some models only (Claude's "Fable" or "Opus" slice) is left out when it is not the binding one: it caps
// spend inside the account's allowance and adds no room, yet "weekly 26% left (Fable 100% left)" read as an untouched
// second pool, and on 2026-12-05 an agent moved nine children from Opus to Fable onto the same 26% at twice the price.
const otherPools = (usage: AccountUsage | undefined, model: ModelRef, binding: UsageWindow | undefined): { readonly pool: string; readonly percentLeft: number }[] =>
    gatingWindows(usage, model)
        .filter((window) => window !== binding && window.gates === "all")
        .toSorted((left, right) => right.utilization - left.utilization)
        .flatMap((window) => {
            const pool = poolName({ label: window.label ?? groupOfWindow(usage, window.id)?.label, periodSeconds: window.periodSeconds });
            return pool === undefined ? [] : [{ pool, percentLeft: Math.max(0, Math.round(SPENT_UTILIZATION - window.utilization)) }];
        });

type Roomy = { readonly reading: JudgedAccount["facts"]; readonly room: number };
const roomiest = (rows: readonly Roomy[]): Roomy | undefined =>
    rows.reduce<Roomy | undefined>((most, next) => (most === undefined || next.room > most.room ? next : most), undefined);

// Most room any one account the rule calls ready has left for this model, each judged for it with the provider's standing
// refusals; undefined if none has proven room. A reading that can still be re-read wins over one that cannot, whatever it
// says: a stale figure is quoted only when it is all there is, and then marked stale.
const bestHeadroom = (accounts: readonly JudgedAccount[], model: ModelRef): ModelHeadroom | undefined => {
    const ready = accounts.flatMap((account) => (account.state.kind === "ready" ? [{ reading: account.facts, room: account.state.room }] : []));
    const best = roomiest(ready.filter((row) => row.reading.usage?.unread === undefined)) ?? roomiest(ready);
    if (best === undefined) {
        return undefined;
    }
    const fleet = standingOf(accounts, ready.length);
    const pool = bindingWindow(best.reading.usage, model);
    const poolLabel = pool === undefined ? undefined : pool.label ?? groupOfWindow(best.reading.usage, pool.id)?.label;
    const unread = best.reading.usage?.unread;
    const others = otherPools(best.reading.usage, model, pool);
    return {
        percentLeft: Math.max(0, Math.round(best.room)),
        ...opt("pool", pool === undefined ? undefined : namedPool(pool, poolLabel, others.length > 0)),
        ...(others.length === 0 ? {} : { others }),
        account: best.reading.label ?? best.reading.account,
        ...opt("readAt", best.reading.usage?.measuredAt),
        ...opt("stale", unread === undefined ? undefined : { since: unread.since, reason: unread.reason }),
        ...opt("fleet", fleet),
    };
};

// When the model's allowance was last read, where no account is ready to say more and one was read for it once: every
// window of that reading has closed since (plan-pools.ts usageAt), so it judges unknown rather than ready.
const lastReadOf = (accounts: readonly JudgedAccount[], model: ModelRef): number | undefined => {
    const lapsed = accounts.filter((account) => account.state.kind === "unknown" && gatingWindows(account.facts.usage, model).length > 0);
    return lapsed.length === 0 ? undefined : Math.max(...lapsed.map((account) => account.facts.usage?.measuredAt ?? 0));
};

// The fleet's standing beside the best figure; undefined while every account can serve.
const standingOf = (accounts: readonly JudgedAccount[], ready: number): AccountsStanding | undefined => {
    if (ready === accounts.length) {
        return undefined;
    }
    const back = accounts.flatMap(({ state }) => {
        const at = state.kind === "blocked" ? state.until : state.kind === "spent" ? state.reopensAt : undefined;
        return at === undefined ? [] : [at];
    });
    return { ready, total: accounts.length, ...opt("backAt", back.length === 0 ? undefined : Math.min(...back)) };
};


// Earliest instant among those given, ignoring undefineds; any one pool reopening makes the provider spendable again.
const soonest = (instants: readonly (number | undefined)[]): number | undefined =>
    instants.reduce<number | undefined>((best, at) => (at !== undefined && (best === undefined || at < best) ? at : best), undefined);

/* AN OLDER RELEASE IS NOT ON OFFER (2026-12-25). Every release a provider still serves was listed beside its current one,
   so Google's row opened with claude-opus-5-5-high at "100% left" while Claude's said no more claude-opus-5-6 children
   fit, and a parent put its subagent on the older Opus. The line is read across every connected provider's catalog,
   whatever allowance the newer release has left: a child on it waits for room, which is not a reason to run the old one.
   Not refused by name: a person comparing releases asks for them by theirs. */

// The judge reads the provider's refusals on file beside the readings: a plan that just said no ("usage limit, try again
// at 3:38 PM") is spent in the very next listing, whatever its usage endpoint still reports, and a Cursor model it
// refused is spent though Cursor publishes no reading at all (2026-10-13: listed as "not metered" through seven refused
// spawns, when only the role ladder read its refusals).
const spendable = (
    provider: NativeProvider,
    catalog: { models: Model[] },
    judge: AccountsJudge,
    // Every model id the connected providers list, this one's included.
    served: readonly string[],
    load: { readonly running?: Readonly<Record<string, number>> | undefined } = {},
): SpawnableProvider => {
    // A thinking level folded into another row (Google's `gemini-4-neon-high`) is that row's effort, not a model to name.
    const judged = catalog.models.filter((model) => model.foldedInto === undefined).map((model) => {
        const ref: ModelRef = { id: model.id, label: model.label };
        return { model, ref, capacity: judge.capacity(ref) };
    });
    const out = judged.flatMap((row) => (row.capacity.kind === "spent" ? [{ ...row, capacity: row.capacity }] : []));
    const rows = judged
        .filter((row) => row.capacity.kind !== "spent")
        .map((row) => {
            const headroom = bestHeadroom(judge.accounts(row.ref), row.ref);
            const lastReadAt = headroom === undefined ? lastReadOf(judge.accounts(row.ref), row.ref) : undefined;
            return { id: row.model.id, label: row.model.label, ...(headroom === undefined ? {} : { headroom }), ...opt("lastReadAt", lastReadAt) };
        });
    const older = rows.filter((row) => newerRelease(served, row.id) !== undefined);
    const reopensAt = soonest(out.map((row) => row.capacity.reopensAt));
    const credited = [
        ...new Set(out.flatMap((row) => judge.accounts(row.ref).flatMap(({ facts }) => (facts.usage?.paidCredits === true ? [facts.label ?? facts.account] : [])))),
    ];
    return {
        id: provider,
        label: PROVIDERS.find((row) => row.value === provider)?.label ?? provider,
        models: rows.filter((row) => !older.includes(row)),
        ...(older.length === 0 ? {} : { older }),
        spent: out.length,
        // What was left out, by name: a spawn onto one of them is refused naming it, not merely counted (children.ts).
        spentModels: out.map((row) => ({ id: row.model.id, label: row.model.label, ...opt("reopensAt", row.capacity.reopensAt) })),
        ...(reopensAt === undefined ? {} : { reopensAt }),
        ...(credited.length === 0 ? {} : { paidCredits: credited }),
        loops: loopsOf(provider),
        ...opt("draws", drawingLoop(provider)),
        ...opt("running", load.running),
    };
};

// This sandbox's agents running on a provider right now, by model; undefined when none is.
const runningByModel = (provider: string): Readonly<Record<string, number>> | undefined => {
    const running = runningOn(provider);
    if (running.length === 0) {
        return undefined;
    }
    const byModel: Record<string, number> = {};
    for (const pulse of running) {
        const model = pulse.model ?? "default";
        byModel[model] = (byModel[model] ?? 0) + 1;
    }
    return byModel;
};

// What a child could be started on right now, connected providers only. Failure is per provider: a slow or dead
// model-catalog read reports that provider with no models rather than dropping the whole listing.
export const spawnableProviders = async (services: Services): Promise<readonly SpawnableProvider[]> => {
    // allow(silent-catch): a run-out record that cannot be read only costs the listing its rate, never its levels.
    const runOutsRead = async (): Promise<RunOuts> => services.runOuts.read();
    // What the owner's other sandboxes ran out of on these accounts, filed first so this listing already judges it.
    await hearPoolSignalsSoon();
    // allow(silent-catch): a ledger that cannot be read here costs the listing its "seen in another sandbox" note only.
    const [ready, runOuts, refusals] = await Promise.all([
        services.providerReadiness(),
        runOutsRead().catch((): RunOuts => ({})),
        services.providerRefusals.onFile().catch((): Record<string, readonly ProviderRefusal[]> => ({})),
    ]);
    const connected = await Promise.all(
        NATIVE_PROVIDERS.filter((provider) => ready[provider]).map(async (provider) => {
            const [catalog, judge] = await Promise.all([services.providerCatalogs[provider].models().catch(() => ({ models: [] })), judgeOf(services, provider)]);
            return { provider, catalog, judge };
        }),
    );
    const served = connected.flatMap(({ catalog }) => catalog.models.map((model) => model.id));
    return Promise.all(
        connected.map(async ({ provider, catalog, judge }) => {
            const row = spendable(provider, catalog, judge, served, { running: runningByModel(provider) });
            const model = judge.facts.length === 0 ? undefined : budgetModel(services, row);
            const lastRunOut = modelRunOut(runOuts, provider, judge.facts.map((reading) => reading.usage), model);
            const budget = model === undefined ? undefined : await budgetLine(services, row.id, model, judge.accounts({ id: model }));
            return { ...row, ...opt("lastRunOut", lastRunOut), ...opt("budget", budget), ...opt("heardRunOut", heardRunOutOf(refusals[provider])) };
        }),
    );
};

// The newest standing spent allowance another sandbox on the same account met, among a provider's refusals on file.
const heardRunOutOf = (refusals: readonly ProviderRefusal[] | undefined): number | undefined => {
    const heard = (refusals ?? []).filter((refusal) => refusal.source === "another-sandbox").map((refusal) => refusal.at);
    return heard.length === 0 ? undefined : Math.max(...heard);
};

// Quote the largest estimated assignment among the models in use, older releases too, or across those on offer when idle.
// A majority of short Sonnet tasks once set the forecast for a mixed batch of Sonnet and Opus.
const budgetModel = (services: Services, row: SpawnableProvider): string | undefined => {
    const active = [...row.models, ...(row.older ?? [])].filter((model) => (row.running?.[model.id] ?? 0) > 0);
    const candidates = active.length > 0 ? active : row.models;
    return candidates.reduce<{ readonly id: string; readonly cost: number } | undefined>((heaviest, model) => {
        const { tokensPerHour, hours } = childCostOf(services, row.id, model.id);
        const cost = tokensPerHour * hours;
        return heaviest === undefined || cost > heaviest.cost ? { id: model.id, cost } : heaviest;
    }, undefined)?.id;
};

// The provider's budget line for children of `model`, where its accounts read a figure.
const budgetLine = async (services: Services, provider: AgentProvider, model: string, accounts: readonly JudgedAccount[]): Promise<string | undefined> => {
    // allow(silent-catch): the budget line is advice beside the figures; a projection that cannot be read leaves them alone.
    const forecast = await forecastBudget(services, { provider, model, accounts }).catch(() => undefined);
    return forecast === undefined ? undefined : forecastWords(forecast, model);
};

// Reopen time in words rather than an absolute instant, since the daemon does not know the reader's timezone.
// Deliberately coarse: the number is only the provider's own estimate.
const inWords = (reopensAt: number, now: number): string => {
    const seconds = reopensAt - Math.floor(now / 1000);
    if (seconds <= 60) {
        return `any moment`;
    }
    if (seconds < 3_600) {
        return `in about ${Math.round(seconds / 60)} min`;
    }
    if (seconds < 36 * 3_600) {
        return `in about ${Math.round(seconds / 3_600)}h`;
    }
    return `in about ${Math.round(seconds / 86_400)} days`;
};

// How long ago an instant was, in words as coarse as the reading it dates.
const agoWords = (at: number, now: number): string => {
    const minutes = Math.max(0, Math.round((now - at) / 60_000));
    if (minutes < 2) {
        return `just now`;
    }
    if (minutes < 90) {
        return `${minutes} min ago`;
    }
    const hours = Math.round(minutes / 60);
    return hours < 36 ? `${hours}h ago` : `${Math.round(hours / 24)} days ago`;
};

// A figure with whose it is and how old: a reading hours old, or one that can no longer be re-read, is said as such
// rather than passing for the plan's state now. The account's other pools ride beside it, so "84% left" says it is the
// weekly figure, with the five-hour window fresh beside it.
const headroomText = (headroom: ModelHeadroom, now: number): string => {
    const pool = headroom.pool === undefined ? `` : `${headroom.pool} `;
    const whose = headroom.account === undefined ? `` : ` on ${headroom.account}`;
    const others = (headroom.others ?? []).map((other) => `${other.pool} ${other.percentLeft}%`);
    const beside = others.length === 0 ? `` : ` (${others.join(`, `)} left)`;
    const read = headroom.readAt === undefined ? `` : `, read ${agoWords(headroom.readAt, now)}`;
    const stale =
        headroom.stale === undefined
            ? ``
            : `, STALE: re-reading it has failed since ${agoWords(headroom.stale.since, now)} (${headroom.stale.reason})`;
    return `${pool}${headroom.percentLeft}% left${whose}${beside}${read}${stale}${fleetText(headroom.fleet, now)}`;
};

// "; 3 of 25 accounts ready, the next back in about 7 days": the figure is the best account's, and the rest are out.
const fleetText = (fleet: AccountsStanding | undefined, now: number): string => {
    if (fleet === undefined) {
        return ``;
    }
    const back = fleet.backAt === undefined ? `` : `, the next back ${inWords(fleet.backAt, now)}`;
    return `; ${String(fleet.ready)} of ${String(fleet.total)} accounts ready${back}`;
};

const NOT_METERED = `not metered`;

// Named only where there is a choice: the harness values a spawn may pass, so an agent never has to guess one.
const loopsText = (loops: readonly AgentLoop[] | undefined): string =>
    loops === undefined || loops.length < 2 ? `` : `; harness: ${loops.map((loop, index) => (index === 0 ? `${loop} (default)` : loop)).join(`, `)}`;

// Which of its loops makes pictures, for a parent choosing where a child that must draw runs.
const drawsText = (loop: AgentLoop | undefined): string => (loop === undefined ? `` : `; draws images (harness ${loop})`);

// "gpt-6.1-sol ×3, gpt-6-sol": how many agents on each model, the busiest first.
const modelCounts = (models: Readonly<Record<string, number>>): string =>
    Object.entries(models)
        .toSorted((left, right) => right[1] - left[1])
        .map(([model, count]) => (count === 1 ? model : `${model} ×${String(count)}`))
        .join(`, `);

const agentCount = (models: Readonly<Record<string, number>>): number => Object.values(models).reduce((sum, count) => sum + count, 0);

const agentsWord = (count: number): string => (count === 1 ? `1 agent` : `${String(count)} agents`);

// How long a window lasted, as coarsely as its reading dates it.
const spanWords = (ms: number): string => {
    const minutes = Math.max(1, Math.round(ms / 60_000));
    if (minutes < 90) {
        return `${String(minutes)} min`;
    }
    const hours = Math.round(minutes / 60);
    return hours < 48 ? `${String(hours)}h` : `${String(Math.round(hours / 24))} days`;
};

// What a fan-out adds to: this sandbox's agents on the provider now. Said only when there are some.
const runningText = (running: Readonly<Record<string, number>> | undefined): string =>
    running === undefined || agentCount(running) === 0 ? `` : `; ${agentsWord(agentCount(running))} of this sandbox running on it now (${modelCounts(running)})`;

// The rate beside the level: when the allowance last ran out, how far into its window, and under how many agents.
const runOutText = (runOut: RunOut | undefined, now: number): string => {
    if (runOut === undefined) {
        return ``;
    }
    const into = runOut.openedAt === undefined || runOut.openedAt > runOut.at ? `` : `, ${spanWords(runOut.at - runOut.openedAt)} into its ${runOut.pool ?? `allowance`} window`;
    const agents = agentCount(runOut.models);
    const under = agents === 0 ? `` : `, with ${agentsWord(agents)} of this sandbox on it (${modelCounts(runOut.models)})`;
    return `; last ran out ${agoWords(runOut.at, now)}${into}${under}`;
};

// Paid credits are never a fallback: the owner decides to spend them, so a spent plan only says they are there.
const creditsText = (accounts: readonly string[] | undefined): string =>
    accounts === undefined || accounts.length === 0
        ? ``
        : ` (${accounts.join(`, `)} ${accounts.length === 1 ? `holds` : `hold`} paid credits past the plan; they are not spent unless the owner chooses to)`;

// A run-out heard rather than met: no agent of this sandbox spent it, so it is said apart from the rate above.
const heardText = (at: number | undefined, now: number): string => (at === undefined ? `` : `; ran out in another sandbox on the same account ${agoWords(at, now)}`);

// The older releases left off the listing: counted, or under `--all` named with what each has left.
const olderText = (older: readonly SpawnableModel[] | undefined, now: number, all: boolean): string => {
    if (older === undefined || older.length === 0) {
        return ``;
    }
    return all
        ? `; older releases: ${modelsText(older, now, Number.POSITIVE_INFINITY)}`
        : `; ${String(older.length)} older ${older.length === 1 ? `release` : `releases`} not listed (\`agents providers --all\`)`;
};

const providerText = (provider: SpawnableProvider, now: number, all: boolean): string => {
    const older = olderText(provider.older, now, all);
    const load = `${runningText(provider.running)}${runOutText(provider.lastRunOut, now)}${heardText(provider.heardRunOut, now)}${provider.budget === undefined ? `` : `; ${provider.budget}`}`;
    if (provider.models.length === 0) {
        const renews = provider.reopensAt === undefined ? `` : `, renews ${inWords(provider.reopensAt, now)}`;
        // Three different silences: nothing left to spend, nothing but releases served newer elsewhere, nothing at all.
        const reason =
            provider.spent > 0
                ? `every ${older === `` ? `` : `current `}model is out of allowance${renews}${creditsText(provider.paidCredits)}`
                : older === ``
                  ? `no models published`
                  : `only older releases of models another connected provider serves`;
        return `${provider.id}: ${reason}${older}${load}`;
    }
    const held = provider.spent === 0 ? `` : ` — ${provider.spent} more out of allowance${creditsText(provider.paidCredits)}`;
    return `${provider.id}: ${modelsText(provider.models, now, all ? Number.POSITIVE_INFINITY : UNMETERED_NAMED)}${held}${older}${load}${loopsText(provider.loops)}${drawsText(provider.draws)}`;
};

// How many unmetered models are named before the rest are counted. A provider that publishes no allowance has every
// model in one undifferentiated list — Cursor alone prints 45 of them, each reading "(not metered)" — which a model
// reads before every fan-out for no information at all. The listing is in the provider's own preference order, so the
// ones named are the ones worth naming.
const UNMETERED_NAMED = 8;

// Models that read alike are listed once, under the one figure they share: Claude's fourteen models on one account
// printed one figure fourteen times, which is noise a reader skims past to the number that mattered.
const grouped = (rows: readonly { readonly id: string; readonly text: string }[]): string[] => {
    const groups = new Map<string, string[]>();
    for (const row of rows) {
        groups.set(row.text, [...(groups.get(row.text) ?? []), row.id]);
    }
    return [...groups.entries()].map(([text, ids]) => `${ids.join(`, `)} (${text})`);
};

// What a metered model's figure says: its headroom, or when its allowance was last read, every window of that reading since closed.
const figureText = (model: SpawnableModel, now: number): string | undefined =>
    model.headroom !== undefined ? headroomText(model.headroom, now) : model.lastReadAt === undefined ? undefined : `metered, last read ${agoWords(model.lastReadAt, now)}`;

// Metered models always print their figure; unmetered ones past the cap are counted instead of named.
const modelsText = (models: readonly SpawnableModel[], now: number, named: number): string => {
    const metered = models.flatMap((model) => {
        const text = figureText(model, now);
        return text === undefined ? [] : [{ id: model.id, text }];
    });
    const plain = models.filter((model) => figureText(model, now) === undefined);
    const shown = [...grouped(metered), ...grouped(plain.slice(0, named).map((model) => ({ id: model.id, text: NOT_METERED })))];
    const rest = plain.length - Math.min(plain.length, named);
    // Said as what it is: more models this provider serves, none of them metered, nameable on request.
    return rest === 0 ? shown.join(`, `) : `${shown.join(`, `)}, and ${String(rest)} more not metered (\`agents providers --all\`)`;
};

// What the figures above do NOT say: they are per account, and children started together spend the same one. Thirteen
// Claude children were once started against an account reading "96% left" and all hit the wall together (2026-10-12),
// and ten against "84% left" in 2026-10-20 after this sentence said so: the arithmetic is the sandbox's now, and the
// sentence says what it does with it. Where nothing has measured what a child costs, the count is a guess, and the
// sandbox measures one first (budget-planner.ts, 2026-12-14).
const SHARED_POOL =
    "Each figure is one account's, and subagents started together spend together. The sandbox places each subagent on the account whose allowance renews first among those that can carry it, and one the accounts cannot carry through their windows waits as pending and starts by itself when room is back. Where nothing has measured yet what a child costs of an allowance, the first child goes alone and the rest wait as pending until a reading shows what it spent.";

/** Every unmetered model and older release named rather than counted, for `agents providers --all`. */
export interface CatalogTextOptions {
    readonly now?: number;
    readonly all?: boolean;
}

// The listing as the agent reads it, written once and shared by the `agents providers` CLI verb, the `providers` MCP
// tool, and the refusal for a spawn missing its provider or model.
export const spawnCatalogText = (providers: readonly SpawnableProvider[], now: number = Date.now(), options: CatalogTextOptions = {}): string => {
    if (providers.length === 0) {
        return `No AI provider is connected to this sandbox, so no subagent can be started. Connect one in Sandbox ▸ Agent ▸ Accounts.`;
    }
    const listing = providers.map((provider) => providerText(provider, now, options.all === true)).join(`\n`);
    // Said only where a figure is on show: with nothing metered there is no number for a fan-out to misread, and the
    // sentence would be noise on the listing a reader checks most often.
    const metered = providers.some((provider) => provider.models.some((model) => figureText(model, now) !== undefined));
    return metered ? `${listing}\n${SHARED_POOL}` : listing;
};

/**
 * Why this provider and model cannot be spawned on right now, or undefined to go ahead. Only a model the records
 * actually call spent is refused: an unmeasured one may well answer, and refusing it would ground every provider that
 * publishes no allowance. Read before a seat is taken (children.ts), since nothing validated a spawn against this
 * listing before — which is how five children went onto a spent Cursor model in 32 seconds (2026-10-11).
 */
export const spawnBlocked = (
    providers: readonly SpawnableProvider[],
    asked: { readonly provider: string; readonly model: string },
    now: number = Date.now(),
): string | undefined => {
    const row = providers.find((provider) => provider.id === asked.provider);
    if (row === undefined) {
        return undefined;
    }
    const spent = (row.spentModels ?? []).find((model) => model.id === asked.model);
    if (spent === undefined) {
        return undefined;
    }
    const renews = spent.reopensAt === undefined ? `` : `, which renews ${inWords(spent.reopensAt, now)}`;
    const room = row.models.length === 0 ? `` : ` With room on ${asked.provider} right now: ${row.models.map((model) => model.id).join(`, `)}.`;
    const elsewhere = providers
        .filter((provider) => provider.id !== asked.provider && provider.models.length > 0)
        .map((provider) => provider.id)
        .join(`, `);
    const others = elsewhere === `` ? `` : ` Other providers with room: ${elsewhere}.`;
    return `${asked.provider}/${asked.model} is out of allowance${renews}: the records say every connected ${asked.provider} account is at its cap for this model, so a subagent on it would be refused before doing any work${creditsText(row.paidCredits)}.${room}${others}`;
};

// THE EFFORT A CHILD RUNS AT WHEN NEITHER ITS SPAWN NOR ITS PARENT'S TURN NAMES ONE: extra-high, where its model offers
// that level. Left to the runtime's own default, every child ran at medium: on 2026-11-24 none of 45 spawns named one,
// while children each edited 40 to 80 files, and the parents' own turns ran at extra-high. A child on its parent's own
// model takes that turn's level first (child-spec.ts onOwnLane): extra-high over a parent's high made the slowest child
// of an ADEMark C1 fan-out the build's whole lag behind Claude Code. A model whose catalog does not list the level, or
// names no levels at all, keeps its own default rather than being sent one it may refuse.
export const CHILD_EFFORT = "xhigh";
export const withChildEffort = async <T extends { readonly provider: AgentProvider; readonly model: string; readonly effort?: string }>(
    services: Pick<Services, "providerCatalogs">,
    spec: T,
): Promise<T> => {
    if (spec.effort !== undefined) {
        return spec;
    }
    const provider = NATIVE_PROVIDERS.find((native) => native === spec.provider);
    if (provider === undefined) {
        return spec;
    }
    // allow(silent-catch): an unreadable catalog only costs the child the default, never its start.
    const catalog = await services.providerCatalogs[provider].models().catch(() => undefined);
    const efforts = catalog?.models.find((model) => model.id === spec.model)?.efforts;
    return efforts?.includes(CHILD_EFFORT) === true ? { ...spec, effort: CHILD_EFFORT } : spec;
};
