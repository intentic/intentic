// jsdom: the subject is what a reader sees, the board's line and a card's, in the English the catalog holds.
import "@intentic/testing/dom";
import type { SandboxMetrics } from "@intentic/sandbox-contract/schemas/metrics";
import { formatPercent, setFormatLocale } from "@intentic/ui/format";
import { isTip, type TooltipValue } from "@intentic/ui";
import { IconStub } from "@intentic/ui/testing";
import { type App, type Component, computed, createApp, h, nextTick } from "vue";

const opened = jest.fn((_conversationId: string, _title?: string) => undefined);
// Two of the reading's conversations are on the board, under their titles; the rest are named by their ids.
jest.doMock("../../../models/fleet/useAgents", () => ({
    useAgents: () => ({
        agentById: (id: string) =>
            id === `a1`
                ? { title: `Wire the checkout`, status: `running` }
                : id === `b2`
                  ? { title: `Translate the notes`, status: `running` }
                  : undefined,
    }),
}));
jest.doMock("../../../models/fleet/useAgents-actions", () => ({ openById: opened }));

const { default: SessionMetrics } = await import("./SessionMetrics.vue");
const { default: SandboxMetricsSummary } = await import("./SandboxMetricsSummary.vue");
const { default: SandboxMetricsDetails } = await import("./SandboxMetricsDetails.vue");
const { CARD_METRICS_KEY, cardUsages, LIVE_METRICS_KEY, runCardKey } = await import("../../../models/sandbox/liveMetrics");

const GIB = 2 ** 30;
const MIB = 2 ** 20;

// The daemon's verdict on memory for a person's turn: this much free against the gibibyte it needs.
const room = (freeBytes: number): SandboxMetrics[`sandbox`][`memoryRoom`] => ({
    freeBytes,
    reservedBytes: 0,
    personNeedBytes: GIB,
    stallPercent: 0,
    stallLimitPercent: 20,
});

const reading = (patch: { sandbox?: Partial<SandboxMetrics[`sandbox`]>; daemon?: Partial<SandboxMetrics[`daemon`]> } = {}): SandboxMetrics => ({
    at: 1,
    windowMs: 3_000,
    sandbox: {
        cpuPercent: 23.4,
        cores: 16,
        memoryBytes: 5.5 * GIB,
        memoryLimitBytes: 16 * GIB,
        swapBytes: 0,
        diskBytes: 400 * GIB,
        diskTotalBytes: 1_000 * GIB,
        loadAverage: [1.5, 1.25, 1],
        machineCores: 32,
        processes: 104,
        pressure: { cpu: 0.2, memory: 0, io: 0.1 },
        memoryRoom: room(10 * GIB),
        ...patch.sandbox,
    },
    daemon: { rssBytes: 412 * MIB, heapUsedBytes: 100 * MIB, cpuPercent: 2, eventLoopPercent: 4.5, ...patch.daemon },
    sessions: { a1: { processes: 12, rssBytes: 412 * MIB, cpuPercent: 37.2 }, fresh: { processes: 1, rssBytes: 40 * MIB } },
    roles: {
        toolchain: { processes: 4, rssBytes: 2 * GIB },
        browser: { processes: 20, rssBytes: 1.2 * GIB },
        other: { processes: 3, rssBytes: 0 },
    },
    unattributed: {
        daemon: { processes: 1, rssBytes: 412 * MIB },
        shared: { processes: 0, rssBytes: 0 },
        unstamped: { processes: 0, rssBytes: 0, programs: [] },
    },
    processTotal: { processes: 14, rssBytes: 864 * MIB },
});

// The two lines the session list always ends on, as `reading()` draws them.
const EVERYTHING_ELSE = [`Everything else 412 MiB –`, `All processes 864 MiB –`];

let app: App | undefined;
// Icon and v-tooltip are registered app-wide by installUi; stand-ins keep the whole UI plugin out.
// `grouped` folds a reading's conversations into the cards the board draws them under (`cardOf`, by conversation), as
// the desktop shell's CARD_METRICS_KEY does.
const mount = (
    component: Component,
    props: Record<string, unknown>,
    provided?: SandboxMetrics,
    grouped?: {
        readonly from: SandboxMetrics;
        readonly cardOf: Record<string, string>;
        // The conversation (or run card) that spawned one, as the board knows it.
        readonly spawners?: Record<string, string>;
        readonly runs?: Record<string, { title: string; opens: string | undefined }>;
    },
): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(component, props) });
    app.component(`Icon`, IconStub);
    // What a hover would say, kept on the element so a test can read it: a tip card read top to bottom, the rows it
    // draws (an empty value is dropped) as "label value".
    const tip = (element: HTMLElement, binding: { readonly value: TooltipValue }): void => {
        element.dataset[`tip`] = said(binding.value);
    };
    app.directive(`tooltip`, { mounted: tip, updated: tip });
    if (provided !== undefined) {
        app.provide(
            LIVE_METRICS_KEY,
            computed(() => provided),
        );
    }
    if (grouped !== undefined) {
        app.provide(
            CARD_METRICS_KEY,
            computed(() => ({
                usage: cardUsages(
                    grouped.from.sessions,
                    (id) => grouped.cardOf[id] ?? id,
                    (key) => grouped.spawners?.[key],
                ),
                runs: new Map(Object.entries(grouped.runs ?? {})),
            })),
        );
    }
    app.mount(el);
    return el;
};

const said = (value: TooltipValue): string => {
    if (!isTip(value)) {
        return String(value ?? ``);
    }
    const rows = (value.rows ?? []).filter((row) => String(row.value) !== ``).map((row) => `${row.label} ${row.value}`);
    return [value.title, ...rows, ...(value.note === undefined ? [] : [value.note])].join(` · `);
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    opened.mockClear();
});

// Each figure as the reader meets it: its words, in the order the line or the panel draws them.
const figuresOf = (el: HTMLElement, section?: string): string[] =>
    [...el.querySelectorAll(section === undefined ? `[data-figure]` : `[data-section="${section}"] [data-figure]`)].map((figure) => wordsOf(figure));

// An element's text pieces joined by a space, as they read; the compiled template keeps no whitespace between them.
const wordsOf = (node: Node): string =>
    [...node.childNodes]
        .map((child) => (child.nodeType === Node.TEXT_NODE ? (child.textContent ?? ``) : wordsOf(child)).trim())
        .filter((piece) => piece !== ``)
        .join(` `);

// The panel's plain figures, a term and its reading.
const termsOf = (el: HTMLElement, section = `figures`): string[] =>
    [...el.querySelectorAll(`[data-section="${section}"] dt`)].map(
        (term) => `${term.textContent?.trim()}: ${term.nextElementSibling?.textContent?.trim()}`,
    );

describe("a card's figure", () => {
    // One figure in the card's stats row, memory first since memory is what runs out; the whole reading is its hover.
    it("says what the conversation's processes hold and use, with the whole reading on hover", () => {
        const figure = mount(SessionMetrics, { card: `a1` }, reading()).querySelector<HTMLElement>(`[data-session-metrics]`)!;
        expect(figure.textContent?.trim()).toBe(`0.4 GB/37%`);
        expect(figure.dataset[`tip`]).toBe(`Session usage · CPU 37% · Memory (resident + swap) 412 MiB · Processes 12 · 100% = 1 core`);
        expect(figure.classList.contains(`text-warning`)).toBe(false);
    });

    // The card's figure is a glance: a tenth of a GB and whole percent, the hover keeping the exact reading.
    it("rounds the card's figure to a glance and keeps the precise one for its hover", () => {
        const metrics = { ...reading(), sessions: { a1: { processes: 2, rssBytes: 260 * MIB, cpuPercent: 0.4 } } };
        const figure = mount(SessionMetrics, { card: `a1` }, metrics).querySelector<HTMLElement>(`[data-session-metrics]`)!;
        expect(figure.textContent?.trim()).toBe(`0.3 GB/0%`);
        expect(figure.dataset[`tip`]).toBe(`Session usage · CPU 0.4% · Memory (resident + swap) 260 MiB · Processes 2 · 100% = 1 core`);
    });

    it("leaves CPU out of a first reading rather than guessing it", () => {
        const figure = mount(SessionMetrics, { card: `fresh` }, reading()).querySelector<HTMLElement>(`[data-session-metrics]`)!;
        expect(figure.textContent?.trim()).toBe(`<0.1 GB`);
        expect(figure.dataset[`tip`]?.startsWith(`Session usage · Memory (resident + swap) 40 MiB · Processes 1 · `)).toBe(true);
    });

    // A quarter of a 16 GiB limit is 4 GiB: the boundary itself tints, a byte under it does not.
    it("tints a conversation holding a quarter of the sandbox's memory, and none holding less", () => {
        const holding = (rssBytes: number): boolean => {
            const metrics = { ...reading(), sessions: { a1: { processes: 3, rssBytes, cpuPercent: 80 } } };
            const tinted = mount(SessionMetrics, { card: `a1` }, metrics).querySelector(`[data-session-metrics]`)!.classList.contains(`text-warning`);
            app?.unmount();
            app = undefined;
            document.body.innerHTML = ``;
            return tinted;
        };
        expect([holding(4 * GIB), holding(4 * GIB - 1)]).toEqual([true, false]);
    });

    // The board draws a family as one card, so the card says what the family holds: its subagents' processes too, marked
    // as such, with its own share apart on hover.
    it("counts the subagents under the card, marks the figure, and says the card's own share apart", () => {
        const metrics = {
            ...reading(),
            sessions: { a1: { processes: 2, rssBytes: 300 * MIB, cpuPercent: 1.2 }, c1: { processes: 5, rssBytes: 900 * MIB, cpuPercent: 80 } },
        };
        const figure = mount(SessionMetrics, { card: `a1` }, metrics, { from: metrics, cardOf: { c1: `a1` }, spawners: { c1: `a1` } }).querySelector<HTMLElement>(
            `[data-session-metrics]`,
        )!;
        expect(figure.textContent?.trim()).toBe(`1.2 GB/81%`);
        expect(figure.querySelector(`[data-with-subagents]`)).not.toBeNull();
        expect(figure.dataset[`tip`]).toBe(
            `Session usage · CPU 81% · Memory (resident + swap) 1.2 GiB · Processes 7 · Own 300 MiB · Subagents 1 · 900 MiB · 100% = 1 core`,
        );
        app?.unmount();
        // A card whose own conversation holds nothing still says what its working children hold.
        const idle = { ...reading(), sessions: { c1: { processes: 5, rssBytes: 900 * MIB, cpuPercent: 80 } } };
        expect(mount(SessionMetrics, { card: `a1` }, idle, { from: idle, cardOf: { c1: `a1` } }).textContent?.trim()).toBe(`0.9 GB/80%`);
        app?.unmount();
        expect(mount(SessionMetrics, { card: runCardKey(`r1`) }, idle, { from: idle, cardOf: { c1: runCardKey(`r1`) } }).textContent?.trim()).toBe(
            `0.9 GB/80%`,
        );
    });

    // A subagent standing as a card of its own keeps its figure, and its spawner's card counts it too.
    it("counts a subagent on its own card and on the card that spawned it, and marks only the latter", () => {
        const metrics = {
            ...reading(),
            sessions: { a1: { processes: 2, rssBytes: 300 * MIB, cpuPercent: 1 }, b2: { processes: 6, rssBytes: 1.5 * GIB, swapBytes: 0.5 * GIB, cpuPercent: 90 } },
        };
        const grouped = { from: metrics, cardOf: {}, spawners: { b2: `a1` } };
        const own = mount(SessionMetrics, { card: `b2` }, metrics, grouped).querySelector<HTMLElement>(`[data-session-metrics]`)!;
        expect([own.textContent?.trim(), own.querySelector(`[data-with-subagents]`)]).toEqual([`2.0 GB/90%`, null]);
        app?.unmount();
        const spawner = mount(SessionMetrics, { card: `a1` }, metrics, grouped).querySelector<HTMLElement>(`[data-session-metrics]`)!;
        expect(spawner.textContent?.trim()).toBe(`2.3 GB/91%`);
        expect(spawner.querySelector(`[data-with-subagents]`)).not.toBeNull();
    });

    it("draws nothing for a conversation with nothing running, or on a card the board did not provide a reading to", () => {
        expect(mount(SessionMetrics, { card: `idle` }, reading()).textContent).toBe(``);
        app?.unmount();
        expect(mount(SessionMetrics, { card: `a1` }).textContent).toBe(``);
    });
});

describe("the sandbox segment", () => {
    it("reads the three figures that run out, as short as the line allows, and nothing else while all is well", () => {
        expect(figuresOf(mount(SandboxMetricsSummary, { metrics: reading() }))).toEqual([`CPU 23%`, `Memory 5.5 / 16 GiB`, `Disk 400 / 1,000 GiB`]);
    });

    it("keeps both units when used and total differ, and a dash for a first reading's CPU", () => {
        const el = mount(SandboxMetricsSummary, { metrics: reading({ sandbox: { cpuPercent: undefined, memoryBytes: 900 * MIB } }) });
        expect(figuresOf(el).slice(0, 2)).toEqual([`CPU –`, `Memory 900 MiB / 16 GiB`]);
    });

    it("trades the meters for one line on the resource worst off, every warning about it folded in, and counts the rest", () => {
        const el = mount(SandboxMetricsSummary, {
            metrics: reading({
                sandbox: {
                    memoryBytes: 15 * GIB,
                    memoryRoom: room(GIB / 2),
                    swapBytes: 2 * GIB,
                    swapLimitBytes: 2 * GIB,
                    swapFull: true,
                    pressure: { cpu: 0, memory: 30, io: 0 },
                },
                daemon: { eventLoopPercent: 95 },
            }),
        });
        // Memory short, its swap full and work stalled on it are one problem; the daemon's loop is the one other.
        expect(figuresOf(el)).toEqual([]);
        expect(wordsOf(el.querySelector(`[data-verdict]`)!)).toBe(`Memory 15 / 16 GiB · swap full · 30% stalled +1 1 more near its limit`);
    });

    it("names a resource short only by what waits on it, worst first: the disk before the CPU", () => {
        const el = mount(SandboxMetricsSummary, { metrics: reading({ sandbox: { pressure: { cpu: 12, memory: 0, io: 15 } } }) });
        expect(wordsOf(el.querySelector(`[data-verdict]`)!)).toBe(`Disk 400 / 1,000 GiB · 15% stalled +1 1 more near its limit`);
    });

    it("says the daemon's loop when that is all that is wrong, and keeps the meters while work only queues", () => {
        const daemon = mount(SandboxMetricsSummary, { metrics: reading({ daemon: { eventLoopPercent: 95 } }) });
        expect(wordsOf(daemon.querySelector(`[data-verdict]`)!)).toBe(`Daemon event loop 95%`);
        app?.unmount();
        const queuing = mount(SandboxMetricsSummary, { metrics: reading({ sandbox: { pressure: { cpu: 2, memory: 0, io: 5 } } }) });
        expect(queuing.querySelector(`[data-verdict]`)).toBeNull();
        expect(figuresOf(queuing)).toHaveLength(3);
    });
});

describe("the sandbox panel", () => {
    it("separates measured cache-heavy accounting from process RSS rather than inventing a residual", () => {
        const el = mount(SandboxMetricsDetails, {
            metrics: reading({
                sandbox: {
                    memoryBytes: 8_485_601_280,
                    memoryLimitBytes: 18 * GIB,
                    memoryBreakdown: {
                        anonymousBytes: 3_298_127_872,
                        sharedMemoryBytes: 2 ** 30,
                        countedFileCacheBytes: 3_441_217_536,
                        kernelBytes: 668_442_624,
                        inactiveFileCacheBytes: 722_030_592,
                    },
                },
            }),
        });
        expect(figuresOf(el, `gauges`)[1]).toBe(`Memory 7.9 GiB / 18 GiB`);
        expect(termsOf(el, `memory-accounting`)).toEqual([
            `Anonymous memory: 3.1 GiB`,
            `Shared memory: 1.0 GiB`,
            `Cached file reads (reclaimable): 3.2 GiB`,
            `Kernel memory: 637 MiB`,
            `Idle cached reads (not counted): 689 MiB`,
        ]);
        expect(figuresOf(el, `roles`)).toEqual([`builds and tests 2.0 GiB`, `browsers 1.2 GiB`]);
        expect(el.querySelector(`p`)).toBeNull();
        expect(el.querySelector<HTMLElement>(`[data-section="memory-accounting"]`)!.dataset[`tip`]).toBe(
            `Memory accounting · Measured separately; sum may differ.`,
        );
        expect(el.querySelectorAll<HTMLElement>(`[data-section="gauges"] [data-figure]`)[1]!.dataset[`tip`]).toContain(
            `Counts the daemon, shared memory, file cache and kernel memory. Inactive file cache is excluded; swap counts only when nearly full.`,
        );
        expect(wordsOf(el.querySelector(`[data-section="roles"] h4`)!)).toBe(`Memory by kind`);
        expect(el.querySelector(`[data-section="roles"] h4`)!.closest<HTMLElement>(`[data-tip]`)!.dataset[`tip`]).toBe(
            `Memory by kind · Resident + swap; daemon shown separately. Shared pages count in each process; unmapped cache and kernel memory are excluded. These rows do not add up to sandbox memory.`,
        );
        expect(el.querySelector(`[data-section="sessions"] h4`)!.closest<HTMLElement>(`[data-tip]`)!.dataset[`tip`]).toContain(
            `Each card with all its subagents; every process counted once. CPU: 100% = 1 core.`,
        );
    });

    it("keeps real zero accounting values visible, without inventing unavailable categories", () => {
        const el = mount(SandboxMetricsDetails, {
            metrics: reading({ sandbox: { memoryBreakdown: { anonymousBytes: 0, kernelBytes: 0 } } }),
        });
        expect(termsOf(el, `memory-accounting`)).toEqual([`Anonymous memory: 0 B`, `Kernel memory: 0 B`]);
    });

    it("keeps scope explanations on hover for older daemons without displaying a made-up breakdown", () => {
        const el = mount(SandboxMetricsDetails, { metrics: reading() });
        expect(el.querySelector(`[data-section="memory-accounting"]`)).toBeNull();
        expect(el.querySelector(`p`)).toBeNull();
        expect(el.querySelectorAll<HTMLElement>(`[data-section="gauges"] [data-figure]`)[1]!.dataset[`tip`]).toContain(
            `Counts the daemon, shared memory, file cache and kernel memory. Inactive file cache is excluded; swap counts only when nearly full.`,
        );
        expect(wordsOf(el.querySelector(`[data-section="roles"] h4`)!)).toBe(`Memory by kind`);
        expect(wordsOf(el.querySelector(`[data-section="sessions"] h4`)!)).toBe(`Memory by session`);
    });

    it("names all-core sandbox CPU separately from the daemon's single-core percentage", () => {
        const el = mount(SandboxMetricsDetails, { metrics: reading() });
        expect(el.querySelector<HTMLElement>(`[data-section="gauges"] [data-figure]`)!.dataset[`tip`]).toBe(
            `CPU · All available sandbox cores; 100% means all are busy (last few seconds).`,
        );
        expect(el.querySelector<HTMLElement>(`[data-section="figures"] dt:last-of-type`)!.dataset[`tip`]).toBe(
            `Daemon · Memory (resident + swap) 412 MiB · CPU 2.0% · Event loop 4.5% · Included in sandbox memory, not process groups. CPU: 100% = 1 core.`,
        );
    });

    it("reads capacity against use, and leaves out what is quiet: no swap in use, no pressure worth naming", () => {
        const el = mount(SandboxMetricsDetails, { metrics: reading() });
        expect(figuresOf(el, `gauges`)).toEqual([`CPU 23% of 16 cores`, `Memory 5.5 GiB / 16 GiB`, `Disk 400 GiB / 1,000 GiB`]);
        expect(termsOf(el)).toEqual([`Machine load: 1.5 of 32 cores busy · steady`, `Processes: 104`, `Daemon: 412 MiB · 2.0% CPU · loop 4.5%`]);
        expect(figuresOf(el, `roles`)).toEqual([`builds and tests 2.0 GiB`, `browsers 1.2 GiB`]);
    });

    it("says which way the machine's load is heading, and its cores' worth alone from a daemon that does not send its cores", () => {
        const rising = mount(SandboxMetricsDetails, { metrics: reading({ sandbox: { loadAverage: [6, 3, 2] } }) });
        expect(termsOf(rising)[0]).toBe(`Machine load: 6.0 of 32 cores busy · rising`);
        app?.unmount();
        const older = mount(SandboxMetricsDetails, { metrics: reading({ sandbox: { loadAverage: [0.5, 1, 2.5], machineCores: undefined } }) });
        expect(termsOf(older)[0]).toBe(`Machine load: 0.5 cores busy · easing`);
    });

    it("folds the kinds under 100 MiB past the heaviest few behind one line that sums them, and unfolds them on a click", async () => {
        const el = mount(SandboxMetricsDetails, {
            metrics: {
                ...reading(),
                roles: {
                    toolchain: { processes: 4, rssBytes: 2 * GIB },
                    browser: { processes: 20, rssBytes: 1.2 * GIB },
                    other: { processes: 3, rssBytes: 60 * MIB },
                    git: { processes: 1, rssBytes: 30 * MIB },
                    terminal: { processes: 2, rssBytes: 10 * MIB },
                },
            },
        });
        expect(figuresOf(el, `roles`)).toEqual([`builds and tests 2.0 GiB`, `browsers 1.2 GiB`, `other 60 MiB`]);
        const fold = el.querySelector<HTMLButtonElement>(`[data-small-roles]`)!;
        expect(wordsOf(fold)).toBe(`2 smaller kinds · 40 MiB`);
        expect(fold.getAttribute(`aria-expanded`)).toBe(`false`);
        fold.click();
        await nextTick();
        expect(figuresOf(el, `roles`)).toEqual([`builds and tests 2.0 GiB`, `browsers 1.2 GiB`, `other 60 MiB`, `git 30 MiB`, `terminals 10 MiB`]);
        expect(fold.getAttribute(`aria-expanded`)).toBe(`true`);
    });

    it("folds nothing when only one small kind would go, since hiding a single row saves nothing", () => {
        const el = mount(SandboxMetricsDetails, {
            metrics: {
                ...reading(),
                roles: {
                    toolchain: { processes: 4, rssBytes: 2 * GIB },
                    browser: { processes: 20, rssBytes: 1.2 * GIB },
                    searchEngine: { processes: 1, rssBytes: 800 * MIB },
                    git: { processes: 1, rssBytes: 30 * MIB },
                },
            },
        });
        expect(figuresOf(el, `roles`)).toHaveLength(4);
        expect(el.querySelector(`[data-small-roles]`)).toBeNull();
    });

    it("names the capacity alone on a first reading, and swap and pressure once there is some", () => {
        const el = mount(SandboxMetricsDetails, {
            metrics: reading({ sandbox: { cpuPercent: undefined, swapBytes: 3 * GIB, pressure: { cpu: 2, memory: 12.5, io: 0 } } }),
        });
        expect(figuresOf(el, `gauges`)[0]).toBe(`CPU 16 cores`);
        expect(termsOf(el)).toContain(`Swap: 3.0 GiB`);
        expect(termsOf(el)).toContain(`Pressure: CPU 2.0% · memory 13% · I/O 0.0%`);
    });

    it("names swap against what it can hold where the daemon says", () => {
        const el = mount(SandboxMetricsDetails, {
            metrics: reading({ sandbox: { swapBytes: 9.5 * GIB, swapLimitBytes: 10 * GIB, swapFull: true } }),
        });
        expect(termsOf(el)).toContain(`Swap: 9.5 / 10 GiB`);
    });

    it("lists where the memory went by session, heaviest first, each as its card names it, and opens one on a press", async () => {
        const el = mount(SandboxMetricsDetails, {
            metrics: {
                ...reading(),
                sessions: {
                    fresh: { processes: 1, rssBytes: 40 * MIB },
                    a1: { processes: 12, rssBytes: 412 * MIB, cpuPercent: 37.2 },
                    b2: { processes: 27, rssBytes: 1.3 * GIB, cpuPercent: 179 },
                },
            },
        });
        expect(wordsOf(el.querySelector(`[data-section="sessions"] h4`)!)).toBe(`Memory by session`);
        expect(figuresOf(el, `sessions`)).toEqual([`Translate the notes 1.3 GiB 179%`, `Wire the checkout 412 MiB 37%`, `fresh 40 MiB –`, ...EVERYTHING_ELSE]);
        const rows = [...el.querySelectorAll<HTMLElement>(`[data-section="sessions"] [data-figure]`)];
        expect(rows[0]!.querySelector<HTMLElement>(`button`)!.dataset[`tip`]).toBe(
            `Session usage · CPU 179% · Memory (resident + swap) 1.3 GiB · Processes 27 · 100% = 1 core`,
        );

        rows[1]!.querySelector<HTMLButtonElement>(`button`)!.click();
        await nextTick();
        expect(opened).toHaveBeenCalledWith(`a1`, `Wire the checkout`);
        // One the board carries no card for opens by its id alone, with no title to guess.
        rows[2]!.querySelector<HTMLButtonElement>(`button`)!.click();
        expect(opened).toHaveBeenLastCalledWith(`fresh`, undefined);
    });

    it("lists a family once, under its card, and a run under its name, opening one of its steps", async () => {
        const metrics = {
            ...reading(),
            sessions: {
                a1: { processes: 2, rssBytes: 300 * MIB, cpuPercent: 1 },
                c1: { processes: 5, rssBytes: 900 * MIB, cpuPercent: 80 },
                s1: { processes: 3, rssBytes: 200 * MIB, cpuPercent: 10 },
            },
        };
        const el = mount(SandboxMetricsDetails, { metrics }, undefined, {
            from: metrics,
            cardOf: { c1: `a1`, s1: runCardKey(`r1`) },
            runs: { [runCardKey(`r1`)]: { title: `Nightly review`, opens: `s1` } },
        });
        expect(figuresOf(el, `sessions`)).toEqual([`Wire the checkout 1.2 GiB 81%`, `Nightly review 200 MiB 10%`, ...EVERYTHING_ELSE]);
        [...el.querySelectorAll<HTMLElement>(`[data-section="sessions"] [data-figure] button`)][1]!.click();
        await nextTick();
        expect(opened).toHaveBeenCalledWith(`s1`, undefined);
    });

    // Every process once: the cards no other card counts, what no card counts, and the line they add up to.
    it("lists what no card counts under the cards, naming unstamped programs, and the line every row adds up to", () => {
        const metrics: SandboxMetrics = {
            ...reading(),
            sessions: {
                a1: { processes: 2, rssBytes: 300 * MIB, cpuPercent: 1 },
                c1: { processes: 5, rssBytes: 700 * MIB, swapBytes: 200 * MIB, cpuPercent: 80 },
                b2: { processes: 1, rssBytes: 100 * MIB, cpuPercent: 2 },
            },
            unattributed: {
                daemon: { processes: 1, rssBytes: 412 * MIB, swapBytes: 0, cpuPercent: 2 },
                shared: { processes: 4, rssBytes: 600 * MIB, swapBytes: 0, cpuPercent: 3 },
                unstamped: { processes: 3, rssBytes: 1_000 * MIB, swapBytes: 24 * MIB, cpuPercent: 300, programs: [{ program: `tsgo`, processes: 3, rssBytes: 1_000 * MIB, swapBytes: 24 * MIB }] },
                hidden: { processes: 2, rssBytes: 512 * MIB, swapBytes: 0 },
            },
            processTotal: { processes: 18, rssBytes: 3_624 * MIB, swapBytes: 224 * MIB, cpuPercent: 388 },
        };
        const el = mount(SandboxMetricsDetails, { metrics }, undefined, { from: metrics, cardOf: { c1: `a1` }, spawners: { c1: `a1` } });
        expect(figuresOf(el, `sessions`)).toEqual([`Wire the checkout 1.2 GiB 81%`, `Translate the notes 100 MiB 2.0%`, `Everything else 2.5 GiB 305%`, `All processes 3.8 GiB 388%`]);
        expect(el.querySelectorAll(`[data-section="sessions"] [data-with-subagents]`)).toHaveLength(1);
        expect(el.querySelector<HTMLElement>(`[data-rest] [data-tip]`)!.dataset[`tip`]).toBe(
            `Everything else · Daemon 412 MiB · Shared services 600 MiB · Unstamped 1.0 GiB · tsgo · Others' sessions 512 MiB`,
        );
        expect(el.querySelector<HTMLElement>(`[data-total] [data-tip]`)!.dataset[`tip`]).toBe(
            `All processes · Memory (resident + swap) 3.8 GiB · Processes 18 · Sessions plus everything else. Sandbox memory also counts shared memory, file cache and the kernel.`,
        );
    });

    it("keeps the rest and the total on the panel while no conversation runs", () => {
        const metrics: SandboxMetrics = {
            ...reading(),
            sessions: {},
            unattributed: {
                daemon: { processes: 1, rssBytes: 412 * MIB, swapBytes: 0 },
                shared: { processes: 0, rssBytes: 0, swapBytes: 0 },
                unstamped: { processes: 0, rssBytes: 0, swapBytes: 0, programs: [] },
            },
            processTotal: { processes: 1, rssBytes: 412 * MIB, swapBytes: 0 },
        };
        expect(figuresOf(mount(SandboxMetricsDetails, { metrics }), `sessions`)).toEqual([`Everything else 412 MiB –`, `All processes 412 MiB –`]);
    });

    it("tints a session holding a quarter of the sandbox's memory in the list too", () => {
        const el = mount(SandboxMetricsDetails, {
            metrics: {
                ...reading(),
                sessions: { b2: { processes: 30, rssBytes: 5 * GIB, cpuPercent: 250 }, a1: { processes: 12, rssBytes: 412 * MIB } },
            },
        });
        const values = [...el.querySelectorAll(`[data-section="sessions"] [data-figure]`)].map((row) =>
            row.querySelector(`.text-warning`)?.textContent?.trim(),
        );
        expect(values).toEqual([`5.0 GiB`, undefined]);
    });

    it("folds the sessions past the heaviest five behind one line that sums them, and unfolds them on a click", async () => {
        const sessions = Object.fromEntries(
            Array.from({ length: 7 }, (_, at) => [`s${at + 1}`, { processes: 2, rssBytes: (700 - at * 100) * MIB, cpuPercent: 10 }]),
        );
        const el = mount(SandboxMetricsDetails, { metrics: { ...reading(), sessions } });
        expect(figuresOf(el, `sessions`).map((row) => row.split(` `)[0])).toEqual([`s1`, `s2`, `s3`, `s4`, `s5`, `Everything`, `All`]);
        const fold = el.querySelector<HTMLButtonElement>(`[data-small-sessions]`)!;
        expect(wordsOf(fold)).toBe(`2 more sessions · 300 MiB`);
        fold.click();
        await nextTick();
        expect(figuresOf(el, `sessions`)).toHaveLength(7 + EVERYTHING_ELSE.length);
        expect(fold.getAttribute(`aria-expanded`)).toBe(`true`);
    });

    it("folds nothing when only one session would go", () => {
        const six = Object.fromEntries(Array.from({ length: 6 }, (_, at) => [`s${at + 1}`, { processes: 2, rssBytes: (700 - at * 100) * MIB }]));
        const el = mount(SandboxMetricsDetails, { metrics: { ...reading(), sessions: six } });
        expect(figuresOf(el, `sessions`)).toHaveLength(6 + EVERYTHING_ELSE.length);
        expect(el.querySelector(`[data-small-sessions]`)).toBeNull();
    });

    it("tints only the figures near their limit", () => {
        const el = mount(SandboxMetricsDetails, {
            metrics: reading({
                sandbox: { memoryBytes: 15 * GIB, memoryRoom: room(GIB / 2), pressure: { cpu: 0, memory: 30, io: 0 } },
                daemon: { eventLoopPercent: 95 },
            }),
        });
        const warned = [...el.querySelectorAll(`.text-warning`)].map((value) => value.previousElementSibling?.textContent?.trim());
        expect(warned).toEqual([`Memory`, `Pressure`, `Daemon`]);
    });
});

describe("formatPercent", () => {
    it("writes a decimal only under ten, in the reader's own number format", () => {
        try {
            expect([formatPercent(4.26), formatPercent(37.2), formatPercent(412)]).toEqual([`4.3%`, `37%`, `412%`]);
            setFormatLocale(`de`);
            // German parts the sign from the number with a no-break space and marks the decimal with a comma.
            expect([formatPercent(4.26), formatPercent(37.2)]).toEqual([`4,3 %`, `37 %`]);
        } finally {
            setFormatLocale(`en`);
        }
    });
});
