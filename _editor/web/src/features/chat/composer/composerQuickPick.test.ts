// The `@` token's setting rows, pinned as a table: what an empty token lists, what a word matches, what a drill
// shows, and that a kind the pill row refuses is nowhere.
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import type { PickerEntry } from "../../../models/conversations/accounts/modelPickerState";
import { DRILLED_ROWS, FLAT_MODEL_ROWS, kindMeta, type QuickPickSources, quickRowGroups, quickRows } from "./composerQuickPick";
import { QUICK_KINDS } from "./useMentions";

// modelPickerState imports conversation.ts for the live catalogs; stub its side-effects so the import is inert.
jest.doMock("../../../client/sandbox/sandboxClient", () => ({ sandboxRequest: jest.fn() }));
jest.doMock("../../../models/conversations/accounts/useChat-catalog", () => ({ loadProviderModels: jest.fn(async () => {}) }));

const entry = (provider: AgentProvider, value: string, label: string): PickerEntry => ({ key: `${provider}:${value}`, provider, value, label });
const role = (id: string, extra: Partial<Role> = {}): Role => ({ id, capabilities: [], ...extra });

const MODELS: readonly PickerEntry[] = [
    entry(`claude`, `claude-opus-5`, `Claude Opus 5`),
    entry(`claude`, `claude-sonnet-4-5`, `Claude Sonnet 4.5`),
    entry(`codex`, `gpt-5.1`, `GPT 5.1`),
];

// A fixed noon on the reader's own clock, so the quick times are the same however the suite is run.
const NOON = new Date(2026, 9, 2, 12, 0).getTime();
const HOUR = 60 * 60 * 1_000;
const TOMORROW_NINE = new Date(2026, 9, 3, 9, 0).getTime();

// Everything offered, a role picked, running here on Opus at high effort, sent now and held on its branch.
const ALL: QuickPickSources = {
    role: { roles: [role(`intentic`, { label: `Intentic`, brief: `Product work` }), role(`radarsu`)], picked: `intentic` },
    sandbox: { runners: [{ id: `omen` }], boxes: [{ id: `box-2`, name: `Paperwork` }], box: undefined, runner: undefined },
    model: { entries: MODELS, provider: `claude`, model: `claude-opus-5`, label: `Claude Opus 5`, isReady: () => true },
    effort: {
        options: [
            { label: `Low`, value: `low` },
            { label: `High`, value: `high` },
            { label: `Max`, value: `max` },
        ],
        picked: `high`,
    },
    send: {
        picked: undefined,
        now: NOON,
        choices: [
            { key: `hour`, label: `In an hour`, at: NOON + HOUR },
            { key: `morning`, label: `Tomorrow morning`, at: TOMORROW_NINE },
        ],
        targets: [{ id: `brave-otter`, title: `Fix the login bug` }],
    },
    land: { lands: false },
};

const labels = (sources: QuickPickSources, token: Parameters<typeof quickRows>[1]): string[] => quickRows(sources, token).map((row) => row.label);

it(`lists one summary row per offered kind, in kind order, each carrying the current value`, () => {
    const rows = quickRows(ALL, { kind: undefined, query: `` });
    expect(rows.map((row) => row.kind)).toEqual([`drill`, `drill`, `drill`, `drill`, `drill`, `drill`]);
    expect(rows.map((row) => (row.kind === `drill` ? row.into : undefined))).toEqual([...QUICK_KINDS]);
    expect(rows.map((row) => row.label)).toEqual(QUICK_KINDS.map((kind) => kindMeta()[kind].label));
    expect(rows.map((row) => row.detail)).toEqual([`Intentic`, `Here`, `Claude Opus 5`, `High`, `Now`, `Holds on branch`]);
});

it(`names a pick on no list by its raw id or the model's own name, never an empty value`, () => {
    const gone: QuickPickSources = {
        ...ALL,
        role: { roles: [], picked: `deleted` },
        sandbox: { runners: [], boxes: [], box: `unknown-box`, runner: undefined },
        model: { entries: [], provider: `claude`, model: `claude-opus-9`, label: `Claude Opus 9`, isReady: () => true },
    };
    expect(quickRows(gone, { kind: undefined, query: `` }).map((row) => row.detail)).toEqual([
        `deleted`,
        `Another sandbox`,
        `Claude Opus 9`,
        `High`,
        `Now`,
        `Holds on branch`,
    ]);
    // A booked agent no card names any more is still named, as another agent.
    const lost: QuickPickSources = { ...ALL, send: { ...ALL.send!, picked: { kind: `after`, conversationId: `gone-fox` } } };
    expect(quickRows(lost, { kind: undefined, query: `send` })[0]).toMatchObject({ kind: `drill`, into: `send`, detail: `another agent` });
    expect(
        quickRows({ ...ALL, sandbox: { runners: [], boxes: [], box: undefined, runner: `omen` } }, { kind: undefined, query: `` })[1]?.detail,
    ).toBe(`omen`);
});

it(`offers a kind in neither the summary nor a search once its source is withheld`, () => {
    const noRole: QuickPickSources = { ...ALL, role: undefined };
    expect(quickRows(noRole, { kind: undefined, query: `` }).map((row) => (row.kind === `drill` ? row.into : row.kind))).toEqual([
        `sandbox`,
        `model`,
        `effort`,
        `send`,
        `land`,
    ]);
    // Where nothing can be booked or landing is not the reader's, those two are nowhere either.
    const neither: QuickPickSources = { ...ALL, send: undefined, land: undefined };
    expect(quickRows(neither, { kind: undefined, query: `` }).map((row) => (row.kind === `drill` ? row.into : row.kind))).toEqual([
        `role`,
        `sandbox`,
        `model`,
        `effort`,
    ]);
    expect(quickRows(neither, { kind: `send`, query: `` })).toEqual([]);
    expect(quickRows(neither, { kind: undefined, query: `login` })).toEqual([]);
    expect(quickRows(noRole, { kind: undefined, query: `int` })).toEqual([]);
    expect(quickRows(noRole, { kind: `role`, query: `` })).toEqual([]);
    expect(quickRows({ role: undefined, sandbox: undefined, model: undefined, effort: undefined }, { kind: undefined, query: `` })).toEqual([]);
});

it(`ranks a typed word's matches across every kind by how well each matched, the weak ones last`, () => {
    // "hi" opens "High" but sits inside "this" in "Where this runs" and "This sandbox": the effort leads, and the two
    // coincidences go to `trail`, under the files.
    const groups = quickRowGroups(ALL, { kind: undefined, query: `hi` });
    expect(groups.lead.map((row) => `${row.kind}:${row.label}`)).toEqual([`effort:High`]);
    expect(groups.trail.map((row) => `${row.kind}:${row.label}`)).toEqual([`drill:Where this runs`, `sandbox:This sandbox`]);
    expect(quickRows(ALL, { kind: undefined, query: `hi` }).map((row) => (row.kind === `drill` ? undefined : row.current))).toEqual([
        true,
        undefined,
        true,
    ]);
});

// The case that was reported: models whose names hold "high" listed above the effort named exactly High.
it(`puts an exact name above models that hold the word, a whole word above a word start, and ties to the short lists`, () => {
    const sources: QuickPickSources = {
        ...ALL,
        model: {
            entries: [
                entry(`kimi`, `kimi-k2.7-code-highspeed`, `Kimi K2.7 Code HighSpeed`),
                entry(`gemini`, `gemini-4-hydrogen-high`, `Gemini 4 Hydrogen (High)`),
            ],
            provider: `claude`,
            model: `claude-opus-5`,
            label: `Claude Opus 5`,
            isReady: () => true,
        },
        effort: {
            options: [
                { label: `High`, value: `high` },
                { label: `X-High`, value: `xhigh` },
            ],
            picked: `high`,
        },
    };
    expect(labels(sources, { kind: undefined, query: `high` })).toEqual([`High`, `X-High`, `Gemini 4 Hydrogen (High)`, `Kimi K2.7 Code HighSpeed`]);
});

it(`sinks a model its provider cannot run under the files, whatever it matched`, () => {
    const sources: QuickPickSources = { ...ALL, model: { ...ALL.model!, isReady: (provider) => provider !== `codex` } };
    expect(quickRowGroups(sources, { kind: undefined, query: `gpt` })).toMatchObject({ lead: [], trail: [{ label: `GPT 5.1` }] });
});

it(`orders a drilled list best match first, the list's own order breaking ties`, () => {
    expect(labels(ALL, { kind: `effort`, query: `h` })).toEqual([`High`]);
    expect(labels(ALL, { kind: `role`, query: `ac` })).toEqual([`All accounts`, `No accounts`]);
    expect(labels(ALL, { kind: `role`, query: `no` })).toEqual([`No accounts`]);
});

it(`matches names and ids the way the model list does (separators ignored), never a detail line`, () => {
    expect(labels(ALL, { kind: undefined, query: `radar` })).toEqual([`radarsu`]);
    expect(labels(ALL, { kind: undefined, query: `sonnet45` })).toEqual([`Claude Sonnet 4.5`]);
    // The role's brief says "Product work"; the runner row's detail says "Runner on your computer".
    expect(labels(ALL, { kind: undefined, query: `product` })).toEqual([]);
    expect(labels(ALL, { kind: undefined, query: `computer` })).toEqual([]);
});

it(`puts the kind's summary row first when the word names the kind, so Enter drills in`, () => {
    const rows = quickRows(ALL, { kind: undefined, query: `sand` });
    expect(rows[0]).toMatchObject({ kind: `drill`, into: `sandbox`, label: `Where this runs`, detail: `Here` });
    // "sand" is also in "This sandbox".
    expect(rows.slice(1).map((row) => row.label)).toEqual([`This sandbox`]);
    expect(quickRows(ALL, { kind: undefined, query: `acts` })[0]).toMatchObject({ kind: `drill`, into: `role` });
    expect(quickRows(ALL, { kind: undefined, query: `where` })[0]).toMatchObject({ kind: `drill`, into: `sandbox` });
});

it(`caps models in a flat search at the boundary, so files below stay within reach`, () => {
    const many = Array.from({ length: FLAT_MODEL_ROWS + 1 }, (_, index) => entry(`claude`, `claude-m-${index}`, `Claude M${index}`));
    const sources: QuickPickSources = {
        ...ALL,
        model: { entries: many, provider: `claude`, model: `claude-m-0`, label: `Claude M 0`, isReady: () => true },
    };
    expect(quickRows(sources, { kind: undefined, query: `claude` }).filter((row) => row.kind === `model`)).toHaveLength(FLAT_MODEL_ROWS);
    expect(quickRows(sources, { kind: `model`, query: `claude` })).toHaveLength(FLAT_MODEL_ROWS + 1);
});

it(`drills into one kind alone, caps its list at the boundary, and leads with the current pick`, () => {
    const many = Array.from({ length: DRILLED_ROWS + 1 }, (_, index) => entry(`claude`, `claude-m-${index}`, `Claude M${index}`));
    const sources: QuickPickSources = {
        ...ALL,
        model: { entries: many, provider: `claude`, model: `claude-m-7`, label: `Claude M 7`, isReady: () => true },
    };
    const rows = quickRows(sources, { kind: `model`, query: `` });
    expect(rows).toHaveLength(DRILLED_ROWS);
    expect(rows.every((row) => row.kind === `model`)).toBe(true);
    expect(rows[0]).toMatchObject({ label: `Claude M7`, current: true });
    expect(rows[1]).toMatchObject({ label: `Claude M0`, current: false });
    // A typed word keeps the list's own ranking: the current pick earns no lead over a better match.
    expect(labels(sources, { kind: `model`, query: `m1` })).toEqual([`Claude M1`, `Claude M10`, `Claude M11`, `Claude M12`]);
});

it(`drills the other three kinds to their whole lists, the built-in roles and This sandbox first`, () => {
    expect(labels(ALL, { kind: `role`, query: `` })).toEqual([`All accounts`, `No accounts`, `Intentic`, `radarsu`]);
    expect(labels(ALL, { kind: `sandbox`, query: `` })).toEqual([`This sandbox`, `omen`, `Paperwork`]);
    expect(labels(ALL, { kind: `effort`, query: `` })).toEqual([`Low`, `High`, `Max`]);
    expect(labels(ALL, { kind: `effort`, query: `ma` })).toEqual([`Max`]);
});

it(`carries what a pick needs: the role id, both placement axes, the model entry, the effort value`, () => {
    // All accounts is what no pick means, so it carries none; No accounts is a pick like a card.
    expect(quickRows(ALL, { kind: `role`, query: `` })).toMatchObject([{ id: undefined }, { id: `no-accounts` }, { id: `intentic` }, { id: `radarsu` }]);
    expect(quickRows(ALL, { kind: `sandbox`, query: `` })).toMatchObject([
        { box: undefined, runner: undefined, current: true },
        { box: undefined, runner: `omen`, current: false },
        { box: `box-2`, runner: undefined, current: false },
    ]);
    expect(quickRows(ALL, { kind: `model`, query: `gpt` })).toMatchObject([{ entry: MODELS[2], detail: `Codex`, current: false }]);
    expect(quickRows(ALL, { kind: `effort`, query: `high` })).toMatchObject([{ value: `high`, current: true }]);
});

it(`marks the placed box or runner current, not This sandbox`, () => {
    const placed: QuickPickSources = { ...ALL, sandbox: { ...ALL.sandbox!, box: `box-2` } };
    expect(quickRows(placed, { kind: `sandbox`, query: `` }).map((row) => row.kind === `sandbox` && row.current)).toEqual([false, false, true]);
});

// When the message goes is one more setting at the `@`: now, a quick time, a time of the reader's own (which opens the
// panel, since no token holds a date), or after another agent's work lands.
it(`drills the send kind to now, the quick times, a time of one's own, then the agents to wait for`, () => {
    const rows = quickRows(ALL, { kind: `send`, query: `` });
    expect(rows.map((row) => row.label)).toEqual([`Now`, `In an hour`, `Tomorrow morning`, `Another day or time…`, `Fix the login bug`]);
    expect(rows.map((row) => (row.kind === `send` ? row.to : undefined))).toEqual([
        `now`,
        { kind: `at`, at: NOON + HOUR },
        { kind: `at`, at: TOMORROW_NINE },
        `custom`,
        { kind: `after`, conversationId: `brave-otter` },
    ]);
    expect(rows.map((row) => (row.kind === `send` ? row.current : undefined))).toEqual([true, false, false, false, false]);
    expect(rows[4]).toMatchObject({ detail: `After it lands` });
});

it(`ticks the booked time or agent, and finds an agent to wait for by a word typed at the @`, () => {
    const booked: QuickPickSources = { ...ALL, send: { ...ALL.send!, picked: { kind: `after`, conversationId: `brave-otter` } } };
    expect(quickRows(booked, { kind: `send`, query: `` }).map((row) => (row.kind === `send` ? row.current : undefined))).toEqual([
        false,
        false,
        false,
        false,
        true,
    ]);
    expect(quickRows(booked, { kind: undefined, query: `send` })[0]).toMatchObject({ kind: `drill`, into: `send`, detail: `Fix the login bug` });
    const rows = quickRows(ALL, { kind: undefined, query: `login` });
    expect(rows.map((row) => `${row.kind}:${row.label}`)).toEqual([`send:Fix the login bug`]);
});

it(`drills landing to its two answers, the one in force ticked`, () => {
    expect(quickRows(ALL, { kind: `land`, query: `` })).toMatchObject([
        { kind: `land`, on: true, label: `Lands by itself`, current: false },
        { kind: `land`, on: false, label: `Holds on branch`, current: true },
    ]);
    const landing: QuickPickSources = { ...ALL, land: { lands: true } };
    expect(quickRows(landing, { kind: undefined, query: `land` })[0]).toMatchObject({ kind: `drill`, into: `land`, detail: `Lands by itself` });
});

// Opus 5 and Opus 5.5 read alike in a four-row list; the older one says so beside its provider and sits second.
it(`tags a superseded version and lists it under the newer one`, () => {
    const sources: QuickPickSources = {
        ...ALL,
        model: {
            entries: [entry(`claude`, `claude-opus-5`, `Claude Opus 5`), entry(`claude`, `claude-opus-5-5`, `Claude Opus 5.5`)],
            provider: `claude`,
            model: `claude-opus-5-5`,
            label: `Claude Opus 5.5`,
            isReady: () => true,
            older: (row) => row.value === `claude-opus-5`,
        },
    };
    const rows = quickRows(sources, { kind: `model`, query: `opus` });
    expect(rows.map((row) => [row.label, row.detail])).toEqual([
        [`Claude Opus 5.5`, `Claude Code`],
        [`Claude Opus 5`, `Claude Code · older`],
    ]);
});
