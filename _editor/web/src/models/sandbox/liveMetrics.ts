import { PROCESS_ROLES, type ProcessRole, type SandboxMetrics } from "@intentic/sandbox-contract/schemas/metrics";
import { definePreference } from "@intentic/ui/preference";
import { computed, type ComputedRef, type InjectionKey, type Ref } from "vue";
import { rpcQuery } from "../../client/sandbox/rpcQuery";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";

// The sandbox's opt-in CPU, memory and disk readout ("geek metrics"), in the board's header and on its cards. Off
// means never asked for: the daemon measures only inside a request, so with the query disabled nothing anywhere is
// collected, not merely hidden.

export const showLiveMetrics: Ref<boolean> = definePreference<boolean>({
    key: `ui-agents-live-metrics`,
    read: (raw) => raw === `on`,
    write: (value) => (value ? `on` : `off`),
});

// How often an open board asks; the daemon answers requests under a second apart from one reading, so two windows
// cost what one does.
export const LIVE_METRICS_POLL_MS = 3_000;

// Provided by the desktop shell, so a card never starts a read of its own. A phone provides nothing: its cards draw no
// share and nothing is measured for it (features/agents/board/AgentsView.vue).
export const LIVE_METRICS_KEY: InjectionKey<ComputedRef<SandboxMetrics | undefined>> = Symbol(`liveMetrics`);

// Called once per window, by the desktop shell for the board's strip and the rail's near-a-limit tile. A hidden tab is never polled. A refused read (a guest, an older daemon) stops
// asking until the reader comes back to it.
export function useLiveMetrics(): ComputedRef<SandboxMetrics | undefined> {
    const { query } = useSandboxQuery({
        ...rpcQuery(`system.metrics`, undefined, { unpersisted: true }),
        // compat(daemon<1.305.0): the system.metrics route
        enabled: computed(() => showLiveMetrics.value && supportsRoute(`system.metrics`)),
        // allow(product-polling): CPU and memory are sampled from the OS, which pushes nothing; opt-in, and never in a hidden tab
        refetchInterval: (current) => (current.state.status === `error` ? false : LIVE_METRICS_POLL_MS),
        staleTime: 0,
        retry: false,
    });
    return computed(() => (showLiveMetrics.value ? query.data.value : undefined));
}

// THE ONE MEMORY FIGURE (2026-12-15): what a process holds is its resident memory plus what it has swapped out, as the
// daemon's top list and its minute log count it. RSS alone under-read a sandbox that had pushed gigabytes to swap. A
// daemon older than per-process swap sends none, and its figures read as resident alone.
// compat(daemon<1.453.0): the groups' per-process swapBytes
export const heldBytes = (group: { readonly rssBytes: number; readonly swapBytes?: number | undefined }): number => group.rssBytes + (group.swapBytes ?? 0);

export interface RoleShare {
    readonly role: ProcessRole;
    readonly memoryBytes: number;
}

// The kinds holding the most memory, heaviest first; what "memory by kind" names before it runs out of room.
export const heaviestRoles = (roles: SandboxMetrics[`roles`], limit: number): RoleShare[] =>
    PROCESS_ROLES.flatMap((role) => {
        const group = roles[role];
        const memoryBytes = group === undefined ? 0 : heldBytes(group);
        return memoryBytes === 0 ? [] : [{ role, memoryBytes }];
    })
        .toSorted((left, right) => right.memoryBytes - left.memoryBytes)
        .slice(0, limit);

// WHAT A CARD HOLDS, NOT WHAT ONE CONVERSATION DOES. The daemon measures per conversation (each process is stamped with the
// conversation it works for), but the board draws a family as one card: the children a conversation spawned and their
// children, the fresh sessions opened on its work, a workflow run's steps. Every conversation's figures fold into the card
// it is drawn under (`cardOf`, which the board's own fold answers: models/fleet/board/metricsCards.ts).
//
// SUBAGENTS ROLL UP (2026-12-15). A subagent that stands as a card of its own (it owes a land, say) keeps its own figure,
// and its whole tree counts on the card of the conversation that spawned it too (`spawnParentOf`), transitively: an
// orchestrator's card says what everything it started holds, whichever cards those are drawn on. So a card has two
// figures: its own (its conversation, and what rides it without being its subagent: a run's steps, an automation's earlier
// runs) and its total with every subagent. Only cards no other card counts (`parent` undefined) are summed anywhere, so
// the panel's list and what no conversation accounts for add up to every process (`processTotal`). A subagent the runtime
// ran in-process needs no folding: it is the parent's own process.

// What a group of processes holds and uses.
export interface Held {
    readonly memoryBytes: number;
    // Undefined while none of it has a CPU figure yet (a first reading).
    readonly cpuPercent: number | undefined;
    readonly processes: number;
}

// One card's share of a reading: with its subagents, and its own alone.
export interface CardUsage extends Held {
    readonly own: Held;
    // The subagent conversations counted besides its own that hold processes now.
    readonly subagents: number;
    // The card whose subagent this card's conversation is, which counts it too; undefined for a card no other counts.
    readonly parent: string | undefined;
}

const NOTHING: Held = { memoryBytes: 0, cpuPercent: undefined, processes: 0 };

const plus = (left: Held, right: Held): Held => ({
    memoryBytes: left.memoryBytes + right.memoryBytes,
    cpuPercent: right.cpuPercent === undefined ? left.cpuPercent : (left.cpuPercent ?? 0) + right.cpuPercent,
    processes: left.processes + right.processes,
});

// A workflow run's card, keyed apart from any conversation's id, since a run is a card with no conversation of its own.
export const runCardKey = (runId: string): string => `run:${runId}`;

// What one card holds of its own drawing: its own work, its subagents drawn on it (a spawned child riding its parent's
// card), and how many of each hold processes now.
interface Fold {
    own: Held;
    riders: Held;
    conversations: number;
    subagents: number;
}

type CardOf = (conversationId: string) => string;
type SpawnParentOf = (key: string) => string | undefined;

const foldSessions = (sessions: SandboxMetrics[`sessions`], cardOf: CardOf, spawnParentOf: SpawnParentOf): Map<string, Fold> => {
    const folds = new Map<string, Fold>();
    for (const [id, session] of Object.entries(sessions)) {
        const card = cardOf(id);
        const fold = folds.get(card) ?? { own: NOTHING, riders: NOTHING, conversations: 0, subagents: 0 };
        folds.set(card, fold);
        const held: Held = { memoryBytes: heldBytes(session), cpuPercent: session.cpuPercent, processes: session.processes };
        const spawner = spawnParentOf(id);
        if (spawner !== undefined && id !== card && cardOf(spawner) === card) {
            fold.riders = plus(fold.riders, held);
            fold.subagents += 1;
        } else {
            fold.own = plus(fold.own, held);
            fold.conversations += 1;
        }
    }
    return folds;
};

// The card each card's conversation was spawned from, where that is another card, up to cards nothing spawned; an
// ancestor holding nothing of its own is named too, since what its subagents hold is its to show. A record naming its
// own descendant as its spawner would close a loop: the card that closes it counts on no other.
const cardParents = (cards: readonly string[], cardOf: CardOf, spawnParentOf: SpawnParentOf): Map<string, string> => {
    const parents = new Map<string, string>();
    const pending = [...cards];
    for (let card = pending.pop(); card !== undefined; card = pending.pop()) {
        const spawner = spawnParentOf(card);
        const parent = spawner === undefined ? undefined : cardOf(spawner);
        if (parent !== undefined && parent !== card && !parents.has(card)) {
            parents.set(card, parent);
            pending.push(parent);
        }
    }
    for (const card of parents.keys()) {
        const seen = new Set([card]);
        for (let up = parents.get(card); up !== undefined && !seen.has(up); up = parents.get(up)) {
            seen.add(up);
            if (parents.get(up) === card) {
                parents.delete(card);
            }
        }
    }
    return parents;
};

// Every card's usage, by the card each conversation is drawn under; a conversation no card groups is its own card.
// `spawnParentOf` names the conversation that spawned one (by conversation id, or a run's runCardKey), where the board
// knows it.
export const cardUsages = (sessions: SandboxMetrics[`sessions`], cardOf: CardOf = (id) => id, spawnParentOf: SpawnParentOf = () => undefined): Map<string, CardUsage> => {
    const folds = foldSessions(sessions, cardOf, spawnParentOf);
    const parents = cardParents([...folds.keys()], cardOf, spawnParentOf);
    const childrenOf = new Map<string, string[]>();
    for (const [card, parent] of parents) {
        childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), card]);
    }
    const usages = new Map<string, CardUsage>();
    const usageOf = (card: string): CardUsage => {
        const done = usages.get(card);
        if (done !== undefined) {
            return done;
        }
        const fold = folds.get(card) ?? { own: NOTHING, riders: NOTHING, conversations: 0, subagents: 0 };
        let total = plus(fold.own, fold.riders);
        let subagents = fold.subagents;
        for (const child of childrenOf.get(card) ?? []) {
            const below = usageOf(child);
            total = plus(total, below);
            // The child card's own conversations are this card's subagents, and so is everything that card counts.
            subagents += below.subagents + (folds.get(child)?.conversations ?? 0);
        }
        const usage: CardUsage = { ...total, own: fold.own, subagents, parent: parents.get(card) };
        usages.set(card, usage);
        return usage;
    };
    for (const card of new Set([...folds.keys(), ...parents.values()])) {
        usageOf(card);
    }
    return usages;
};

// The board's cards as the reading folds into them, with what the panel needs to name and open a run's card. Provided
// by the desktop shell beside LIVE_METRICS_KEY; where nothing provides it, every conversation is its own card.
export interface CardMetrics {
    readonly usage: ReadonlyMap<string, CardUsage>;
    // A run's card, by runCardKey: its name, and the conversation a press on its row opens (a step's chat).
    readonly runs: ReadonlyMap<string, { readonly title: string; readonly opens: string | undefined }>;
}

export const CARD_METRICS_KEY: InjectionKey<ComputedRef<CardMetrics | undefined>> = Symbol(`cardMetrics`);

const NO_RUNS: CardMetrics[`runs`] = new Map();

// The cards of a reading: as the provider grouped them, else one card per conversation.
export const cardMetricsOf = (reading: SandboxMetrics, grouped: CardMetrics | undefined): CardMetrics =>
    grouped ?? { usage: cardUsages(reading.sessions), runs: NO_RUNS };

// One card's figures, as "By session" lists them.
export interface SessionShare extends CardUsage {
    // The card's key: its conversation's id, or a run's runCardKey.
    readonly id: string;
}

// The cards no other card counts, with everything under them, heaviest first, the busier on CPU first where two hold
// the same: what "By session" lists, which answers where the memory went in one look instead of a scan across three
// lanes of cards, and counts each process once.
export const heaviestSessions = (usage: ReadonlyMap<string, CardUsage>): SessionShare[] =>
    [...usage]
        .filter(([, card]) => card.parent === undefined)
        .map(([id, card]) => ({ id, ...card }))
        .toSorted((left, right) => right.memoryBytes - left.memoryBytes || (right.cpuPercent ?? 0) - (left.cpuPercent ?? 0));

// What no card accounts for, and every process: the reading's own split, from a daemon that sends it.
// compat(daemon<1.400.0): `unattributed` and `processTotal` on the metrics reading
export interface Rest extends Held {
    readonly daemon: Held;
    readonly shared: Held;
    readonly unstamped: Held & { readonly programs: readonly { readonly program: string; readonly memoryBytes: number }[] };
    // Conversations this reader is not shown, summed by the daemon.
    readonly hidden: Held | undefined;
}

const heldOf = (group: { readonly rssBytes: number; readonly swapBytes?: number | undefined; readonly cpuPercent?: number | undefined; readonly processes: number }): Held => ({
    memoryBytes: heldBytes(group),
    cpuPercent: group.cpuPercent,
    processes: group.processes,
});

export const restOf = (reading: SandboxMetrics): Rest | undefined => {
    const rest = reading.unattributed;
    if (rest === undefined) {
        return undefined;
    }
    const parts = { daemon: heldOf(rest.daemon), shared: heldOf(rest.shared), unstamped: heldOf(rest.unstamped) };
    const hidden = rest.hidden === undefined ? undefined : heldOf(rest.hidden);
    return {
        ...[parts.daemon, parts.shared, parts.unstamped, hidden ?? NOTHING].reduce(plus, NOTHING),
        ...parts,
        unstamped: { ...parts.unstamped, programs: rest.unstamped.programs.map((each) => ({ program: each.program, memoryBytes: heldBytes(each) })) },
        hidden,
    };
};

// Every process in the sandbox, the daemon included: what the cards and the rest add up to.
export const allProcessesOf = (reading: SandboxMetrics): Held | undefined =>
    reading.processTotal === undefined ? undefined : heldOf(reading.processTotal);

// A conversation holding this share of the sandbox's memory limit is heavy: its figure is tinted on its card and in the
// panel. Memory, not CPU, since memory is what runs out (the gate that holds a turn and the kernel's OOM killer both
// read it), while a busy CPU only makes work queue.
export const HEAVY_SESSION_SHARE = 0.25;

export const sessionHeavy = (memoryBytes: number, sandbox: SandboxMetrics[`sandbox`]): boolean =>
    sandbox.memoryLimitBytes > 0 && memoryBytes >= HEAVY_SESSION_SHARE * sandbox.memoryLimitBytes;

// Past this share of a limit, a figure is worth the reader's attention before the kernel decides for them.
export const NEAR_LIMIT = 0.9;
// Pressure, in percent of the last ten seconds, worth a place on the line at all: below it nothing is waiting.
export const PRESSURE_WORTH_SHOWING = 1;
// Pressure at which work is stalling rather than merely queuing now and then.
export const PRESSURE_STALLING = 10;
