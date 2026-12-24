import { poolPace, type PoolPace } from "../../../../models/providers/capacity/usagePace";
import type { AccountFix, WindowGates } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { gatesModel, PLAN_GROUP, sameGates, SPENT_UTILIZATION } from "@intentic/sandbox-contract/models/plan-pools";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { PlanLimitsHeld } from "@intentic/sandbox-contract/contracts/usage.contract";
import { t } from "@intentic/ui/i18n";
import { providerAccounts, translatorAccounts } from "../../../../models/providers/providerAccounts";
import { providerDisplayLabel } from "../../../../models/providers/providerCatalog";
import { verdictNow } from "../../../../models/providers/capacity/verdictClock";
import type { SignIn } from "../../../../models/conversations/accounts/signInPick";
import { planRows } from "../../../../models/providers/usage/planRows";
import {
    accountFixLabel,
    attentionGroups,
    oldestMovableReading,
    type PlanLimitGroup,
    planLimitGroups,
    type PlanLimitPool,
    type PlanLimitRow,
    planLimitRows,
    poolPeriod,
    poolScope,
    refusalsAmong,
    remainingPercent,
    servesTurn,
    unreadGroups,
    walkPools,
} from "../../../../models/providers/usage/usageStatus";

// Projection behind ChatCapacityRail.vue for the popped-out chat: not the Usage tab's full reconciliation, but what has
// room to start the next task right now. Reads module state, not the current conversation's provider.

// How many accounts of one provider get a row before the rest are counted instead.
const ROWS_PER_PROVIDER = 3;

/** One allowance on one account: its bar, the window it measures, and that window's full name. */
export interface CapacityLane {
    // The window's stable id, unique within an account; used as the list key.
    readonly id: string;
    // This window's length in its shortest identifying form: "5h", "wk", "12h", or the window's name when length is unknown.
    readonly short: string;
    // What it's metered for when less than everything ("Opus"); undefined when the pool gates every model or its parent already says it.
    readonly scope: string | undefined;
    // The provider's full name for this window, for hover text and spoken sentences.
    readonly label: string;
    readonly percent: number;
    readonly resetsAt: number | undefined;
    // How deep it sits inside the allowances it spends into: the 5-hour session is 1, inside the week at 0.
    readonly depth: number;
    // The allowance holding this one ("Weekly · all models"), for the sentence; undefined at the top.
    readonly within: string | undefined;
    // A holding allowance is spent, so this one's room can't be used until that reopens.
    readonly capped: boolean;
    // Proven full at the contract's spent line; a provider's rounded 100 is not proof.
    readonly spent: boolean;
    // Where an even spend would have it by now (usagePace.ts); none for a held lane, which can't be spent at any pace.
    readonly pace: PoolPace | undefined;
}

/** One offer as the rail draws it: a name, plus one bar per allowance the plan publishes. */
export interface CapacityRow {
    readonly id: string;
    // What a pick of the row names (signInPick.ts): undefined on a translator's, which places the turn among its own.
    readonly account: string | undefined;
    // Undefined when the heading above already names this row (one account, or a pooled routed provider).
    readonly label: string | undefined;
    // Sign-in identity, shown only on hover, for when the label alone doesn't say which account this is.
    readonly identity: string | undefined;
    // Room for the roomiest runnable thing (openPercent), not the tightest lane; undefined = nothing measured.
    readonly percent: number | undefined;
    // One per allowance that can gate a turn, shortest window first; empty means nothing was measured.
    readonly lanes: readonly CapacityLane[];
    // Why there are no lanes; never a pool's name, since drawn lanes already name themselves.
    readonly note: string;
    readonly stale: boolean;
    // The account the chat beside the rail is on: the one row of the column that is that reader's own.
    readonly mine: boolean;
    // A turn can start on it now: every row but the chat's own, which is drawn spent or refused too.
    readonly serves: boolean;
}

/** The chat the rail stands beside: the sign-in it is on (signInPick.ts signInOn), no account on a subscription. */
export type CapacityMine = SignIn;

export interface CapacityProvider {
    readonly provider: AgentProvider;
    readonly label: string;
    readonly rows: readonly CapacityRow[];
    // Accounts that can serve now, and how many the provider holds that could ever; equal-and-one prints no count.
    readonly ready: number;
    readonly total: number;
    // Held out of `total`, since a credential no turn can run on is not a spent one that fills the ratio's bottom
    // half: connecting more accounts must move this number, not silently grow the denominator.
    readonly blocked: number;
    // Accounts with room that were not drawn a row; never a silent cap.
    readonly hidden: number;
    // True when the translator spreads turns across these accounts itself, so the rows are one, not a choice.
    readonly pooled: boolean;
    // The chat beside the rail runs on this provider, on an account drawn below or on whichever Auto picks.
    readonly mine: boolean;
}

/** A provider with nothing left to offer, and what it is waiting on. */
export interface CapacityOut {
    readonly provider: AgentProvider;
    readonly label: string;
    // Short footnote text; never the provider's own long refusal sentence, which lives in `detail`.
    readonly reason: string;
    // When the soonest spent pool reopens; undefined means waiting will not fix it.
    readonly reopensAt: number | undefined;
    // The provider's own refusal words, shown on hover where the line is too narrow to carry them.
    readonly detail: string | undefined;
    // The chat beside the rail is on this provider, so this line is why its next turn waits.
    readonly mine: boolean;
}

/** Credentials held back until one kind of person acts: signing in again, or an organisation's admin. */
export interface CapacityBlocked {
    readonly fix: AccountFix;
    // The fix's own name, in the reader's language (accountFixLabel).
    readonly reason: string;
    // What the providers said, each once: printed beside the fix when there is just one, else on hover.
    readonly reasons: readonly string[];
    readonly count: number;
    // Each account's label with its own reason, for the screen reader the counted line is too narrow to serve.
    readonly labels: readonly string[];
    // The same accounts by label alone, for the hover card.
    readonly names: readonly string[];
}

/** Readings that stopped moving for one reason: what a re-read could not reach, in the provider's words. */
export interface CapacityUnread {
    readonly reason: string;
    readonly count: number;
    // Account labels, for the hover the counted line is too narrow to print.
    readonly labels: readonly string[];
    // Their oldest last successful read: how old the numbers drawn for them are.
    readonly lastReadAt: number | undefined;
}

export interface ChatCapacity {
    // Roomiest provider first.
    readonly providers: readonly CapacityProvider[];
    // Lets a reader tell a spent provider from one they never connected.
    readonly out: readonly CapacityOut[];
    // Credentials needing a person, grouped by what is missing; counted, not listed, since the fix lives on the
    // Agent tab. Without this a connected-but-unusable account is invisible: absent from every offer, and silently
    // part of no count.
    readonly blocked: readonly CapacityBlocked[];
    // Oldest reading a re-read can still move, not the freshest, since it qualifies every bar shown under it.
    readonly measuredAt: number | undefined;
    // Readings that cannot move and why, said beside the age they are left out of; never a silent exclusion.
    readonly unread: readonly CapacityUnread[];
    // The accounts a provider is holding reads off (heldReadings), judged off the same rows as the rest.
    readonly held: CapacityHeld | undefined;
}

// The tightest pool that gates every model, or, if none gates everything, the roomiest scoped pool; undefined when
// nothing was measured.
const openPercent = (pools: readonly PlanLimitPool[]): number | undefined => {
    const gating = pools.filter((pool) => pool.gates !== `none`);
    const everything = gating.filter((pool) => pool.gates === `all`).map((pool) => pool.percent);
    if (everything.length > 0) {
        return Math.max(...everything);
    }
    const scoped = gating.map((pool) => pool.percent);
    return scoped.length === 0 ? undefined : Math.min(...scoped);
};

// Whether the row can take the next task: the one serviceability verdict, where an unmeasured account is usable and a
// spent, benched, refused or blocked one is not (servesTurn, the door's own reading of it).
const canServe = (row: PlanLimitRow): boolean => servesTurn(row.state);

// Roomiest first; a row with no reading sorts after every measured row, never as headroom, and a reading whose re-read
// keeps failing sorts after every one that can still move: its figure is a floor from before it stopped, so it would
// otherwise head a provider precisely because it is old. Ties break by label so the column holds still between reads.
const byRoom = (left: PlanLimitRow, right: PlanLimitRow): number => {
    const stuck = Number(left.unread !== undefined) - Number(right.unread !== undefined);
    if (stuck !== 0) {
        return stuck;
    }
    const [leftRoom, rightRoom] = [openPercent(left.pools), openPercent(right.pools)];
    if (leftRoom === undefined || rightRoom === undefined) {
        return leftRoom === rightRoom ? left.label.localeCompare(right.label) : leftRoom === undefined ? 1 : -1;
    }
    return leftRoom - rightRoom || left.label.localeCompare(right.label);
};

// Falls back to the sign-in identity only when two accounts share a label, and only as a tiebreak: a renamed label is
// never overridden.
const displayName = (row: PlanLimitRow, ambiguous: ReadonlySet<string>): string =>
    ambiguous.has(row.label) ? (row.identity ?? row.label) : row.label;

const ambiguousLabels = (rows: readonly PlanLimitRow[]): ReadonlySet<string> => {
    const seen = new Map<string, number>();
    for (const row of rows) {
        seen.set(row.label, (seen.get(row.label) ?? 0) + 1);
    }
    return new Set([...seen].filter(([, count]) => count > 1).map(([label]) => label));
};

// One lane per pool that gates something, longest window first, tightest first within a window, each nested under the
// allowance it spends into. No cap: plans publish few enough pools that summarizing one would hide the one about to
// gate a turn. The week leads because the top lane is
// read as the account's room: a roomy 5-hour lane above a spent week read as capacity that isn't there, while the week
// is never overruled by the session nested inside it.
// A model's own pool with nothing spent says nothing the all-models pool above it doesn't, so it is left out. Only when
// such a pool exists: a plan metered per model alone (Google's families) has nothing else to draw.
const untouchedSlice = (pool: PlanLimitPool, metersAll: boolean): boolean =>
    metersAll && pool.gates !== `all` && Math.round(remainingPercent(pool.percent)) >= 100;

// A pool the rule made of its own for a limit refusal whose instant no published pool resets at (plan-pools.ts
// refusedPool). Beside a spent pool that already gates every model it names, it says nothing a reader can use: the rail
// drew "Claude Opus 4.6 · 0%" under "wk · Claude and GPT · 0%" on 28 Google accounts, one allowance read twice, from the
// translator's nameless "all credentials cooling down" (2026-11-22). Left out of the drawing only: the verdict still
// judges it, and it is drawn wherever it is the only word on its model.
const REFUSED_ID = `refused:`;

const holdsGates = (outer: WindowGates, inner: WindowGates): boolean =>
    outer === `all` || (outer !== `none` && inner !== `all` && inner !== `none` && inner.models.every((name) => gatesModel(outer, { id: name })));

const saidAlready = (pool: PlanLimitPool, pools: readonly PlanLimitPool[]): boolean =>
    pool.id.startsWith(REFUSED_ID) &&
    pools.some(
        (other) =>
            !other.id.startsWith(REFUSED_ID) && other.percent >= SPENT_UTILIZATION && other.rounded !== true && holdsGates(other.gates, pool.gates),
    );

const drawnPools = (pools: readonly PlanLimitPool[]): readonly PlanLimitPool[] => pools.filter((pool) => !saidAlready(pool, pools));

const laneScope = (pool: PlanLimitPool, parent: PlanLimitPool | undefined, period: ReturnType<typeof poolPeriod>): string | undefined => {
    if (period === undefined) {
        return undefined;
    }
    // When a non-plan family (Google's 3p) already named itself on the parent lane above, a child window of the same
    // models skips the repeated scope in the narrow axis column.
    if (parent !== undefined && parent.group === pool.group && pool.group !== PLAN_GROUP && sameGates(pool.gates, parent.gates)) {
        return undefined;
    }
    return poolScope(pool);
};

const capacityLanes = (row: PlanLimitRow, paced = true): readonly CapacityLane[] => {
    const pools = drawnPools(row.pools);
    const metersAll = pools.some((pool) => pool.gates === `all`);
    const sorted = pools
        .filter((pool) => pool.gates !== `none` && !untouchedSlice(pool, metersAll))
        .map((pool) => ({ pool, period: poolPeriod(pool) }))
        .toSorted(
            (left, right) =>
                // Unknown periods sort last, not as the longest.
                (right.period?.seconds ?? Number.NEGATIVE_INFINITY) - (left.period?.seconds ?? Number.NEGATIVE_INFINITY) ||
                right.pool.percent - left.pool.percent ||
                left.pool.label.localeCompare(right.pool.label),
        );
    // Walk each window's `within` (same group, and same carriers when pooled across accounts) so the session draws inside its week.
    return walkPools(sorted, (entry) => entry.pool, (outer, inner) => sameAccounts(outer.pool, inner.pool)).map(
        ({ item: { pool, period }, depth, parent, capped, heldBy }) => ({
            id: pool.id,
            // Falls back to the pool's own label when the length is unknown; the column truncates it without inventing `wk`.
            short: period?.short ?? pool.label,
            scope: laneScope(pool, parent?.pool, period),
            label: pool.label,
            percent: pool.percent,
            resetsAt: pool.resetsAt,
            depth,
            within: (capped ? heldBy : parent)?.pool.label,
            capped,
            spent: pool.percent >= SPENT_UTILIZATION && pool.rounded !== true,
            pace: capped || !paced ? undefined : poolPace(pool),
        }),
    );
};

// Which allowance a pool is, across accounts: its contract-assigned id (`plan:7d`, `3p:7d`, `gemini`). Endpoints that
// read one allowance under different shapes assign the same id once at read time (`models/allowances/ids.ts`).
const allowanceOf = (pool: PlanLimitPool): string => pool.id;

// One account's pools, one per allowance id: where two readings somehow share an id, the fuller reading wins.
const accountAllowances = (row: PlanLimitRow): ReadonlyMap<string, PlanLimitPool> => {
    const own = new Map<string, PlanLimitPool>();
    for (const pool of drawnPools(row.pools)) {
        const key = allowanceOf(pool);
        const held = own.get(key);
        if (held === undefined || pool.percent > held.percent) {
            own.set(key, pool);
        }
    }
    return own;
};

// The label most of the accounts give an allowance, so the lane reads the way the provider usually words it.
const usualPool = (all: readonly PlanLimitPool[]): PlanLimitPool | undefined => {
    const counts = new Map<string, number>();
    for (const pool of all) {
        counts.set(pool.label, (counts.get(pool.label) ?? 0) + 1);
    }
    return all.reduce<PlanLimitPool | undefined>(
        (usual, pool) => (usual === undefined || (counts.get(pool.label) ?? 0) > (counts.get(usual.label) ?? 0) ? pool : usual),
        undefined,
    );
};

// Which accounts a pooled row's allowance was summed from, so a lane nests only inside one the same accounts carry.
const carriersOf = new WeakMap<PlanLimitPool, ReadonlySet<string>>();

const sameAccounts = (outer: PlanLimitPool, inner: PlanLimitPool): boolean => {
    const [holding, held] = [carriersOf.get(outer), carriersOf.get(inner)];
    return holding === undefined || held === undefined || [...held].every((id) => holding.has(id));
};

// A pool's allowances as one: each allowance's use is the mean of what its accounts have used of it, so thirty fresh
// sign-ins and one spent read as about 3% gone, never as the roomiest one's 100% left nor the tightest one's 0%. Every
// account the provider counts goes in, spent ones too: they are part of the total the turns spend. A credential that
// needs a person sits outside `total`, so it sits outside the figure; an account with no reading says nothing and is
// left out rather than counted as unused. A window resets account by account, so the date carried is the soonest one
// that hands spent room back.
// AN ALLOWANCE ONLY ACCOUNTS THAT CANNOT SERVE CARRY IS LEFT OUT. Plans differ inside one pool: ChatGPT Free publishes
// one 30-day window, Plus and Team a week and its 5 hours. With two Free sign-ins spent for the month beside one Plus with
// room, the month (0% left, carried only by the spent two) headed the row, the Plus's week and session drawn inside it,
// and the folded rail read "Codex 0%" while every turn still ran (2026-11-25). The accounts it holds are counted with the
// rest of what can't serve; the row is about the room a turn can start in.
const pooledPools = (rows: readonly PlanLimitRow[], serving: ReadonlySet<string>): readonly PlanLimitPool[] => {
    const byAllowance = new Map<string, { readonly pools: PlanLimitPool[]; readonly carriers: string[] }>();
    for (const row of rows.filter((entry) => !needsAPerson(entry))) {
        for (const [key, pool] of accountAllowances(row)) {
            const held = byAllowance.get(key) ?? { pools: [], carriers: [] };
            held.pools.push(pool);
            held.carriers.push(row.id);
            byAllowance.set(key, held);
        }
    }
    const allowances = [...byAllowance.values()];
    const usable = allowances.filter((entry) => entry.carriers.some((id) => serving.has(id)));
    // Only where something is left: a serving account with no reading of its own must not empty the row of every figure.
    return (usable.length > 0 ? usable : allowances).flatMap(({ pools: all, carriers }) => {
        const usual = usualPool(all);
        if (usual === undefined) {
            return [];
        }
        const resets = (all.some((pool) => pool.percent > 0) ? all.filter((pool) => pool.percent > 0) : all).flatMap((pool) =>
            pool.resetsAt === undefined ? [] : [pool.resetsAt],
        );
        const within = all.find((entry) => entry.within !== undefined)?.within ?? usual.within;
        const summed: PlanLimitPool = {
            ...usual,
            within,
            percent: all.reduce((sum, entry) => sum + entry.percent, 0) / all.length,
            resetsAt: resets.length === 0 ? undefined : Math.min(...resets),
            rounded: all.some((entry) => entry.rounded === true),
            lapsedAt: undefined,
            missingSince: undefined,
        };
        carriersOf.set(summed, new Set(carriers));
        return [summed];
    });
};

// A credential no turn runs on until someone acts: named by what it is missing, never dated by a figure.
const needsAPerson = (row: PlanLimitRow): boolean => row.state.kind === `blocked` && row.state.fix !== `wait`;

// Why a row draws no lanes: what an account that can't serve is missing, else which of two kinds of nothing there is to
// report (not read yet, or never publishes limits).
const rowNote = ({ state, readable }: PlanLimitRow): string => {
    if (state.kind === `blocked`) {
        return accountFixLabel(state.fix);
    }
    if (state.kind === `spent`) {
        return t(`chat.chatCapacity.spent`);
    }
    return readable ? t(`chat.chatCapacity.noReadingYet`) : t(`chat.chatCapacity.noPublishedLimits`);
};

const capacityRow = (row: PlanLimitRow, label: string | undefined, mine: boolean, paced = true): CapacityRow => ({
    id: row.id,
    account: row.routed ? undefined : row.account,
    label,
    // Omitted when it matches the label already shown, to avoid repeating it on hover.
    identity: row.identity === label ? undefined : row.identity,
    percent: openPercent(row.pools),
    lanes: needsAPerson(row) ? [] : capacityLanes(row, paced),
    note: rowNote(row),
    stale: row.stale,
    mine,
    serves: canServe(row),
});

// The chat's own account takes the last of the drawn rows when the roomier ones would push it under "+N more", or when it
// can't serve and so is none of them: the row a reader looks for first must be drawn, and drawn as it stands.
const drawnRows = (ready: readonly PlanLimitRow[], own: PlanLimitRow | undefined): readonly PlanLimitRow[] => {
    const top = ready.slice(0, ROWS_PER_PROVIDER);
    return own === undefined || top.includes(own) ? top : [...top.slice(0, ROWS_PER_PROVIDER - 1), own];
};

// The one row a pool is drawn as: its accounts' allowances summed (pooledPools), a ceiling when any of them is a floor.
// Undefined when no account in it has a reading, so the row says so rather than drawing a guess.
const pooledRow = (group: PlanLimitGroup, ready: readonly PlanLimitRow[]): PlanLimitRow | undefined => {
    const [lead] = ready;
    if (lead === undefined) {
        return undefined;
    }
    const read = group.rows.filter((row) => !needsAPerson(row) && row.pools.length > 0);
    // A reading whose re-read keeps failing is a floor from before it stopped: averaged in, it would read the pool
    // roomier only because it is old. It counts only when nothing else was read (as oldestMovableReading dates).
    const movable = read.filter((row) => row.unread === undefined);
    const counted = movable.length > 0 ? movable : read;
    return counted.length === 0
        ? lead
        : { ...lead, identity: undefined, pools: pooledPools(counted, new Set(ready.map((row) => row.id))), stale: counted.some((row) => row.stale) };
};

// Whether the chat is on this row: the account it names, or, on the translator's subscription (which names none), each of
// the credentials it spreads turns over.
const isOwn = (row: PlanLimitRow, account: string | undefined): boolean => (account === undefined ? row.routed : row.account === account);

// The chat's own row among a provider's: one that can serve, else the account it names as it stands, spent or refused.
// 2026-12-24: left out for having no room, it left the reader's own account nowhere in the column. A pool is one row for
// every account in it, so nothing is added to it.
const ownRow = (group: PlanLimitGroup, ready: readonly PlanLimitRow[], account: string | undefined, pooled: boolean): PlanLimitRow | undefined =>
    ready.find((row) => isOwn(row, account)) ?? (pooled || account === undefined ? undefined : group.rows.find((row) => !row.routed && isOwn(row, account)));

const capacityProvider = (group: PlanLimitGroup, ready: readonly PlanLimitRow[], mine: CapacityMine | undefined): CapacityProvider => {
    // A routed pool or a lone account is one row either way, since the heading already names what the bar measures.
    const pooled = ready[0]?.routed === true && group.rows.length > 1;
    const here = mine?.provider === group.provider;
    const own = here ? ownRow(group, ready, mine.account, pooled) : undefined;
    // A pool's one row stands for every account in it, the chat's own among them. Its pace is left undrawn: each
    // account's window opened at its own instant, so no one clock reads the summed bar.
    const pool = pooled ? pooledRow(group, ready) : undefined;
    const shown = pool !== undefined ? [pool] : drawnRows(ready, own);
    const named = !pooled && group.rows.length > 1;
    const ambiguous = ambiguousLabels(group.rows);
    const blocked = attentionGroups(group.rows).reduce((count, entry) => count + entry.rows.length, 0);
    return {
        provider: group.provider,
        label: providerDisplayLabel(group.provider),
        rows: shown.map((row) =>
            capacityRow(row, named ? displayName(row, ambiguous) : undefined, own !== undefined && (pooled || isOwn(row, mine?.account)), !pooled),
        ),
        ready: ready.length,
        total: group.rows.length - blocked,
        blocked,
        hidden: pooled ? 0 : ready.filter((row) => !shown.includes(row)).length,
        pooled,
        // Not for an account gone from the list: the heading would then claim a row the column doesn't draw.
        mine: here && (mine.account === undefined || own !== undefined),
    };
};

// All published top-level allowances are full. A capped child may still show room, but cannot spend it; an unmeasured
// model may leave the account's service verdict unknown, but must not keep a ladder of spent bars on screen. A rounded
// 100 is not proof, and an unread row keeps the provider here rather than claiming every allowance is gone. Asked of the
// rows a turn can start on: the chat's own spent account says nothing about the rest.
const allPublishedSpent = (entry: CapacityProvider): boolean => {
    const serving = entry.rows.filter((row) => row.serves);
    return (
        serving.length > 0 &&
        serving.every((row) => {
            const published = row.lanes.filter((lane) => lane.depth === 0);
            return published.length > 0 && published.every((lane) => lane.spent);
        })
    );
};

// Order a reader can act on; a condition a person has to fix comes first, then spend, since naming that gives the
// reopen instant with it. Chosen by the verdicts' kinds and fixes, never by their words.
const outReason = (group: PlanLimitGroup, publishedSpent = false): string => {
    // Only when it covers the whole provider, and in the words of what is missing: a fleet nothing can run on is not
    // waiting for a pool, and must not be dated as though it were.
    const blocked = attentionGroups(group.rows);
    if (blocked.length > 0 && blocked.reduce((count, entry) => count + entry.rows.length, 0) === group.rows.length) {
        return blocked.length === 1 && blocked[0] !== undefined ? accountFixLabel(blocked[0].fix) : t(`chat.chatCapacity.nothingCanServe`);
    }
    if (publishedSpent || group.rows.some((row) => row.state.kind === `spent`)) {
        return t(`chat.chatCapacity.spent`);
    }
    if (group.rows.every((row) => row.state.kind === `blocked` && row.state.fix === `wait`)) {
        return t(`chat.chatCapacity.coolingDown`);
    }
    return group.refusal?.current === true ? t(`chat.chatCapacity.refusedLastTurn`) : t(`chat.chatCapacity.nothingAvailable`);
};

// Soonest instant an account that is waiting comes back: a spent account's reopening, a bench's own retry instant, or
// the next full top-level allowance's reset. A capped child's earlier reset is no promise: its holder still gates it.
const reopensAt = (group: PlanLimitGroup, now: number, published?: CapacityProvider): number | undefined => {
    const upcoming = [
        ...group.rows.flatMap((row) => {
            const at = row.state.kind === `spent` ? row.state.reopensAt : row.state.kind === `blocked` && row.state.fix === `wait` ? row.state.until : undefined;
            return at !== undefined && at * 1000 > now ? [at] : [];
        }),
        ...(published?.rows.flatMap((row) =>
            row.lanes.flatMap((lane) =>
                lane.depth === 0 && lane.spent && lane.resetsAt !== undefined && lane.resetsAt * 1000 > now ? [lane.resetsAt] : [],
            ),
        ) ?? []),
    ];
    return upcoming.length === 0 ? undefined : Math.min(...upcoming);
};

// Roomiest offer ranks the provider; an unmeasured provider sorts last, never as a zero.
const roomOf = (entry: CapacityProvider): number => entry.rows[0]?.percent ?? Number.POSITIVE_INFINITY;

// Asked at no instant in particular, it reads the rows every plan surface shares (planRows.ts).
export const chatCapacity = (held: readonly PlanLimitsHeld[] = [], at?: number, mine?: CapacityMine): ChatCapacity => {
    const now = at ?? verdictNow();
    const rows = at === undefined ? planRows.value : planLimitRows(providerAccounts.value, translatorAccounts.value, at);
    const groups = planLimitGroups(rows, refusalsAmong(rows), now);
    const judged = groups.map((group) => ({ group, ready: group.rows.filter(canServe).toSorted(byRoom) }));
    const projected = judged.map((entry) => {
        const provider = entry.ready.length === 0 ? undefined : capacityProvider(entry.group, entry.ready, mine);
        return { ...entry, provider, out: provider === undefined || allPublishedSpent(provider) };
    });
    // An account whose provider is holding reads off has an age nothing can move, so it must not date the fleet: one
    // stuck credential would otherwise print "11h ago" over thirty accounts read a minute ago. It is not dropped from
    // the reckoning, it is said separately (heldReadings), which is the only form of it a reader can act on. The daemon
    // marks a sweep's park on the snapshot (`unread`), but not every park: the limit-reset probe parks on a 429 without
    // marking it, and the sweep then skips the account, so nothing marks it until the park lifts. The press's answer
    // also lands ahead of a sweep's mark.
    const heldNow = new Set(held.flatMap((entry) => (entry.resumesAt * 1000 > now ? [`${entry.provider}:${entry.account}`] : [])));
    // Held to the rows whose reading this rail rests something on: a credential no turn can run on is named by what it
    // is missing, never by a figure, so its last reading — of any age — must not date the ones that are drawn.
    const dated = rows.filter((row) => !needsAPerson(row) && !heldNow.has(row.id));
    return {
        providers: projected
            .flatMap((entry) => (entry.out || entry.provider === undefined ? [] : [entry.provider]))
            .toSorted((left, right) => roomOf(left) - roomOf(right) || left.label.localeCompare(right.label)),
        out: projected.flatMap((entry) =>
            !entry.out
                ? []
                : [
                      {
                          provider: entry.group.provider,
                          label: providerDisplayLabel(entry.group.provider),
                          reason: outReason(entry.group, entry.provider !== undefined),
                          reopensAt: reopensAt(entry.group, now, entry.provider),
                          detail: entry.group.refusal?.current === true ? entry.group.refusal.detail : undefined,
                          mine: mine?.provider === entry.group.provider,
                      },
                  ],
        ),
        blocked: attentionGroups(rows).map((entry) => ({
            fix: entry.fix,
            reason: accountFixLabel(entry.fix),
            reasons: entry.reasons,
            count: entry.rows.length,
            labels: entry.rows.map((row) => `${row.label} (${row.state.reason})`),
            names: entry.rows.map((row) => row.label),
        })),
        measuredAt: oldestMovableReading(dated),
        unread: unreadGroups(dated).map((entry) => ({
            reason: entry.reason,
            count: entry.rows.length,
            labels: entry.rows.map((row) => row.label),
            lastReadAt: entry.lastReadAt,
        })),
        held: heldReadings(held, now, rows),
    };
};

/** What a re-measure could not read: the accounts a provider is rate-limiting, named as this column names them. */
export interface CapacityHeld {
    readonly count: number;
    // Soonest instant any of them may be read again, epoch seconds, on the same clock as a pool's reset.
    readonly resumesAt: number;
    // Account labels, for the sentence the column is too narrow to print; empty when none of them is drawn here.
    readonly labels: readonly string[];
}

// The daemon's answer to a press, as the rail states it. An account it cannot name (a connection this window hasn't
// read yet) still counts: the count is what says a number could not move, and the label only says which. A park whose
// instant has passed is dropped rather than restated: the next trigger reads that account, so the claim is over. A
// blocked credential is dropped too: the rail names it by what it is missing and draws no figure a re-read could move.
// `rows` are the ones chatCapacity already built, so the rail judges every account once per change, not once per line.
const heldReadings = (held: readonly PlanLimitsHeld[], now: number, rows: readonly PlanLimitRow[]): CapacityHeld | undefined => {
    const rowOf = (entry: PlanLimitsHeld): PlanLimitRow | undefined =>
        rows.find((candidate) => candidate.provider === entry.provider && candidate.account === entry.account);
    const standing = held.flatMap((entry) => {
        const row = rowOf(entry);
        return entry.resumesAt * 1000 > now && (row === undefined || !needsAPerson(row)) ? [{ entry, row }] : [];
    });
    if (standing.length === 0) {
        return undefined;
    }
    return {
        count: standing.length,
        resumesAt: Math.min(...standing.map(({ entry }) => entry.resumesAt)),
        labels: standing.flatMap(({ row }) => (row === undefined ? [] : [row.label])),
    };
};

// Whether the panel should reserve the rail's strip before layout runs, so it must know before anything is drawn. A row
// is drawn for every account (planLimitRows), so any account at all answers it, without judging every account's
// verdicts: this is read by a watcher and a computed in every chat panel, again whenever any account's reading moves.
export const hasCapacity = (): boolean =>
    Object.values(providerAccounts.value).some((accounts) => accounts.length > 0) ||
    Object.values(translatorAccounts.value).some((accounts) => accounts.length > 0);
