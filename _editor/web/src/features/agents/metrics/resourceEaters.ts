import type { ProcessRole, SandboxMetrics } from "@intentic/sandbox-contract/schemas/metrics";
import type { IconName, Tip } from "@intentic/ui";
import { formatBinaryBytes, formatFixed, formatPercent } from "@intentic/ui/format";
import type { TypedT } from "@intentic/ui/i18n";
import {
    allProcessesOf,
    type CardMetrics,
    cardMetricsOf,
    type Held,
    heaviestSessions,
    heldBytes,
    type Rest,
    restOf,
    sessionHeavy,
} from "../../../models/sandbox/liveMetrics";
import { loopStrained, sessionTip } from "./sandboxFigures";

// WHO AND WHAT USES THE CPU OR THE MEMORY, each as one ranked list (2026-12-27). Until then the panel ranked the sessions
// alone, by memory alone, and summed whatever no session accounts for in a grey line under them: on a sandbox at 1,055%
// CPU that line held 898% of it, so the thing eating the box was the one thing the list did not name. Every process is
// now in the list under whoever it works for, the daemon, the shared services and the unclaimed ones ranked among the
// sessions, by whichever of the two the reader picked.

// The resources a process's own use is measured for. A disk's is a scan of files (useDiskEaters.ts).
export type RankedBy = `cpu` | `memory`;

// How a row is drawn, whatever it stands for: a session by its standing, everything else by its own glyph.
export interface EaterFace {
    readonly icon: IconName;
    readonly spin?: boolean;
    // The glyph's ink, where it says something (a status).
    readonly ink?: string;
    readonly label: string;
}

export interface EaterRow extends EaterFace {
    readonly key: string;
    // Beside the name, quieter: which programs, how lagged.
    readonly note?: string | undefined;
    // The figure and its unit apart, so a column of sizes is read by its numbers; no unit where the list's heading says it.
    readonly value: string;
    readonly unit?: string | undefined;
    // Of the heaviest, 0 to 1, so the longest bar is always full and the rest read against it.
    readonly share: number;
    readonly warn?: boolean;
    readonly subagents?: boolean;
    readonly tip?: Tip;
    // What a press opens, where there is something to open.
    readonly opens?: string;
}

export interface EaterList {
    readonly rows: readonly EaterRow[];
    // The tail, folded behind one line that sums it ("5 more · 370 MiB").
    readonly more: readonly EaterRow[];
    readonly moreValue: string;
}

const CORE = 100;
// The size of a figure as its number and its unit: "3.0 GiB" as ["3.0", "GiB"].
export const sized = (bytes: number): { readonly value: string; readonly unit: string } => {
    const text = formatBinaryBytes(bytes);
    const at = text.lastIndexOf(` `);
    return { value: text.slice(0, at), unit: text.slice(at + 1) };
};
// To a tenth of a core; a trace of work reads as under that step, never as "0.0", which is what doing nothing is.
const coresOf = (percent: number): string => (percent > 0 && percent < CORE / 20 ? `<${formatFixed(0.1, 1)}` : formatFixed(percent / CORE, 1));

// What an entry is ranked by: bytes held, or percent of one core; undefined on a first reading, which has no CPU yet.
const amountOf = (held: Held, by: RankedBy): number | undefined => (by === `memory` ? held.memoryBytes : held.cpuPercent);
const figureOf = (amount: number | undefined, by: RankedBy): { readonly value: string; readonly unit?: string } =>
    amount === undefined ? { value: `–` } : by === `memory` ? sized(amount) : { value: coresOf(amount) };

// THE HEAD AND THE KNEE, never the tail: at most this many rows, and past the first few only those holding something
// worth a line, since a list of 40 MiB rows buries the two that matter. Folded only where that hides more than one.
const SHOWN = 7;
const ALWAYS_SHOWN = 3;
const WORTH_A_ROW = { memory: 100 * 2 ** 20, cpu: 5 } as const satisfies Record<RankedBy, number>;

export const fold = <Row>(rows: readonly Row[], amount: (row: Row) => number, least: number): readonly [Row[], Row[]] => {
    const firstSmall = rows.findIndex((row) => amount(row) < least);
    const at = Math.min(SHOWN, Math.max(ALWAYS_SHOWN, firstSmall === -1 ? rows.length : firstSmall));
    return rows.length - at < 2 ? [[...rows], []] : [rows.slice(0, at), rows.slice(at)];
};

type Entry = Omit<EaterRow, `value` | `unit` | `share`> & { readonly held: Held };

const ranked = (entries: readonly Entry[], by: RankedBy): EaterList => {
    const amount = (entry: Entry): number => amountOf(entry.held, by) ?? 0;
    const held = entries.filter((entry) => entry.held.memoryBytes > 0).toSorted((left, right) => amount(right) - amount(left));
    const heaviest = held[0] === undefined ? 0 : amount(held[0]);
    const rowOf = ({ held: own, ...entry }: Entry): EaterRow => ({
        ...entry,
        ...figureOf(amountOf(own, by), by),
        share: heaviest === 0 ? 0 : (amountOf(own, by) ?? 0) / heaviest,
    });
    const [rows, more] = fold(held, amount, WORTH_A_ROW[by]);
    const tail = more.reduce((sum, entry) => sum + amount(entry), 0);
    return { rows: rows.map(rowOf), more: more.map(rowOf), moreValue: by === `memory` ? formatBinaryBytes(tail) : coresOf(tail) };
};

// One reading of one eater, for its hover: both resources, whichever the list is ranked by.
const heldTip = (t: TypedT, title: string, held: Held, more: NonNullable<Tip[`rows`]> = [], note?: string): Tip => ({
    title,
    rows: [
        { label: t(`agents.liveMetrics.cpuLabel`), value: held.cpuPercent === undefined ? `` : formatPercent(held.cpuPercent) },
        { label: t(`agents.liveMetrics.heldLabel`), value: formatBinaryBytes(held.memoryBytes) },
        { label: t(`agents.liveMetrics.processesLabel`), value: held.processes },
        ...more,
    ],
    note: note ?? t(`agents.liveMetrics.cpuPerCore`),
});

// What no session accounts for, each a row of its own: the daemon with how lagged it is, what it runs for every session,
// what nothing claims with the programs it is, and the sessions this reader is not shown.
const restEntries = (t: TypedT, rest: Rest, daemon: SandboxMetrics[`daemon`]): Entry[] => {
    const loop = daemon.eventLoopPercent;
    const programs = rest.unstamped.programs;
    const entry = (key: string, icon: IconName, label: string, held: Held, tip: Tip, more: Partial<Entry> = {}): Entry => ({
        key: `\0${key}`,
        icon,
        label,
        held,
        tip,
        ...more,
    });
    const daemonLabel = t(`agents.liveMetrics.intenticLabel`);
    const sharedLabel = t(`agents.liveMetrics.sharedLabel`);
    const unclaimedLabel = t(`agents.liveMetrics.unstampedLabel`);
    const hiddenLabel = t(`agents.liveMetrics.hiddenLabel`);
    return [
        entry(
            `daemon`,
            `server`,
            daemonLabel,
            rest.daemon,
            heldTip(
                t,
                daemonLabel,
                rest.daemon,
                loop === undefined ? [] : [{ label: t(`agents.liveMetrics.eventLoop`), value: formatPercent(loop) }],
            ),
            loopStrained(daemon) ? { note: t(`agents.liveMetrics.eventLoopAt`, { percent: formatPercent(loop ?? 0) }), warn: true } : {},
        ),
        entry(`shared`, `cog`, sharedLabel, rest.shared, heldTip(t, sharedLabel, rest.shared, [], t(`agents.liveMetrics.sharedNote`))),
        entry(
            `unstamped`,
            `question-circle`,
            unclaimedLabel,
            rest.unstamped,
            heldTip(
                t,
                unclaimedLabel,
                rest.unstamped,
                programs.map(({ program, memoryBytes }) => ({ label: program, value: formatBinaryBytes(memoryBytes) })),
            ),
            { note: programs.map(({ program }) => program).join(`, `) || undefined },
        ),
        ...(rest.hidden === undefined ? [] : [entry(`hidden`, `eye-slash`, hiddenLabel, rest.hidden, heldTip(t, hiddenLabel, rest.hidden))]),
    ];
};

// Every process once, under whoever it works for. `faceOf` names a card as the board does; what it holds is drawn with
// all its subagents, as the card itself counts them.
export const whoUses = (
    t: TypedT,
    reading: SandboxMetrics,
    grouped: CardMetrics | undefined,
    faceOf: (key: string) => EaterFace,
    by: RankedBy,
): EaterList => {
    const sessions = heaviestSessions(cardMetricsOf(reading, grouped).usage).map((session): Entry => {
        const warn = by === `memory` && sessionHeavy(session.memoryBytes, reading.sandbox);
        const tip = sessionTip(t, session);
        return {
            key: session.id,
            ...faceOf(session.id),
            held: session,
            warn,
            subagents: session.subagents > 0,
            tip: warn ? { ...tip, tone: `warning` } : tip,
            opens: session.id,
        };
    });
    return ranked([...sessions, ...restEntries(t, restOf(reading), reading.daemon)], by);
};

// The glyph of each kind of work: the disk map's own where the two name one thing (storageCategories.ts STORAGE_GLYPH).
const KIND_GLYPH = {
    languageServer: `code`,
    searchEngine: `search`,
    agentRuntime: `robot`,
    browser: `browsers`,
    git: `git-branch`,
    translator: `arrows-h`,
    extension: `extensions`,
    terminal: `terminal`,
    toolchain: `hammer`,
    localModel: `sparkles`,
    container: `docker`,
    other: `question-circle`,
} as const satisfies Record<ProcessRole, IconName>;

// The same processes again, the daemon apart, by what kind of work they are. Undefined where there is no figure to rank
// them by: a daemon that sends its kinds without CPU.
export const whatUses = (t: TypedT, { roles }: SandboxMetrics, by: RankedBy): EaterList | undefined => {
    // SAFETY: the contract parsed these keys as ProcessRole; Object.entries widens them to string.
    const kinds = Object.entries(roles) as [ProcessRole, NonNullable<SandboxMetrics[`roles`][ProcessRole]>][];
    if (by === `cpu` && kinds.every(([, group]) => group.cpuPercent === undefined)) {
        return undefined;
    }
    return ranked(
        kinds.map(([role, group]): Entry => {
            const held: Held = { memoryBytes: heldBytes(group), cpuPercent: group.cpuPercent, processes: group.processes };
            const label = t(`agents.liveMetrics.role.${role}`);
            return { key: role, icon: KIND_GLYPH[role], label, held, tip: heldTip(t, label, held) };
        }),
        by,
    );
};

// What the first list adds up to, for its heading: "8.1 GiB in 154 processes".
export const allUse = (t: TypedT, reading: SandboxMetrics, by: RankedBy): string => {
    const total = allProcessesOf(reading);
    const cores = (total.cpuPercent ?? 0) / CORE;
    const size =
        by === `memory`
            ? formatBinaryBytes(total.memoryBytes)
            : total.cpuPercent === undefined
              ? `–`
              : t(`agents.liveMetrics.coresValue`, { cores: formatFixed(cores, 1) }, cores);
    return t(`agents.liveMetrics.inProcesses`, { size, count: total.processes }, total.processes);
};
