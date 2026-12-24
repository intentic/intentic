import { CHILD_RERUN_HORIZON_HOURS } from "../../subagents/starting/limits.js";

/* Pure account-capacity projection: usable = points left - owner reserve; burn includes running agents plus the proposed child.
 * Each reservation runs to its own estimated end, bounded by reset: resets refill windows, so capacity only needs to last
 * until then. Estimates that do not fit cause waiting, not refusal.
 *
 * A WINDOW THE SANDBOX WAITS OUT ONLY HAS TO GIVE A CHILD A GOOD START. A child cut off by a window that reopens within
 * its re-run horizon goes on by itself at the reset, where it stopped, so nothing is lost but the wait it would have had
 * anyway. Such a window carries a child while everything on it can run LEAST_RUN_HOURS; one that reopens later (a weekly
 * one, most of the time) must carry the child to its end. On 2026-12-23 three children were held for hours beside a
 * five-hour window at 90%, then at 58%, because it could not carry each of them for the three hours it was expected to run.
 * The bound keeps out what this planner was built against: thirteen agents on one account emptied it in 41 minutes
 * (2026-10-20), and two refilled windows lasted 34 and 42 (2026-12-19).
 *
 * Among the accounts that carry it, a child goes on the one whose allowance renews first (`choose`): what is left of a
 * pool at its reset is lost, so the pool that resets first is the one to spend, and the fit above already keeps it from
 * being emptied under the child. The longest window decides, since a shorter one refills within the day wherever the child
 * goes (plan-pools.ts renewalOf, the same rule every pick reads). On 2026-11-17, with Claude's Ultra plan metering only
 * weekly windows, picking by most room kept the work on an account renewing six days out while another's 40% reset
 * unspent ten hours later. Margin decides between accounts renewing at the same moment, as it did before for all.
 *
 * MEASURED BEFORE MULTIPLIED. An account whose every window is priced by the planner's prior, nothing here having learned
 * what one of its points costs, carries one child beyond what already runs on it, its probe, and no second one while the
 * probe runs: the figures it would be multiplied by are a guess. On 2026-12-14 four Kimi K3 children went at once onto a
 * five-hour window priced by the Claude-calibrated prior and emptied it in ten minutes, every one of them cut off
 * mid-task. A person runs one, sees what share of the allowance it took, and starts as many more as that leaves room
 * for; the probe is that run, and the reading after it is what the rest are planned from (budget-planner.ts). */

/** One window an account's model spends, as a projection reads it. */
export interface BudgetWindow {
    readonly id: string;
    // As a person names it ("five-hour", "weekly"), for the words.
    readonly pool?: string | undefined;
    // 100 less its utilization: points of 100 still to spend.
    readonly leftPoints: number;
    // Hours until it reopens; undefined where nothing said (a window that opens on its first use).
    readonly resetsInHours?: number | undefined;
    // What one point costs in meter units: learned for the account, or the planner's prior.
    readonly tokensPerPoint: number;
    // Whether that figure was learned (burn-rates.ts) rather than the prior's.
    readonly measured?: boolean | undefined;
    // How long the window runs, where its reader stated it (plan-pools.ts windowPeriod): which window is the longest.
    readonly periodHours?: number | undefined;
    // A recent shared exhaustion limits how many turns may draw on the reopened window together.
    readonly maxAgents?: number | undefined;
}

export interface BudgetAccount {
    readonly id: string;
    readonly label?: string | undefined;
    readonly windows: readonly BudgetWindow[];
    // One entry per running or reserved turn. A shorter newcomer cannot shrink a sibling's reservation.
    readonly load: readonly ChildCost[];
    // Its organisation keeps switching it off (plan-pools.ts flappingAccounts): placed after every steady account.
    readonly flapping?: boolean | undefined;
    // Nothing here has measured what a point of any window it spends costs: it carries one child at a time, its probe.
    readonly unmeasured?: boolean | undefined;
    // The child measuring it, still running: no other goes on it until a reading shows what that one spent. Empty for
    // the probe a count (`capacity`) placed on it in its head.
    readonly probedBy?: string | undefined;
    // No reading of its allowance is current (the last one's windows have all closed), epoch ms of that reading: the
    // provider's ready accounts as one, with no figure to project, standing in until a reading lands.
    readonly unreadSince?: number | undefined;
}

/** What one more child is expected to cost: its model's pace, and how long it is expected to run. */
export interface ChildCost {
    readonly tokensPerHour: number;
    readonly hours: number;
}

/** How long everything on a window the sandbox waits out must be able to run for one more child to go. */
export const LEAST_RUN_HOURS = 0.75;

export interface WindowProjection {
    readonly window: BudgetWindow;
    readonly usable: number;
    // Points an hour with the child on it.
    readonly burn: number;
    readonly need: number;
    // Hours until it is empty at that burn; undefined for no burn.
    readonly lastsHours: number | undefined;
    readonly full: boolean;
    readonly fits: boolean;
}

export interface Projection {
    readonly account: BudgetAccount;
    readonly fits: boolean;
    // The share of the tightest window's usable points left once the child's horizon is spent; negative when it does not fit.
    readonly margin: number;
    // The window that decides it: the one with the least margin.
    readonly binding: WindowProjection | undefined;
    readonly windows: readonly WindowProjection[];
}

const projectWindow = (window: BudgetWindow, account: BudgetAccount, child: ChildCost, reserve: number): WindowProjection => {
    const usable = Math.max(0, window.leftPoints - reserve);
    const price = Math.max(1, window.tokensPerPoint);
    const burn = account.load.reduce((total, turn) => total + turn.tokensPerHour, child.tokensPerHour) / price;
    const untilReset = Math.max(0, window.resetsInHours ?? Number.POSITIVE_INFINITY);
    const horizon = Math.min(untilReset, untilReset <= CHILD_RERUN_HORIZON_HOURS ? LEAST_RUN_HOURS : Number.POSITIVE_INFINITY);
    const need = [...account.load, child].reduce((sum, turn) => sum + turn.tokensPerHour * Math.min(horizon, turn.hours), 0) / price;
    const full = window.maxAgents !== undefined && account.load.length >= window.maxAgents;
    return { window, usable, burn, need, lastsHours: burn > 0 ? usable / burn : undefined, full, fits: need <= usable && !full };
};

const marginOf = (projection: WindowProjection): number => (projection.usable - projection.need) / Math.max(1, projection.usable);

/** Whether the account carries what runs on it plus one child like this through every window the child spends. */
export const project = (account: BudgetAccount, child: ChildCost, reserve: number): Projection => {
    const windows = account.windows.map((window) => projectWindow(window, account, child, reserve));
    const binding = windows.find((window) => window.full) ?? windows.reduce<WindowProjection | undefined>(
        (tightest, next) => (tightest === undefined || marginOf(next) < marginOf(tightest) ? next : tightest), undefined,
    );
    return {
        account,
        // An account still being measured takes no second child, whatever its prior says.
        fits: account.probedBy === undefined && windows.every((window) => window.fits),
        // An account no window meters carries anything as far as the figures know.
        margin: binding === undefined ? 1 : marginOf(binding),
        binding,
        windows,
    };
};

/** Hours until the account's longest window reopens (the first of several that long); undefined where none says. */
export const renewsInHours = (account: BudgetAccount): number | undefined => {
    const known = account.windows.flatMap((window) => (window.periodHours === undefined ? [] : [window.periodHours]));
    const longest = known.length === 0 ? undefined : Math.max(...known);
    const deciding = longest === undefined ? account.windows : account.windows.filter((window) => window.periodHours === longest);
    const hours = deciding.flatMap((window) => (window.resetsInHours === undefined ? [] : [window.resetsInHours]));
    return hours.length === 0 ? undefined : Math.min(...hours);
};

// Steady before flapping, then the allowance that renews first, then the most room left after the child.
const placesBefore = (next: Projection, best: Projection): boolean => {
    if ((next.account.flapping === true) !== (best.account.flapping === true)) {
        return best.account.flapping === true;
    }
    const nextRenews = renewsInHours(next.account) ?? Number.POSITIVE_INFINITY;
    const bestRenews = renewsInHours(best.account) ?? Number.POSITIVE_INFINITY;
    return nextRenews === bestRenews ? next.margin > best.margin : nextRenews < bestRenews;
};

/** The account a child should go on: of those that carry it, the one renewing first (placesBefore); undefined when none does. */
export const choose = (accounts: readonly BudgetAccount[], child: ChildCost, reserve: number): Projection | undefined =>
    accounts
        .map((account) => project(account, child, reserve))
        .filter((projection) => projection.fits)
        .reduce<Projection | undefined>((best, next) => (best === undefined || placesBefore(next, best) ? next : best), undefined);

/** The account that holds out longest if a child goes anyway: what the one start nothing may hold back is placed on. */
export const leastShort = (accounts: readonly BudgetAccount[], child: ChildCost, reserve: number): Projection | undefined =>
    accounts
        .map((account) => project(account, child, reserve))
        .reduce<Projection | undefined>((best, next) => (best === undefined || next.margin > best.margin ? next : best), undefined);

// The account with one more child running on it; an unmeasured one is then being probed, and takes no other.
const withChild = (account: BudgetAccount, child: ChildCost): BudgetAccount => {
    const loaded: BudgetAccount = { ...account, load: [...account.load, child] };
    return account.unmeasured === true ? { ...loaded, probedBy: `` } : loaded;
};

// A fan-out past this is past anything a parent asks for at once; the count stops here rather than loop on a figure
// that measures nothing.
const MOST_COUNTED = 50;

/** How many more children like this one the accounts carry between them, each placed where `choose` puts the next. */
export const capacity = (accounts: readonly BudgetAccount[], child: ChildCost, reserve: number): number => {
    let loaded = [...accounts];
    let count = 0;
    for (; count < MOST_COUNTED; count += 1) {
        const best = choose(loaded, child, reserve);
        if (best === undefined) {
            break;
        }
        loaded = loaded.map((account) => (account.id === best.account.id ? withChild(account, child) : account));
    }
    return count;
};
