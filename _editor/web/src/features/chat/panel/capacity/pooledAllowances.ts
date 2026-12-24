import { sameGates, SPENT_UTILIZATION } from "@intentic/sandbox-contract/models/plan-pools";
import { type PlanLimitPool, type PlanLimitRow, poolSpent } from "../../../../models/providers/usage/usageStatus";

// Which of an account's allowances the rail draws, and how the accounts the translator spreads turns over are drawn as one.

// A pool the rule made of its own for a limit refusal whose instant no published pool resets at (plan-pools.ts refusedPool).
const REFUSED_ID = `refused:`;

/**
 * An account's allowances as the rail draws them: the ones its provider publishes. A refusal of one model is no allowance
 * of the account's: drawn as one, it was the translator's nameless "all credentials cooling down" read twice on 28 Google
 * accounts (2026-11-22), and "Paper Volcano 0%" beside Gemini's own week for the days its refusals stood (2026-12-24). The
 * verdict still judges it, and the picker and the Usage tab still say it. It is drawn where nothing else is known of the
 * account (Cursor's and Devin's publish nothing), and one refusing every model is drawn unless a published pool that does
 * the same already says so.
 */
export const drawnPools = (pools: readonly PlanLimitPool[]): readonly PlanLimitPool[] => {
    const published = pools.filter((pool) => !pool.id.startsWith(REFUSED_ID) && pool.gates !== `none`);
    const saidAlready = (refused: PlanLimitPool): boolean =>
        refused.gates === `all` ? published.some((pool) => pool.gates === `all` && poolSpent(pool)) : published.length > 0;
    return pools.filter((pool) => !pool.id.startsWith(REFUSED_ID) || !saidAlready(pool));
};

// One account's pools, one per allowance id, the same id on every account and endpoint (`plan:7d`, `3p:7d`, `gemini:5h`;
// models/allowances/ids.ts): where two readings somehow share an id, the fuller reading wins. A window inside a spent one
// counts as spent: an untouched 5-hour session in a week at 0% would otherwise add room to the pool that no turn can use.
const accountAllowances = (row: PlanLimitRow): ReadonlyMap<string, PlanLimitPool> => {
    const own = new Map<string, PlanLimitPool>();
    for (const drawn of drawnPools(row.pools)) {
        const pool = drawn.capped ? { ...drawn, percent: SPENT_UTILIZATION, rounded: undefined, resetsAt: undefined } : drawn;
        const held = own.get(pool.id);
        if (held === undefined || pool.percent > held.percent) {
            own.set(pool.id, pool);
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

/** Whether every account carrying `inner` carries `outer` too, always so on a row that stands for one account. */
export const sameAccounts = (outer: PlanLimitPool, inner: PlanLimitPool): boolean => {
    const [holding, held] = [carriersOf.get(outer), carriersOf.get(inner)];
    return holding === undefined || held === undefined || [...held].every((id) => holding.has(id));
};

// The groups an account can still spend in: every one it carries whose whole allowance is not proven spent. A full slice
// of a group (Claude's weekly Opus) leaves the rest of it.
const openGroups = (allowances: ReadonlyMap<string, PlanLimitPool>): ReadonlySet<string> => {
    const pools = [...allowances.values()];
    const shut = new Set(
        pools.flatMap((pool) => (poolSpent(pool) && (pool.groupGates === undefined || sameGates(pool.gates, pool.groupGates)) ? [pool.group] : [])),
    );
    return new Set(pools.flatMap((pool) => (shut.has(pool.group) ? [] : [pool.group])));
};

interface SharedAllowance {
    readonly pools: PlanLimitPool[];
    readonly carriers: string[];
    // Some account carrying it can start a turn in its group now.
    open: boolean;
}

// The mean of what its accounts have used, so thirty fresh sign-ins and one spent read as about 3% gone, never as the
// roomiest one's 100% left nor the tightest one's 0%. A window resets account by account, so the date carried is the
// soonest one that hands spent room back.
const summed = ({ pools: all, carriers }: SharedAllowance): readonly PlanLimitPool[] => {
    const usual = usualPool(all);
    if (usual === undefined) {
        return [];
    }
    const resets = (all.some((pool) => pool.percent > 0) ? all.filter((pool) => pool.percent > 0) : all).flatMap((pool) =>
        pool.resetsAt === undefined ? [] : [pool.resetsAt],
    );
    const pool: PlanLimitPool = {
        ...usual,
        within: all.find((entry) => entry.within !== undefined)?.within ?? usual.within,
        percent: all.reduce((sum, entry) => sum + entry.percent, 0) / all.length,
        resetsAt: resets.length === 0 ? undefined : Math.min(...resets),
        rounded: all.some((entry) => entry.rounded === true),
        lapsedAt: undefined,
        missingSince: undefined,
    };
    carriersOf.set(pool, new Set(carriers));
    return [pool];
};

/**
 * A pool's allowances as one, each summed over the accounts that carry it, spent ones too: they are part of the total the
 * turns spend. `rows` are the accounts the figure counts, `serving` the ones a turn can start on.
 *
 * PLANS DIFFER INSIDE ONE POOL, SO AN ALLOWANCE IS DRAWN ONLY WHERE AN ACCOUNT CARRYING IT CAN STILL SPEND IN ITS GROUP,
 * wherever any account can. ChatGPT Free publishes one 30-day window, Plus and Team a week and its 5 hours: with two Free
 * sign-ins spent for the month beside one Plus with room, the month headed the row at 0% while every turn still ran
 * (2026-11-25). Google's free accounts meter Gemini by the week and the paid one by 5 hours: fourteen spent weeks were
 * drawn as "wk · Gemini 0%" above the paid account's "5h · Gemini 100%", two plans read as one that contradicts itself
 * (2026-12-24). Judged per group, not per account, since an account with its Gemini spent may still have its Claude. In a
 * group no account can spend in, the allowances of the accounts that serve something else are drawn: they say when it is back.
 */
export const pooledPools = (rows: readonly PlanLimitRow[], serving: ReadonlySet<string>): readonly PlanLimitPool[] => {
    const byAllowance = new Map<string, SharedAllowance>();
    for (const row of rows) {
        const own = accountAllowances(row);
        const open = serving.has(row.id) ? openGroups(own) : new Set<string>();
        for (const [id, pool] of own) {
            const shared = byAllowance.get(id) ?? { pools: [], carriers: [], open: false };
            shared.pools.push(pool);
            shared.carriers.push(row.id);
            shared.open ||= open.has(pool.group);
            byAllowance.set(id, shared);
        }
    }
    const allowances = [...byAllowance.values()];
    const groupsOpen = new Set(allowances.flatMap((entry) => (entry.open ? entry.pools.map((pool) => pool.group) : [])));
    const usable = allowances.filter((entry) =>
        entry.pools.some((pool) => groupsOpen.has(pool.group)) ? entry.open : entry.carriers.some((id) => serving.has(id)),
    );
    // Only where something is left: a serving account with no reading of its own must not empty the row of every figure.
    return (usable.length > 0 ? usable : allowances).flatMap(summed);
};
