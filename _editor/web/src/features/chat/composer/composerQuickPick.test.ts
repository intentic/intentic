// The `@` token's setting rows: what an empty token lists, how a word ranks, what a drill shows, what a pick carries.
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { type PickerEntry, READINESS } from "../../../models/conversations/accounts/modelPickerState";
import { DRILLED_ROWS, FLAT_MODEL_ROWS, type QuickPickSources, quickRowGroups } from "./composerQuickPick";

// modelPickerState imports conversation.ts for the live catalogs; stub its side-effects so the import is inert.
jest.doMock("../../../client/sandbox/sandboxClient", () => ({ sandboxRequest: jest.fn() }));
jest.doMock("../../../models/conversations/accounts/useChat-catalog", () => ({ loadProviderModels: jest.fn(async () => {}) }));

const entry = (provider: AgentProvider, value: string, label: string): PickerEntry => ({ key: `${provider}:${value}`, provider, value, label });
const modelsOf = (entries: readonly PickerEntry[], model = `claude-opus-5`): QuickPickSources[`model`] => ({
    entries, provider: `claude`, model, label: `Claude Opus 5`, readiness: () => READINESS.now, older: () => false,
});
const GPT = entry(`codex`, `gpt-5.1`, `GPT 5.1`);
const HOUR = 60 * 60 * 1_000;

// Everything offered, a role picked, running here on Opus at high effort, sent now and held on its branch.
const ALL: QuickPickSources = {
    role: { roles: [{ id: `intentic`, label: `Intentic`, brief: `Product work`, capabilities: [] }, { id: `radarsu`, capabilities: [] }], picked: `intentic` },
    sandbox: { runners: [{ id: `omen` }], boxes: [{ id: `box-2`, name: `Paperwork` }], box: undefined, runner: undefined },
    model: modelsOf([entry(`claude`, `claude-opus-5`, `Claude Opus 5`), entry(`claude`, `claude-sonnet-4-5`, `Claude Sonnet 4.5`), GPT]),
    effort: { options: [`Low`, `High`, `Max`].map((label) => ({ label, value: label.toLowerCase() })), picked: `high` },
    send: {
        picked: undefined, now: 0, choices: [{ key: `hour`, label: `In an hour`, at: HOUR }],
        targets: [{ id: `brave-otter`, title: `Fix the login bug` }],
    },
    land: { lands: false },
};
type Token = Parameters<typeof quickRowGroups>[1];

const quickRows = (sources: QuickPickSources, token: Token) => Object.values(quickRowGroups(sources, token)).flat();
const anywhere = (query: string): Token => ({ kind: undefined, query });
const labels = (sources: QuickPickSources, token: Token): string[] => quickRows(sources, token).map((row) => row.label);
const details = (sources: QuickPickSources): unknown[] => quickRows(sources, anywhere(``)).map((row) => row.detail);
const drills = (sources: QuickPickSources): unknown[] => quickRows(sources, anywhere(``)).map((row) => (row.kind === `drill` ? row.into : row.kind));

it(`summarises every offered kind with its current value, a pick on no list included, and nothing withheld`, () => {
    expect(drills(ALL)).toEqual([`role`, `sandbox`, `model`, `effort`, `send`, `land`]);
    expect(details(ALL)).toEqual([`Intentic`, `Here`, `Claude Opus 5`, `High`, `Now`, `Holds on branch`]);
    expect(details({
        ...ALL,
        role: { roles: [], picked: `deleted` },
        sandbox: { runners: [], boxes: [], box: `unknown-box`, runner: undefined },
        send: { ...ALL.send!, picked: { kind: `after`, conversationId: `gone-fox` } },
    })).toEqual([`deleted`, `Another sandbox`, `Claude Opus 5`, `High`, `another agent`, `Holds on branch`]);

    const withheld: QuickPickSources = { ...ALL, role: undefined, send: undefined, land: undefined };
    expect(drills(withheld)).toEqual([`sandbox`, `model`, `effort`]);
    expect([anywhere(`login`), anywhere(`int`), { kind: `role`, query: `` }, { kind: `send`, query: `` }].flatMap((token) => labels(withheld, token as Token))).toEqual([]);
});

// "hi" opens "High" but only sits inside "this" in "Where this runs" and "This sandbox": those go under the files, as
// does a model its provider cannot run.
it(`leads with what a word names, and trails what merely holds its letters or cannot run`, () => {
    const groups = (sources: QuickPickSources, query: string): string[][] => {
        const { lead, trail } = quickRowGroups(sources, anywhere(query));
        return [lead, trail].map((rows) => rows.map((row) => `${row.kind}:${row.label}`));
    };
    expect(groups(ALL, `hi`)).toEqual([[`effort:High`], [`drill:Where this runs`, `sandbox:This sandbox`]]);
    expect(groups({ ...ALL, model: { ...ALL.model!, readiness: (row) => (row.provider === `codex` ? READINESS.waiting : READINESS.now) } }, `gpt`)).toEqual([[], [`model:GPT 5.1`]]);
    // A word that names the kind puts its summary row first, so Enter drills in.
    expect(labels(ALL, anywhere(`sand`))).toEqual([`Where this runs`, `This sandbox`]);
});

// The case that was reported: models whose names hold "high" listed above the effort named exactly High.
it(`puts an exact name above names that hold the word, a whole word above a word start, and ties to the short lists`, () => {
    const sources: QuickPickSources = {
        ...ALL,
        model: modelsOf([
            entry(`kimi`, `kimi-k2.7-code-highspeed`, `Kimi K2.7 Code HighSpeed`),
            entry(`gemini`, `gemini-4-hydrogen-high`, `Gemini 4 Hydrogen (High)`),
        ]),
        effort: { options: [{ label: `High`, value: `high` }, { label: `X-High`, value: `xhigh` }], picked: `high` },
    };
    expect(labels(sources, anywhere(`high`))).toEqual([`High`, `X-High`, `Gemini 4 Hydrogen (High)`, `Kimi K2.7 Code HighSpeed`]);
});

// Matching ignores separators, as the model list does, and never reads a detail line (a role's brief, a runner's).
it.each<[Token, string[]]>([
    [anywhere(`radar`), [`radarsu`]],
    [anywhere(`sonnet45`), [`Claude Sonnet 4.5`]],
    [anywhere(`login`), [`Fix the login bug`]],
    [anywhere(`product`), []],
    [anywhere(`computer`), []],
    [{ kind: `role`, query: `` }, [`All accounts`, `No accounts`, `Intentic`, `radarsu`]],
    [{ kind: `role`, query: `ac` }, [`All accounts`, `No accounts`]],
    [{ kind: `effort`, query: `h` }, [`High`]],
    [{ kind: `sandbox`, query: `` }, [`This sandbox`, `omen`, `Paperwork`]],
])(`finds %o`, (token, found) => {
    expect(labels(ALL, token)).toEqual(found);
});

it(`caps the models so files stay within reach, and leads a drilled list with the current pick until a word ranks it`, () => {
    const many = Array.from({ length: DRILLED_ROWS + 1 }, (_, index) => entry(`claude`, `claude-m-${index}`, `Claude M${index}`));
    const sources: QuickPickSources = { ...ALL, model: modelsOf(many, `claude-m-7`) };
    expect(quickRows(sources, anywhere(`claude`)).filter((row) => row.kind === `model`)).toHaveLength(FLAT_MODEL_ROWS);
    const drilled = labels(sources, { kind: `model`, query: `` });
    expect(drilled).toHaveLength(DRILLED_ROWS);
    expect(drilled.slice(0, 2)).toEqual([`Claude M7`, `Claude M0`]);
    expect(labels(sources, { kind: `model`, query: `m1` })).toEqual([`Claude M1`, `Claude M10`, `Claude M11`, `Claude M12`]);
});

// All accounts is what no pick means, so it carries none; No accounts is a pick like a card.
it(`carries what each pick needs, the one in force ticked`, () => {
    const drilled = (kind: NonNullable<Token[`kind`]>, sources = ALL) => quickRows(sources, { kind, query: `` });
    expect(drilled(`role`)).toMatchObject([{ id: undefined }, { id: `no-accounts` }, { id: `intentic`, current: true }, { id: `radarsu` }]);
    const placed: QuickPickSources = { ...ALL, sandbox: { ...ALL.sandbox!, box: `box-2` } };
    expect(drilled(`sandbox`, placed)).toMatchObject([
        { box: undefined, runner: undefined, current: false },
        { box: undefined, runner: `omen`, current: false },
        { box: `box-2`, runner: undefined, current: true },
    ]);
    expect(quickRows(ALL, { kind: `model`, query: `gpt` })).toMatchObject([{ entry: GPT, current: false }]);
    expect(drilled(`send`)).toMatchObject([
        { to: `now`, current: true },
        { to: { kind: `at`, at: HOUR }, current: false },
        { to: `custom`, current: false },
        { to: { kind: `after`, conversationId: `brave-otter` }, current: false },
    ]);
    const booked: QuickPickSources = { ...ALL, send: { ...ALL.send!, picked: { kind: `after`, conversationId: `brave-otter` } } };
    expect(drilled(`send`, booked).map((row) => row.kind === `send` && row.current)).toEqual([false, false, false, true]);
    expect(drilled(`land`)).toMatchObject([{ on: true, current: false }, { on: false, current: true }]);
});

it(`lists a superseded version under the newer one`, () => {
    const versions = [entry(`claude`, `claude-opus-5`, `Claude Opus 5`), entry(`claude`, `claude-opus-5-5`, `Claude Opus 5.5`)];
    const sources: QuickPickSources = { ...ALL, model: { ...modelsOf(versions)!, older: (row) => row.value === `claude-opus-5` } };
    expect(labels(sources, { kind: `model`, query: `opus` })).toEqual([`Claude Opus 5.5`, `Claude Opus 5`]);
});
