import type { SandboxMetrics } from "@intentic/sandbox-contract/schemas/metrics";
import type { IconName, MeterStretch, Tip } from "@intentic/ui";
import { formatBinaryBytes, formatFixed, formatPercent } from "@intentic/ui/format";
import { type TypedT, useT } from "@intentic/ui/i18n";
import { computed, type ComputedRef } from "vue";
import { type CardUsage, NEAR_LIMIT, PRESSURE_STALLING } from "../../../models/sandbox/liveMetrics";

// The board's geek metrics as the places that draw them read them: three gauges (CPU, memory, disk: the figures that run
// out) for the board header's one line and the panel's tiles, each carrying every other figure that is about it, and what
// is running short regrouped by resource (`strains`), so the line can say it without the reader opening anything. Who and
// what uses each is resourceEaters.ts.

export type ResourceKey = `cpu` | `memory` | `disk`;

// One figure under the gauges: a stretch of the picked one's bar with its size (what is held, what is given back when
// something needs the room, the room left: one language for memory and disk alike), or a reading beside it.
export interface Fact {
    readonly key: string;
    readonly label: string;
    readonly value: string;
    readonly stretch?: MeterStretch;
    readonly hint?: Tip;
    readonly warn?: boolean;
}

export interface Gauge {
    readonly key: ResourceKey;
    readonly label: string;
    // Short enough for the bar: "43%", "9.3 / 16 GiB".
    readonly value: string;
    // How much of how much, under the meter and for a screen reader: "6.9 of 16 cores", "9.3 / 16 GiB".
    readonly detail: string;
    // How full in words, "43%", and 0 to 1; undefined on a first reading, which has no CPU yet.
    readonly percent: string | undefined;
    readonly fraction: number | undefined;
    // How far the part that stays reaches, 0 to 1: the fill past it is given back when needed. Undefined where nothing
    // tells the two apart.
    readonly held?: number | undefined;
    // What the figure measures, on hover: its name and the one caveat that changes how it reads.
    readonly hint: Tip;
    readonly warn: boolean;
    // What else is wrong with it: "swap full", "31% stalled".
    readonly notes: readonly string[];
    readonly facts: readonly Fact[];
}

// The glyph of each thing that runs out.
export const GAUGE_GLYPH = { cpu: `cpu`, memory: `memory`, disk: `database` } as const satisfies Record<ResourceKey, IconName>;

// ONE RESOURCE RUNNING SHORT, with every warning about it folded in: memory near its limit, a full swap and work stalled
// on memory are one problem, "Memory 13 / 17 GiB · swap full · 31% stalled", not three figures side by side. Until
// 2026-11-24 each warning was its own group on the header's line, appended after the gauges, and a line short of room
// cut them off from the right: the most urgent figures were the first to go.
export interface Strain {
    readonly key: ResourceKey | `daemon`;
    readonly label: string;
    // The gauge's own figure ("13 / 17 GiB"), or what the daemon was raised for.
    readonly value: string;
    readonly notes: readonly string[];
}

// Worst first: memory is what holds a person's turn, a full disk stops everything, a busy CPU only slows, and the daemon's
// loop lags the editor.
const STRAIN_ORDER = [`memory`, `disk`, `cpu`] as const satisfies readonly ResourceKey[];

export interface SandboxReadout {
    readonly gauges: readonly Gauge[];
    // What is running short, one entry a resource, worst first; empty while all is well.
    readonly strains: readonly Strain[];
}

// A gauge or a strain as one row of a hover: "Memory", "13 / 17 GiB · swap full".
export const strainRow = ({
    label,
    value,
    notes,
}: Pick<Strain, `label` | `value` | `notes`>): { readonly label: string; readonly value: string } => ({
    label,
    value: [value, ...notes].filter((part) => part !== ``).join(` · `),
});

// "9.3 / 16 GiB" when both halves share a unit, which is the common case; both units kept when they differ.
const usedOf = (used: number, total: number): string => {
    const [usedText, totalText] = [formatBinaryBytes(used), formatBinaryBytes(total)];
    const unit = totalText.slice(totalText.lastIndexOf(` `));
    return usedText.endsWith(unit) ? `${usedText.slice(0, -unit.length)} / ${totalText}` : `${usedText} / ${totalText}`;
};

const clamp = (value: number): number => Math.min(1, Math.max(0, value));

type LoadTrend = `rising` | `falling` | `steady`;

// Which way the machine's load is heading: the last minute against the last quarter hour, past a margin a single build
// starting or ending would not cross.
const loadTrend = ([one, , fifteen]: readonly [number, number, number]): LoadTrend => {
    const margin = Math.max(0.5, 0.2 * fifteen);
    return one - fifteen > margin ? `rising` : fifteen - one > margin ? `falling` : `steady`;
};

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
                      value: t(`agents.liveMetrics.subagentsValue`, {
                          count: card.subagents,
                          size: formatBinaryBytes(card.memoryBytes - card.own.memoryBytes),
                      }),
                  },
              ]),
    ],
    note: t(`agents.liveMetrics.cpuPerCore`),
});

// Warned exactly when the daemon would hold a person's turn: the same figures and the same thresholds, read off one
// reading.
const memoryShort = (sandbox: SandboxMetrics[`sandbox`]): boolean => {
    const room = sandbox.memoryRoom;
    return (
        (room.freeBytes !== undefined && room.freeBytes < room.personNeedBytes) ||
        room.stallPercent >= room.stallLimitPercent ||
        (room.stallSustainedPercent !== undefined &&
            room.stallSustainedLimitPercent !== undefined &&
            room.stallSustainedPercent >= room.stallSustainedLimitPercent)
    );
};

// A gauge's reading of how long work waited on it, in its hover whatever it says; on the gauge itself once it stalls.
const waited = (t: TypedT, share: number | undefined): NonNullable<Tip[`rows`]> =>
    share === undefined ? [] : [{ label: t(`agents.liveMetrics.stalledLabel`), value: formatPercent(share) }];
const stalled = (t: TypedT, share: number | undefined): string[] =>
    share !== undefined && share >= PRESSURE_STALLING ? [t(`agents.liveMetrics.stalled`, { percent: formatPercent(share) })] : [];

const percentOf = (fraction: number | undefined): string | undefined => (fraction === undefined ? undefined : formatPercent(fraction * 100, 0));
const fractionOf = (used: number, total: number): number | undefined => (total > 0 ? clamp(used / total) : undefined);

// Load as cores' worth of work against the cores there are, and which way it is heading: three bare averages mean
// nothing to a reader who does not already know how many cores stand behind them. The averages are the hint's rows.
const loadFact = (t: TypedT, { loadAverage, machineCores }: SandboxMetrics[`sandbox`]): Fact => {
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
    };
};

const cpuGauge = (t: TypedT, sandbox: SandboxMetrics[`sandbox`]): Gauge => {
    const cores = formatFixed(sandbox.cores, Number.isInteger(sandbox.cores) ? 0 : 1);
    const { cpuPercent } = sandbox;
    const used = cpuPercent === undefined ? undefined : (cpuPercent / 100) * sandbox.cores;
    const free = used === undefined ? undefined : Math.max(0, sandbox.cores - used);
    return {
        key: `cpu`,
        label: t(`agents.liveMetrics.cpuLabel`),
        // The first reading after a quiet spell has no CPU yet; the capacity is still worth saying.
        value: cpuPercent === undefined ? `–` : formatPercent(cpuPercent),
        detail:
            used === undefined
                ? t(`agents.liveMetrics.coresValue`, { cores }, sandbox.cores)
                : t(`agents.liveMetrics.coresUsed`, { used: formatFixed(used, 1), cores }, sandbox.cores),
        percent: cpuPercent === undefined ? undefined : formatPercent(cpuPercent, 0),
        fraction: cpuPercent === undefined ? undefined : clamp(cpuPercent / 100),
        hint: { title: t(`agents.liveMetrics.cpuLabel`), rows: waited(t, sandbox.pressure?.cpu), note: t(`agents.liveMetrics.cpuNote`) },
        warn: (cpuPercent ?? 0) >= NEAR_LIMIT * 100,
        notes: stalled(t, sandbox.pressure?.cpu),
        facts: [
            ...(free === undefined
                ? []
                : [
                      {
                          key: `free`,
                          stretch: `free` as const,
                          label: t(`agents.liveMetrics.freeLabel`),
                          value: t(`agents.liveMetrics.coresValue`, { cores: formatFixed(free, 1) }, free),
                      },
                  ]),
            loadFact(t, sandbox),
        ],
    };
};

// WHAT THE MEMORY IS, IN THREE STRETCHES. Five measured categories side by side (anonymous, shared, cached, kernel, idle
// cache) asked the reader to know which of them matter; the question is only how much is really held, since a cache the
// size of everything else is given back the moment something needs it. The categories are the hover's rows. Measured
// apart from the headline (memory.stat against the budget's own sample), so the bar shares the headline out by them
// rather than adding them up; a category a daemon does not send is left out, never guessed.
const memoryStretches = (t: TypedT, sandbox: SandboxMetrics[`sandbox`]): { readonly share: number | undefined; readonly facts: readonly Fact[] } => {
    const { anonymousBytes, sharedMemoryBytes, countedFileCacheBytes, kernelBytes, inactiveFileCacheBytes } = sandbox.memoryBreakdown ?? {};
    const row = (label: string, bytes: number | undefined): NonNullable<Tip[`rows`]> =>
        bytes === undefined ? [] : [{ label, value: formatBinaryBytes(bytes) }];
    const held = (anonymousBytes ?? 0) + (sharedMemoryBytes ?? 0) + (kernelBytes ?? 0);
    const facts: Fact[] = [];
    if (anonymousBytes !== undefined) {
        facts.push({
            key: `held`,
            stretch: `held`,
            label: t(`agents.liveMetrics.programsLabel`),
            value: formatBinaryBytes(held),
            hint: {
                title: t(`agents.liveMetrics.programsLabel`),
                rows: [
                    ...row(t(`agents.liveMetrics.anonymousLabel`), anonymousBytes),
                    ...row(t(`agents.liveMetrics.sharedMemoryLabel`), sharedMemoryBytes),
                    ...row(t(`agents.liveMetrics.kernelLabel`), kernelBytes),
                ],
            },
        });
    }
    if (countedFileCacheBytes !== undefined) {
        facts.push({
            key: `cache`,
            stretch: `soft`,
            label: t(`agents.liveMetrics.cacheLabel`),
            value: formatBinaryBytes(countedFileCacheBytes),
            hint: { title: t(`agents.liveMetrics.cacheTitle`), rows: row(t(`agents.liveMetrics.inactiveCacheLabel`), inactiveFileCacheBytes) },
        });
    }
    const both = anonymousBytes === undefined || countedFileCacheBytes === undefined ? 0 : held + countedFileCacheBytes;
    return { share: both === 0 ? undefined : held / both, facts };
};

const swapFacts = (t: TypedT, sandbox: SandboxMetrics[`sandbox`]): Fact[] =>
    sandbox.swapBytes === undefined || sandbox.swapBytes === 0
        ? []
        : [
              {
                  key: `swap`,
                  label: t(`agents.liveMetrics.swapLabel`),
                  // Against what swap can hold where the daemon says, since a full swap is what makes it count.
                  value:
                      sandbox.swapLimitBytes === undefined ? formatBinaryBytes(sandbox.swapBytes) : usedOf(sandbox.swapBytes, sandbox.swapLimitBytes),
                  hint: {
                      title: t(`agents.liveMetrics.swapLabel`),
                      note: sandbox.swapFull === true ? t(`agents.liveMetrics.swapFullNote`) : t(`agents.liveMetrics.swapNote`),
                  },
                  warn: sandbox.swapFull === true,
              },
          ];

const memoryGauge = (t: TypedT, sandbox: SandboxMetrics[`sandbox`]): Gauge => {
    const fraction = fractionOf(sandbox.memoryBytes, sandbox.memoryLimitBytes);
    const { share, facts } = memoryStretches(t, sandbox);
    const value = usedOf(sandbox.memoryBytes, sandbox.memoryLimitBytes);
    return {
        key: `memory`,
        label: t(`agents.liveMetrics.memoryLabel`),
        value,
        detail: value,
        percent: percentOf(fraction),
        fraction,
        held: fraction === undefined || share === undefined ? undefined : fraction * share,
        hint: { title: t(`agents.liveMetrics.memoryLabel`), rows: waited(t, sandbox.pressure?.memory), note: t(`agents.liveMetrics.memoryNote`) },
        warn: memoryShort(sandbox),
        notes: [
            ...((sandbox.swapBytes ?? 0) > 0 && sandbox.swapFull === true ? [t(`agents.liveMetrics.swapFull`)] : []),
            ...stalled(t, sandbox.pressure?.memory),
        ],
        facts: [
            ...facts,
            {
                key: `free`,
                stretch: `free`,
                label: t(`agents.liveMetrics.freeLabel`),
                value: formatBinaryBytes(Math.max(0, sandbox.memoryLimitBytes - sandbox.memoryBytes)),
            },
            ...swapFacts(t, sandbox),
        ],
    };
};

// `freeable` is what the last scan of the disk found could go (useDiskEaters.ts), where a caller asked for it.
const diskGauge = (t: TypedT, sandbox: SandboxMetrics[`sandbox`], freeable: number | undefined): Gauge[] => {
    const { diskBytes, diskTotalBytes, pressure } = sandbox;
    if (diskBytes === undefined || diskTotalBytes === undefined) {
        return [];
    }
    const fraction = fractionOf(diskBytes, diskTotalBytes);
    const value = usedOf(diskBytes, diskTotalBytes);
    const soft = freeable === undefined ? undefined : Math.min(diskBytes, freeable);
    return [
        {
            key: `disk`,
            label: t(`agents.liveMetrics.diskLabel`),
            value,
            detail: value,
            percent: percentOf(fraction),
            fraction,
            held: soft === undefined ? undefined : fractionOf(diskBytes - soft, diskTotalBytes),
            hint: { title: t(`agents.liveMetrics.diskLabel`), rows: waited(t, pressure?.io), note: t(`agents.liveMetrics.diskNote`) },
            warn: diskBytes >= NEAR_LIMIT * diskTotalBytes,
            notes: stalled(t, pressure?.io),
            facts: [
                ...(soft === undefined
                    ? []
                    : [
                          {
                              key: `held`,
                              stretch: `held` as const,
                              label: t(`agents.liveMetrics.keptLabel`),
                              value: formatBinaryBytes(diskBytes - soft),
                          },
                          { key: `freeable`, stretch: `soft` as const, label: t(`sandbox.diskMap.freeable`), value: formatBinaryBytes(soft) },
                      ]),
                {
                    key: `free`,
                    stretch: `free` as const,
                    label: t(`agents.liveMetrics.freeLabel`),
                    value: formatBinaryBytes(Math.max(0, diskTotalBytes - diskBytes)),
                },
            ],
        },
    ];
};

// Near a hundred percent, every request to the daemon queues behind whatever it is doing.
export const loopStrained = (daemon: SandboxMetrics[`daemon`]): boolean => (daemon.eventLoopPercent ?? 0) >= NEAR_LIMIT * 100;

// The gauges' own warnings, worst resource first, then the daemon's event loop, which is what makes the editor lag.
const strainsOf = (t: TypedT, { sandbox, daemon }: SandboxMetrics, gauges: readonly Gauge[]): Strain[] => {
    const strained = STRAIN_ORDER.flatMap((key): Strain[] => {
        const gauge = gauges.find((each) => each.key === key);
        if (gauge !== undefined) {
            return gauge.warn || gauge.notes.length > 0 ? [{ key, label: gauge.label, value: gauge.value, notes: gauge.notes }] : [];
        }
        // A sandbox that reports no disk still names the disk its I/O stalls on, without a figure.
        const notes = stalled(t, sandbox.pressure?.io);
        return notes.length === 0 ? [] : [{ key, label: t(`agents.liveMetrics.diskLabel`), value: ``, notes }];
    });
    return loopStrained(daemon)
        ? [
              ...strained,
              {
                  key: `daemon`,
                  label: t(`agents.liveMetrics.daemonLabel`),
                  value: t(`agents.liveMetrics.eventLoopAt`, { percent: formatPercent(daemon.eventLoopPercent ?? 0) }),
                  notes: [],
              },
          ]
        : strained;
};

export function useSandboxReadout(metrics: () => SandboxMetrics, freeable?: () => number | undefined): ComputedRef<SandboxReadout> {
    const t = useT();
    return computed(() => {
        const reading = metrics();
        const gauges = [cpuGauge(t, reading.sandbox), memoryGauge(t, reading.sandbox), ...diskGauge(t, reading.sandbox, freeable?.())];
        return { gauges, strains: strainsOf(t, reading, gauges) };
    });
}
