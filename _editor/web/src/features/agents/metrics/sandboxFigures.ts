import { PROCESS_ROLES, type SandboxMetrics } from "@intentic/sandbox-contract/schemas/metrics";
import type { IconName, Tip } from "@intentic/ui";
import { formatBinaryBytes, formatFixed, formatPercent } from "@intentic/ui/format";
import { type TypedT, useT } from "@intentic/ui/i18n";
import { computed, type ComputedRef } from "vue";
import {
    allProcessesOf,
    type CardMetrics,
    type CardUsage,
    cardMetricsOf,
    type Held,
    heaviestRoles,
    heaviestSessions,
    heldBytes,
    NEAR_LIMIT,
    PRESSURE_STALLING,
    PRESSURE_WORTH_SHOWING,
    type Rest,
    restOf,
    sessionHeavy,
} from "../../../models/sandbox/liveMetrics";

// The board's geek metrics as the places that draw them read them: three gauges (CPU, memory, disk: the figures that run
// out) for the board header's one line, every other figure for the panel it opens, and one conversation's
// share for its card and the panel's list of them. A figure near its limit is flagged, and what is running short is
// regrouped by resource (`strains`), so the line can say it without the reader opening anything.

export interface Gauge {
    readonly key: `cpu` | `memory` | `disk`;
    readonly label: string;
    // Short enough for the bar: "43%", "9.3 / 16 GiB".
    readonly value: string;
    // The full reading, for the panel and for a screen reader: "43% of 16 cores", "9.3 GiB / 16 GiB".
    readonly detail: string;
    // How full, 0 to 1; undefined on a first reading, which has no CPU yet.
    readonly fraction: number | undefined;
    // What the figure measures, on hover: its name and the one caveat that changes how it reads.
    readonly hint: Tip;
    readonly warn: boolean;
}

// One reading inside a figure, as the board's header draws it: a glyph where one names it, the figure, and its label for a
// screen reader and the hover only.
export interface FigurePart {
    readonly key: string;
    readonly glyph?: IconName;
    readonly label: string;
    readonly value: string;
    readonly warn: boolean;
}

export interface Figure {
    readonly key: string;
    readonly label: string;
    readonly value: string;
    readonly hint: Tip;
    readonly warn: boolean;
    // How the header draws it when it is raised there (an alert): a glyph in place of its label, and only the readings
    // that matter, each behind the glyph of what it measures. Without them the header falls back to label and value.
    readonly glyph?: IconName;
    readonly parts?: readonly FigurePart[];
}

// The glyph of each thing that runs out, the same in the gauges and wherever a figure is about one of them (pressure).
export const GAUGE_GLYPH = { cpu: `cpu`, memory: `memory`, disk: `database` } as const satisfies Record<Gauge[`key`], IconName>;

// ONE RESOURCE RUNNING SHORT, with every warning about it folded in: memory near its limit, a full swap and work stalled
// on memory are one problem, "Memory 13 / 17 GiB · swap full · 31% stalled", not three figures side by side. Until
// 2026-11-24 each warning was its own group on the header's line, appended after the gauges, and a line short of room
// cut them off from the right: the most urgent figures were the first to go.
export interface Strain {
    readonly key: Gauge[`key`] | `daemon`;
    readonly label: string;
    // The gauge's own figure ("13 / 17 GiB"), or what the daemon was raised for.
    readonly value: string;
    // What else is wrong with it: "swap full", "31% stalled".
    readonly notes: readonly string[];
}

// Worst first: memory is what holds a person's turn, a full disk stops everything, a busy CPU only slows, and the daemon's
// loop lags the editor.
const STRAIN_ORDER = [`memory`, `disk`, `cpu`] as const satisfies readonly Gauge[`key`][];

export interface RoleRow {
    readonly key: string;
    readonly label: string;
    readonly value: string;
    readonly bytes: number;
    // Share of the heaviest kind, so the longest bar is always full and the rest read against it.
    readonly share: number;
}

export interface SessionRow {
    // The card's key (a conversation's id, or a run's runCardKey), which its title is looked up by where the row is drawn.
    readonly key: string;
    // Its memory, "1.3 GiB", and its CPU, "179%", undefined on a first reading.
    readonly value: string;
    readonly cpu: string | undefined;
    readonly bytes: number;
    // Share of the heaviest conversation, so the longest bar is always full and the rest read against it.
    readonly share: number;
    readonly heavy: boolean;
    // Whether its figure counts subagents besides the card's own work, marked where it is drawn.
    readonly subagents: boolean;
    // The whole reading, for a hover: CPU, memory and how many processes, one row each, and its own share apart.
    readonly tip: Tip;
}

// A line under the list that is no card's: what no conversation accounts for, or every process.
export interface SumRow {
    readonly value: string;
    readonly cpu: string | undefined;
    readonly tip: Tip;
}

export interface MemoryRow {
    readonly key: string;
    readonly label: string;
    readonly value: string;
    readonly excluded: boolean;
}

export interface SandboxReadout {
    readonly gauges: readonly Gauge[];
    // Measured cgroup accounting, not a residual inferred from the process RSS lists below.
    readonly memoryRows: readonly MemoryRow[];
    readonly figures: readonly Figure[];
    // The kinds worth a glance, heaviest first; the small ones fold away (smallRoles) behind one line that sums them.
    readonly roles: readonly RoleRow[];
    readonly smallRoles: readonly RoleRow[];
    readonly smallRolesBytes: number;
    // The conversations holding the most memory, heaviest first; past the first few they fold away (smallSessions).
    readonly sessions: readonly SessionRow[];
    readonly smallSessions: readonly SessionRow[];
    readonly smallSessionsBytes: number;
    // What no card counts (the daemon, shared services, unstamped processes, conversations this reader is not shown), and
    // every process, which the rows and it add up to; undefined from a daemon that does not split its reading so.
    readonly rest: SumRow | undefined;
    readonly total: SumRow | undefined;
    // Figures past a limit, besides the gauges: what the bar names on its own so nobody has to open the panel to see it.
    readonly alerts: readonly Figure[];
    // What is running short, one entry a resource, worst first; empty while all is well.
    readonly strains: readonly Strain[];
}

// "9.3 / 16 GiB" when both halves share a unit, which is the common case; both units kept when they differ.
export const usedOf = (used: number, total: number): string => {
    const [usedText, totalText] = [formatBinaryBytes(used), formatBinaryBytes(total)];
    const unit = totalText.slice(totalText.lastIndexOf(` `));
    return usedText.endsWith(unit) ? `${usedText.slice(0, -unit.length)} / ${totalText}` : `${usedText} / ${totalText}`;
};

const clamp = (value: number): number => Math.min(1, Math.max(0, value));

// A kind under this much memory folds away: a long list of 40 MiB kinds buries the two that matter.
const SMALL_ROLE_BYTES = 100 * 2 ** 20;
// The heaviest few always show, whatever they hold, so the list never folds down to nothing.
const ROLES_ALWAYS_SHOWN = 3;

export type LoadTrend = `rising` | `falling` | `steady`;

// Which way the machine's load is heading: the last minute against the last quarter hour, past a margin a single build
// starting or ending would not cross.
const loadTrend = ([one, , fifteen]: readonly [number, number, number]): LoadTrend => {
    const margin = Math.max(0.5, 0.2 * fifteen);
    return one - fifteen > margin ? `rising` : fifteen - one > margin ? `falling` : `steady`;
};

// Where the kinds split into shown and folded: under SMALL_ROLE_BYTES past the first few, and only when that folds
// more than one, since a fold that hides a single row saves nothing.
const splitRoles = <Row extends { readonly bytes: number }>(rows: readonly Row[]): [Row[], Row[]] => {
    const firstSmall = rows.findIndex((row) => row.bytes < SMALL_ROLE_BYTES);
    const at = firstSmall === -1 ? rows.length : Math.max(ROLES_ALWAYS_SHOWN, firstSmall);
    return rows.length - at < 2 ? [[...rows], []] : [rows.slice(0, at), rows.slice(at)];
};

// The conversations always shown; the rest fold behind one line, since the list answers where the memory went and its
// tail answers least. Folded only when that hides more than one, as with the kinds.
const SESSIONS_SHOWN = 5;

const splitSessions = <Row>(rows: readonly Row[]): [Row[], Row[]] =>
    rows.length - SESSIONS_SHOWN < 2 ? [[...rows], []] : [rows.slice(0, SESSIONS_SHOWN), rows.slice(SESSIONS_SHOWN)];

// One card's reading as a tip, as its card's hover and the panel's row show it: CPU where there is a reading of it (a
// first reading has none, and its row is dropped), then memory, then how many processes, and, for a card counting
// subagents, its own memory apart from theirs, since the figure is the whole tree's. In the words of the caller's own `t`.
export const sessionTip = (t: TypedT, card: CardUsage): Tip => ({
    title: t(`agents.liveMetrics.sessionUsage`),
    rows: [
        { label: t(`agents.liveMetrics.cpuLabel`), value: card.cpuPercent === undefined ? `` : formatPercent(card.cpuPercent) },
        { label: t(`agents.liveMetrics.heldLabel`), value: formatBinaryBytes(card.memoryBytes) },
        { label: t(`agents.liveMetrics.processesLabel`), value: card.processes },
        ...(card.subagents === 0
            ? []
            : [
                  { label: t(`agents.liveMetrics.ownLabel`), value: formatBinaryBytes(card.own.memoryBytes) },
                  {
                      label: t(`agents.liveMetrics.subagentsLabel`),
                      value: t(`agents.liveMetrics.subagentsValue`, { count: card.subagents, size: formatBinaryBytes(card.memoryBytes - card.own.memoryBytes) }),
                  },
              ]),
    ],
    note: t(`agents.liveMetrics.cpuPerCore`),
});

const sumValue = (held: Held): Pick<SumRow, `value` | `cpu`> => ({
    value: formatBinaryBytes(held.memoryBytes),
    cpu: held.cpuPercent === undefined ? undefined : formatPercent(held.cpuPercent),
});

// What no card counts, each part a row of its hover, and the programs no stamp names by name: the gap a spawner left,
// said where it shows rather than hidden in the daemon's log.
const restRow = (t: TypedT, rest: Rest): SumRow => {
    const programs = rest.unstamped.programs.map((each) => each.program).join(`, `);
    return {
        ...sumValue(rest),
        tip: {
            title: t(`agents.liveMetrics.restLabel`),
            rows: [
                { label: t(`agents.liveMetrics.daemonLabel`), value: formatBinaryBytes(rest.daemon.memoryBytes) },
                { label: t(`agents.liveMetrics.sharedLabel`), value: formatBinaryBytes(rest.shared.memoryBytes) },
                {
                    label: t(`agents.liveMetrics.unstampedLabel`),
                    value: programs === `` ? formatBinaryBytes(rest.unstamped.memoryBytes) : `${formatBinaryBytes(rest.unstamped.memoryBytes)} · ${programs}`,
                },
                ...(rest.hidden === undefined ? [] : [{ label: t(`agents.liveMetrics.hiddenLabel`), value: formatBinaryBytes(rest.hidden.memoryBytes) }]),
            ],
        },
    };
};

const totalRow = (t: TypedT, total: Held): SumRow => ({
    ...sumValue(total),
    tip: {
        title: t(`agents.liveMetrics.totalLabel`),
        rows: [
            { label: t(`agents.liveMetrics.heldLabel`), value: formatBinaryBytes(total.memoryBytes) },
            { label: t(`agents.liveMetrics.processesLabel`), value: total.processes },
        ],
        note: t(`agents.liveMetrics.totalNote`),
    },
});

// Warned exactly when the daemon would hold a person's turn: the same figures and the same thresholds, read off one
// reading. A reading without `memoryRoom` (a daemon older than it) warns of nothing: no threshold is guessed here.
// compat(daemon<1.313.0): `memoryRoom` on the metrics reading
export const memoryShort = (sandbox: SandboxMetrics[`sandbox`]): boolean => {
    const room = sandbox.memoryRoom;
    return (
        room !== undefined &&
        ((room.freeBytes !== undefined && room.freeBytes < room.personNeedBytes) ||
            room.stallPercent >= room.stallLimitPercent ||
            (room.stallSustainedPercent !== undefined &&
                room.stallSustainedLimitPercent !== undefined &&
                room.stallSustainedPercent >= room.stallSustainedLimitPercent))
    );
};

// Optional measured categories keep unknown distinct from zero. Neither RSS nor the headline is used to guess a row.
export const memoryRowsOf = (t: TypedT, sandbox: SandboxMetrics[`sandbox`]): MemoryRow[] => {
    const breakdown = sandbox.memoryBreakdown;
    const fields = [
        { key: `anonymousBytes`, label: t(`agents.liveMetrics.anonymousLabel`), excluded: false },
        { key: `sharedMemoryBytes`, label: t(`agents.liveMetrics.sharedMemoryLabel`), excluded: false },
        { key: `countedFileCacheBytes`, label: t(`agents.liveMetrics.fileCacheLabel`), excluded: false },
        { key: `kernelBytes`, label: t(`agents.liveMetrics.kernelLabel`), excluded: false },
        { key: `inactiveFileCacheBytes`, label: t(`agents.liveMetrics.inactiveCacheLabel`), excluded: true },
    ] as const;
    return fields.flatMap(({ key, label, excluded }) => {
        const bytes = breakdown?.[key];
        return bytes === undefined ? [] : [{ key, label, excluded, value: formatBinaryBytes(bytes) }];
    });
};

// How long work waited on each resource, as one figure, or none while nothing waits long enough to name.
const pressureOf = (t: TypedT, pressure: SandboxMetrics[`sandbox`][`pressure`]): Figure[] => {
    const worst = pressure === undefined ? 0 : Math.max(pressure.cpu, pressure.memory, pressure.io);
    if (pressure === undefined || worst < PRESSURE_WORTH_SHOWING) {
        return [];
    }
    const resources: { key: string; glyph: IconName; label: string; share: number }[] = [
        { key: `cpu`, glyph: GAUGE_GLYPH.cpu, label: t(`agents.liveMetrics.cpuLabel`), share: pressure.cpu },
        { key: `memory`, glyph: GAUGE_GLYPH.memory, label: t(`agents.liveMetrics.memoryLabel`), share: pressure.memory },
        { key: `io`, glyph: GAUGE_GLYPH.disk, label: t(`agents.liveMetrics.ioLabel`), share: pressure.io },
    ];
    return [
        {
            key: `pressure`,
            label: t(`agents.liveMetrics.pressureLabel`),
            value: t(`agents.liveMetrics.pressureValue`, {
                cpu: formatPercent(pressure.cpu),
                memory: formatPercent(pressure.memory),
                io: formatPercent(pressure.io),
            }),
            hint: { title: t(`agents.liveMetrics.pressureLabel`), note: t(`agents.liveMetrics.pressureNote`) },
            warn: worst >= PRESSURE_STALLING,
            // Waiting, then only what is waited on, each behind its gauge's glyph: a zero says nothing, and the
            // resource stalling is tinted against those merely queuing.
            glyph: `clock`,
            parts: resources
                .filter(({ share }) => share >= PRESSURE_WORTH_SHOWING)
                .map(({ share, ...part }) => ({ ...part, value: formatPercent(share), warn: share >= PRESSURE_STALLING })),
        },
    ];
};

// The daemon's own share, warned on its event loop, which is what makes the editor lag.
const daemonOf = (t: TypedT, daemon: SandboxMetrics[`daemon`]): Figure => ({
    key: `daemon`,
    label: t(`agents.liveMetrics.daemonLabel`),
    value: [
        formatBinaryBytes(heldBytes(daemon)),
        ...(daemon.cpuPercent === undefined ? [] : [t(`agents.liveMetrics.cpu`, { percent: formatPercent(daemon.cpuPercent) })]),
        ...(daemon.eventLoopPercent === undefined ? [] : [t(`agents.liveMetrics.loop`, { percent: formatPercent(daemon.eventLoopPercent) })]),
    ].join(` · `),
    hint: {
        title: t(`agents.liveMetrics.daemonLabel`),
        rows: [
            { label: t(`agents.liveMetrics.heldLabel`), value: formatBinaryBytes(heldBytes(daemon)) },
            { label: t(`agents.liveMetrics.cpuLabel`), value: daemon.cpuPercent === undefined ? `` : formatPercent(daemon.cpuPercent) },
            { label: t(`agents.liveMetrics.eventLoop`), value: daemon.eventLoopPercent === undefined ? `` : formatPercent(daemon.eventLoopPercent) },
        ],
        note: t(`agents.liveMetrics.daemonNote`),
    },
    warn: (daemon.eventLoopPercent ?? 0) >= NEAR_LIMIT * 100,
    // Raised only for its event loop, so that is the one figure the header gives it.
    glyph: `cog`,
    parts:
        daemon.eventLoopPercent === undefined
            ? []
            : [{ key: `loop`, label: t(`agents.liveMetrics.eventLoop`), value: formatPercent(daemon.eventLoopPercent), warn: true }],
});

// `cards` is the reading folded into the board's cards (CARD_METRICS_KEY); without it every conversation is its own row.
export function useSandboxReadout(metrics: () => SandboxMetrics, cards?: () => CardMetrics | undefined): ComputedRef<SandboxReadout> {
    const t = useT();

    const gaugesOf = ({ sandbox }: SandboxMetrics): Gauge[] => {
        const cores = formatFixed(sandbox.cores, Number.isInteger(sandbox.cores) ? 0 : 1);
        const cpu: Gauge = {
            key: `cpu`,
            label: t(`agents.liveMetrics.cpuLabel`),
            // The first reading after a quiet spell has no CPU yet; the capacity is still worth saying.
            value: sandbox.cpuPercent === undefined ? `–` : formatPercent(sandbox.cpuPercent),
            detail:
                sandbox.cpuPercent === undefined
                    ? t(`agents.liveMetrics.coresValue`, { cores }, sandbox.cores)
                    : t(`agents.liveMetrics.cpuValue`, { percent: formatPercent(sandbox.cpuPercent), cores }, sandbox.cores),
            fraction: sandbox.cpuPercent === undefined ? undefined : clamp(sandbox.cpuPercent / 100),
            hint: { title: t(`agents.liveMetrics.cpuLabel`), note: t(`agents.liveMetrics.cpuNote`) },
            warn: (sandbox.cpuPercent ?? 0) >= NEAR_LIMIT * 100,
        };
        const memory: Gauge = {
            key: `memory`,
            label: t(`agents.liveMetrics.memoryLabel`),
            value: usedOf(sandbox.memoryBytes, sandbox.memoryLimitBytes),
            detail: `${formatBinaryBytes(sandbox.memoryBytes)} / ${formatBinaryBytes(sandbox.memoryLimitBytes)}`,
            fraction: sandbox.memoryLimitBytes > 0 ? clamp(sandbox.memoryBytes / sandbox.memoryLimitBytes) : undefined,
            hint: { title: t(`agents.liveMetrics.memoryLabel`), note: t(`agents.liveMetrics.memoryNote`) },
            warn: memoryShort(sandbox),
        };
        if (sandbox.diskBytes === undefined || sandbox.diskTotalBytes === undefined) {
            return [cpu, memory];
        }
        const disk: Gauge = {
            key: `disk`,
            label: t(`agents.liveMetrics.diskLabel`),
            value: usedOf(sandbox.diskBytes, sandbox.diskTotalBytes),
            detail: `${formatBinaryBytes(sandbox.diskBytes)} / ${formatBinaryBytes(sandbox.diskTotalBytes)}`,
            fraction: sandbox.diskTotalBytes > 0 ? clamp(sandbox.diskBytes / sandbox.diskTotalBytes) : undefined,
            hint: { title: t(`agents.liveMetrics.diskLabel`), note: t(`agents.liveMetrics.diskNote`) },
            warn: sandbox.diskBytes >= NEAR_LIMIT * sandbox.diskTotalBytes,
        };
        return [cpu, memory, disk];
    };

    // Load as cores' worth of work against the cores there are, and which way it is heading: three bare averages mean
    // nothing to a reader who does not already know how many cores stand behind them. The averages are the hint's rows.
    const loadOf = ({ loadAverage, machineCores }: SandboxMetrics[`sandbox`]): Figure => {
        const [one, five, fifteen] = loadAverage;
        const load = formatFixed(one, 1);
        const busy =
            machineCores === undefined
                ? t(`agents.liveMetrics.loadBusy`, { load })
                : t(`agents.liveMetrics.loadOf`, { load, cores: formatFixed(machineCores, 0) }, machineCores);
        return {
            key: `load`,
            label: t(`agents.liveMetrics.loadLabel`),
            value: `${busy} · ${t(`agents.liveMetrics.loadTrend.${loadTrend(loadAverage)}`)}`,
            hint: {
                title: t(`agents.liveMetrics.loadLabel`),
                rows: [
                    { label: t(`agents.liveMetrics.minutes`, { count: 1 }), value: formatFixed(one, 2) },
                    { label: t(`agents.liveMetrics.minutes`, { count: 5 }), value: formatFixed(five, 2) },
                    { label: t(`agents.liveMetrics.minutes`, { count: 15 }), value: formatFixed(fifteen, 2) },
                ],
                note: t(`agents.liveMetrics.loadNote`),
            },
            warn: false,
        };
    };

    const figuresOf = ({ sandbox, daemon }: SandboxMetrics): Figure[] => {
        // Against what swap can hold where the daemon says, since a full swap is what makes it count.
        const swapValue =
            sandbox.swapLimitBytes === undefined ? formatBinaryBytes(sandbox.swapBytes ?? 0) : usedOf(sandbox.swapBytes ?? 0, sandbox.swapLimitBytes);
        return [
            ...(sandbox.swapBytes === undefined || sandbox.swapBytes === 0
                ? []
                : [
                      {
                          key: `swap`,
                          label: t(`agents.liveMetrics.swapLabel`),
                          value: swapValue,
                          hint: {
                              title: t(`agents.liveMetrics.swapLabel`),
                              note: sandbox.swapFull === true ? t(`agents.liveMetrics.swapFullNote`) : t(`agents.liveMetrics.swapNote`),
                          },
                          warn: sandbox.swapFull === true,
                          glyph: `arrows-h`,
                          parts: [{ key: `swap`, label: t(`agents.liveMetrics.swapLabel`), value: swapValue, warn: true }],
                      } satisfies Figure,
                  ]),
            loadOf(sandbox),
            {
                key: `processes`,
                label: t(`agents.liveMetrics.processesLabel`),
                value: formatFixed(sandbox.processes, 0),
                hint: { title: t(`agents.liveMetrics.processesLabel`), note: t(`agents.liveMetrics.processesNote`) },
                warn: false,
            },
            // Below the threshold nothing is waiting, and three zeros are noise even in the panel.
            ...pressureOf(t, sandbox.pressure),
            daemonOf(t, daemon),
        ];
    };

    // The same thresholds the gauges and figures warn by, regrouped by the resource each is about.
    const strainsOf = ({ sandbox, daemon }: SandboxMetrics, gauges: readonly Gauge[]): Strain[] => {
        const stalled = (share: number | undefined): string[] =>
            share !== undefined && share >= PRESSURE_STALLING ? [t(`agents.liveMetrics.stalled`, { percent: formatPercent(share) })] : [];
        const notes = {
            memory: [...((sandbox.swapBytes ?? 0) > 0 && sandbox.swapFull === true ? [t(`agents.liveMetrics.swapFull`)] : []), ...stalled(sandbox.pressure?.memory)],
            disk: stalled(sandbox.pressure?.io),
            cpu: stalled(sandbox.pressure?.cpu),
        } satisfies Record<Gauge[`key`], string[]>;
        const strained = STRAIN_ORDER.flatMap((key): Strain[] => {
            const gauge = gauges.find((each) => each.key === key);
            if (!(gauge?.warn ?? false) && notes[key].length === 0) {
                return [];
            }
            // A sandbox that reports no disk still names the disk its I/O stalls on, without a figure.
            return [{ key, label: gauge?.label ?? t(`agents.liveMetrics.diskLabel`), value: gauge?.value ?? ``, notes: notes[key] }];
        });
        const loop = daemon.eventLoopPercent;
        return loop === undefined || loop < NEAR_LIMIT * 100
            ? strained
            : [
                  ...strained,
                  {
                      key: `daemon`,
                      label: t(`agents.liveMetrics.daemonLabel`),
                      value: t(`agents.liveMetrics.eventLoopAt`, { percent: formatPercent(loop) }),
                      notes: [],
                  },
              ];
    };

    const rolesOf = ({ roles }: SandboxMetrics): RoleRow[] => {
        const held = heaviestRoles(roles, PROCESS_ROLES.length);
        const heaviest = held[0]?.memoryBytes ?? 0;
        return held.map(({ role, memoryBytes }) => ({
            key: role,
            label: t(`agents.liveMetrics.role.${role}`),
            value: formatBinaryBytes(memoryBytes),
            bytes: memoryBytes,
            share: heaviest === 0 ? 0 : memoryBytes / heaviest,
        }));
    };

    const sessionsOf = (reading: SandboxMetrics): SessionRow[] => {
        const held = heaviestSessions(cardMetricsOf(reading, cards?.()).usage);
        const heaviest = held[0]?.memoryBytes ?? 0;
        return held.map((session) => ({
            key: session.id,
            ...sumValue(session),
            bytes: session.memoryBytes,
            share: heaviest === 0 ? 0 : session.memoryBytes / heaviest,
            heavy: sessionHeavy(session.memoryBytes, reading.sandbox),
            subagents: session.subagents > 0,
            tip: sessionTip(t, session),
        }));
    };

    return computed(() => {
        const reading = metrics();
        const figures = figuresOf(reading);
        const [roles, smallRoles] = splitRoles(rolesOf(reading));
        const [sessions, smallSessions] = splitSessions(sessionsOf(reading));
        const gauges = gaugesOf(reading);
        const rest = restOf(reading);
        const total = allProcessesOf(reading);
        return {
            gauges,
            memoryRows: memoryRowsOf(t, reading.sandbox),
            figures,
            roles,
            smallRoles,
            smallRolesBytes: smallRoles.reduce((sum, role) => sum + role.bytes, 0),
            sessions,
            smallSessions,
            smallSessionsBytes: smallSessions.reduce((sum, session) => sum + session.bytes, 0),
            rest: rest === undefined ? undefined : restRow(t, rest),
            total: total === undefined ? undefined : totalRow(t, total),
            alerts: figures.filter((figure) => figure.warn),
            strains: strainsOf(reading, gauges),
        };
    });
}
