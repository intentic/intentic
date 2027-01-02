import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import {
    customEntryFor,
    drawnCredential,
    familyGroups,
    filterEntries,
    foldUnconnected,
    pickerEntries,
    lanesOf,
    lineBlocks,
    lineEntries,
    type PickerEntry,
    pickerBlocks,
    offeredProviders,
    pickerSections,
    READINESS,
    readyFirst,
} from "./modelPickerState";
import { endpointProviders, LOCAL_MODELS_GROUP, providerModels } from "../../providers/providerCatalog";
import { providerAccounts, translatorAccounts } from "../../providers/providerAccounts";

// The custom-model escape hatch: the one path that lets a user name a model no catalog has published yet, reachable
// during the window before catalogs adopt it.

// modelPicker imports conversation.ts for the live catalogs; stub its side-effects so the import is inert.
jest.doMock("../../../client/sandbox/sandboxClient", () => ({ sandboxRequest: jest.fn() }));
jest.doMock("./useChat-catalog", () => ({ loadProviderModels: jest.fn(async () => {}) }));

const entry = (provider: AgentProvider, value: string, label: string): PickerEntry => ({ key: `${provider}:${value}`, provider, value, label });

const CATALOG: readonly PickerEntry[] = [
    entry(`claude`, `opus`, `Opus`),
    entry(`claude`, `claude-opus-5`, `Claude Opus 5`),
    entry(`codex`, `gpt-5.1`, `GPT 5.1`),
];

test("offers a typed id no catalog row covers, so a model that already serves turns is reachable", () => {
    // Tier aliases lag a release and REST entries roll out slowly; the CLI accepts any string, so must the picker.
    expect(customEntryFor(CATALOG, `claude-opus-6`, `claude`)).toEqual({
        key: `claude:claude-opus-6`,
        provider: `claude`,
        value: `claude-opus-6`,
        label: `claude-opus-6`,
        description: `use as custom model id`,
    });
});

test("stays silent for a bare search word, so browsing never grows a junk row per keystroke", () => {
    // Typing "fast" to find Grok 4 Fast must not also offer a model named `fast`; real ids are hyphenated.
    expect(customEntryFor(CATALOG, `fast`, `claude`)).toBeUndefined();
    expect(customEntryFor(CATALOG, `opus`, `codex`)).toBeUndefined();
});

// Family-major browsing: a release-timeline catalog would open the picker on five straight Opus versions, burying
// Haiku; a group must open at one row per family.

// Claude's account catalog in its own newest-first order.
const CLAUDE: readonly PickerEntry[] = [
    entry(`claude`, `claude-opus-5`, `Claude Opus 5`),
    entry(`claude`, `claude-sonnet-5`, `Claude Sonnet 5`),
    entry(`claude`, `claude-fable-5`, `Claude Fable 5`),
    entry(`claude`, `claude-opus-4-8`, `Claude Opus 4.8`),
    entry(`claude`, `claude-opus-4-7`, `Claude Opus 4.7`),
    entry(`claude`, `claude-sonnet-4-6`, `Claude Sonnet 4.6`),
    entry(`claude`, `claude-haiku-4-5-20251001`, `Claude Haiku 4.5`),
];

test("groups versions into families by id, so a date suffix or a point release never splits a tier", () => {
    expect(familyGroups(CLAUDE).map((group) => [group.key, group.latest.value, group.older.map((older) => older.value)])).toEqual([
        [`claude-opus`, `claude-opus-5`, [`claude-opus-4-8`, `claude-opus-4-7`]],
        [`claude-fable`, `claude-fable-5`, []],
        [`claude-sonnet`, `claude-sonnet-5`, [`claude-sonnet-4-6`]],
        [`claude-haiku`, `claude-haiku-4-5-20251001`, []],
    ]);
});

test("leads with a family no tier rank names, so a brand-new flagship is never buried by its own novelty", () => {
    // An unrecognized family sits on the frontier rung, where its newer release leads the recognized lines.
    const groups = familyGroups([entry(`claude`, `claude-mythos-6`, `Claude Mythos 6`), ...CLAUDE]);

    expect(groups[0]?.key).toBe(`claude-mythos`);
});

test("leads Kimi's catalog with K3.2 Flash ahead of K3.1 Pro and the older ids that carry no tier word", () => {
    const groups = familyGroups([
        entry(`kimi`, `kimi-k2.6`, `Kimi K2.6`),
        entry(`kimi`, `kimi-k3`, `Kimi K3`),
        entry(`kimi`, `kimi-k3-256k`, `Kimi K3 256K`),
        entry(`kimi`, `kimi-k2.8-code-preview`, `Kimi K2.8 Code Preview`),
        entry(`kimi`, `kimi-k2.7-code-highspeed`, `Kimi K2.7 Code HighSpeed`),
        entry(`kimi`, `kimi-k2-thinking`, `Kimi K2 Thinking`),
        entry(`kimi`, `kimi-k3.1-pro`, `Kimi K3.1 Pro`),
        entry(`kimi`, `kimi-k3.1-pro-highspeed`, `Kimi K3.1 Pro Highspeed`),
        entry(`kimi`, `kimi-k3.2-flash`, `Kimi K3.2 Flash`),
    ]);

    expect(groups.slice(0, 3).map((group) => group.latest.value)).toEqual([`kimi-k3.2-flash`, `kimi-k3.1-pro`, `kimi-k3.1-pro-highspeed`]);
});

test("breaks a tier tie by release, so the family that shipped last leads the ones that share its rank", () => {
    const groups = familyGroups([entry(`claude`, `claude-fable-6`, `Claude Fable 6`), ...CLAUDE]);

    expect(groups.map((group) => group.key)).toEqual([`claude-fable`, `claude-opus`, `claude-sonnet`, `claude-haiku`]);
});

test("keeps catalog order between families that tie on BOTH, since Anthropic's catalog is itself a ranking", () => {
    // Same tier, same version: nothing derived can separate them, so catalog order stands here.
    const opus = entry(`claude`, `claude-opus-5`, `Claude Opus 5`);
    const fable = entry(`claude`, `claude-fable-5`, `Claude Fable 5`);

    expect(familyGroups([opus, fable]).map((group) => group.key)).toEqual([`claude-opus`, `claude-fable`]);
    expect(familyGroups([fable, opus]).map((group) => group.key)).toEqual([`claude-fable`, `claude-opus`]);
});

// Other providers (Codex, Gemini, Kimi, Grok) arrive from /v1/models in registry order (alphabetical), unlike
// Anthropic's newest-first; ranking and family membership are derived from the id instead.

// Codex exactly as the endpoint hands it over: alphabetical, i.e. meaningless.
const CODEX: readonly PickerEntry[] = [
    entry(`codex`, `gpt-5.1-codex`, `GPT 5.1 Codex`),
    entry(`codex`, `gpt-5.4-mini`, `GPT 5.4 Mini`),
    entry(`codex`, `gpt-5.5`, `GPT 5.5`),
    entry(`codex`, `gpt-5.6-luna`, `GPT 5.6 Luna`),
    entry(`codex`, `gpt-5.6-sol`, `GPT 5.6 Sol`),
    entry(`codex`, `gpt-5.6-terra`, `GPT 5.6 Terra`),
];

test("opens a registry-ordered group with Sol first and the remaining Codex tiers strongest-first", () => {
    expect(pickerBlocks(familyGroups(CODEX), undefined, false)[0]?.entries.map((row) => row.label)).toEqual([
        `GPT 5.6 Sol`,
        `GPT 5.6 Terra`,
        `GPT 5.6 Luna`,
        `GPT 5.5`,
        `GPT 5.1 Codex`,
        `GPT 5.4 Mini`,
    ]);
});

test("shows a family's NEWEST version collapsed, not whichever version the endpoint listed first", () => {
    // Alphabetically gpt-5.1 leads the family; the collapsed row must still show the newest, gpt-5.6.
    const gpt = [entry(`codex`, `gpt-5.1`, `GPT 5.1`), entry(`codex`, `gpt-5.6`, `GPT 5.6`)];

    expect(familyGroups(gpt)[0]).toMatchObject({ latest: gpt[1], older: [gpt[0]] });
});

test("ranks each vendor's own tier words, so no provider is left in registry order", () => {
    const gemini = [
        entry(`gemini`, `gemini-3-flash`, `Gemini 3 Flash`),
        entry(`gemini`, `gemini-3-flash-lite`, `Gemini 3 Flash Lite`),
        entry(`gemini`, `gemini-3-pro`, `Gemini 3 Pro`),
    ];
    const grok = [entry(`grok`, `grok-3`, `Grok 3`), entry(`grok`, `grok-4-fast`, `Grok 4 Fast`), entry(`grok`, `grok-4`, `Grok 4`)];

    expect(familyGroups(gemini).map((group) => group.latest.label)).toEqual([`Gemini 3 Pro`, `Gemini 3 Flash`, `Gemini 3 Flash Lite`]);
    expect(familyGroups(grok).map((group) => group.latest.label)).toEqual([`Grok 4`, `Grok 4 Fast`]);
});

test("keeps the selected model visible when it is an older version the latest band drops", () => {
    // Otherwise a user pinned to an older version opens the picker with no checkmark anywhere in it.
    const [band] = pickerBlocks(familyGroups(CLAUDE), `claude-opus-4-7`, false);

    expect(band?.entries.at(-1)?.value).toBe(`claude-opus-4-7`);
});

test("expands into per-family blocks, because the intent is 'Opus, an older one': never 'row 11'", () => {
    expect(pickerBlocks(familyGroups(CLAUDE), undefined, true).map((block) => [block.label, block.entries.map((row) => row.value)])).toEqual([
        [undefined, [`claude-opus-5`, `claude-fable-5`, `claude-sonnet-5`, `claude-haiku-4-5-20251001`]],
        [`Claude Opus`, [`claude-opus-4-8`, `claude-opus-4-7`]],
        [`Claude Sonnet`, [`claude-sonnet-4-6`]],
    ]);
});

// Access order: every catalog is non-empty whether connected or not (the daemon serves a seed floor), so readiness must
// be the top-level ordering rule, outranking everything else.

const MIXED: readonly PickerEntry[] = [
    entry(`claude`, `claude-opus-5`, `Claude Opus 5`),
    entry(`codex`, `gpt-5.6`, `GPT 5.6`),
    entry(`kimi`, `kimi-k3`, `Kimi K3`),
    entry(`gemini`, `gemini-pro-agent`, `Gemini 3.1 Pro (High)`),
];
const readyOnly =
    (...connected: AgentProvider[]) =>
    (provider: AgentProvider) =>
        connected.includes(provider);
// How every list is ordered: connected or not, and of the connected ones, the models whose allowance is spent.
const standing =
    (isReady: (provider: AgentProvider) => boolean, ...spent: string[]) =>
    (row: PickerEntry) =>
        !isReady(row.provider) ? READINESS.refused : spent.includes(row.value) ? READINESS.waiting : READINESS.now;
const sectionsOf = (rows: readonly PickerEntry[], active: AgentProvider, isReady: (provider: AgentProvider) => boolean, ...spent: string[]) =>
    pickerSections(rows, active, undefined, isReady, standing(isReady, ...spent));
const found = (rows: readonly PickerEntry[], query: string, isReady: (provider: AgentProvider) => boolean, ...spent: string[]) =>
    filterEntries(rows, query, undefined, standing(isReady, ...spent), () => false);

test("seats connected providers above the ones that still need a credential", () => {
    // PROVIDERS order alone put Kimi (with no Kimi Code subscription) above a connected Gemini purely by position.
    const sections = sectionsOf(MIXED, `claude`, readyOnly(`claude`, `gemini`));

    expect(sections.slice(0, 3).map((section) => section.key)).toEqual([`claude`, `gemini`, `codex`]);
});

describe("folding the providers nothing here can run yet", () => {
    const keys = (sections: readonly { key: string }[]): readonly string[] => sections.map((section) => section.key);

    test("keeps the ready lanes open and folds every locked one, in the order they would have been listed", () => {
        const { shown, folded } = foldUnconnected(sectionsOf(MIXED, `claude`, readyOnly(`claude`)), `claude`, readyOnly(`claude`));

        expect(keys(shown)).toEqual([`claude`]);
        expect(keys(folded)).toEqual([`codex`, `grok`, `kimi`, `gemini`, `cursor`, `devin`, `meta`, `zai`]);
    });

    test("never folds the lane the conversation is on, even locked", () => {
        const { shown } = foldUnconnected(sectionsOf(MIXED, `kimi`, readyOnly(`claude`)), `kimi`, readyOnly(`claude`));

        // After the lane that runs, as anything that cannot run is.
        expect(keys(shown)).toEqual([`claude`, `kimi`]);
    });

    // Nothing connected: the locked lanes are the only way on, so nothing hides them.
    test("folds nothing while nothing can run", () => {
        const sections = sectionsOf(MIXED, `codex`, readyOnly());

        expect(foldUnconnected(sections, `codex`, readyOnly())).toEqual({ shown: sections, folded: [] });
    });
});

// Google meters its Claude, Neon and Flash apart: its lane opened on every spent model, above the ones that ran.
describe("a model whose allowance is spent", () => {
    const connected = readyOnly(`claude`, `codex`, `gemini`);

    test("follows the ones that run, each side of it keeping the vendor's line-up", () => {
        const google = [entry(`gemini`, `claude-opus-5-5`, `Opus 5.5`), entry(`gemini`, `gemini-4-neon`, `Gemini 4 Neon`), entry(`gemini`, `gemini-helium`, `Gemini Helium`), entry(`gemini`, `gemini-3.8-flash`, `Gemini 3.8 Flash`)];
        const [band] = pickerBlocks(familyGroups(google), undefined, false);

        expect(readyFirst(band!.entries, standing(connected, `claude-opus-5-5`, `gemini-4-neon`)).map((row) => row.label)).toEqual([
            `Gemini Helium`,
            `Gemini 3.8 Flash`,
            `Opus 5.5`,
            `Gemini 4 Neon`,
        ]);
    });

    test("takes its lane under the ones that run once nothing in it does, the conversation's own included", () => {
        const order = (...spent: string[]) => sectionsOf(MIXED, `claude`, connected, ...spent).slice(0, 4).map((section) => section.key);

        expect(order()).toEqual([`claude`, `codex`, `gemini`, `grok`]);
        expect(order(`claude-opus-5`)).toEqual([`codex`, `gemini`, `claude`, `grok`]);
        // Another row of it still runs, so the lane stays where it was.
        const wider = [...MIXED, entry(`claude`, `claude-haiku-5`, `Claude Haiku 5`)];
        expect(sectionsOf(wider, `claude`, connected, `claude-opus-5`)[0]?.key).toBe(`claude`);
    });

    test("is found under a match that runs, and above one nothing here can run", () => {
        expect(found(MIXED, `5`, readyOnly(`codex`)).map((row) => row.provider)).toEqual([`codex`, `claude`]);
        expect(found(MIXED, `5`, connected, `claude-opus-5`).map((row) => row.provider)).toEqual([`codex`, `claude`]);
        expect(found(MIXED, `5`, readyOnly(`codex`), `gpt-5.6`).map((row) => row.provider)).toEqual([`codex`, `claude`]);
    });
});

test("keeps a connected provider's lane in place while its catalog has no row yet", () => {
    const sections = sectionsOf(MIXED.filter((row) => row.provider !== `claude`), `claude`, readyOnly(`claude`, `codex`));

    expect(sections.slice(0, 2).map((section) => [section.key, section.total])).toEqual([[`claude`, 0], [`codex`, 1]]);
});

// The local lane: every locally-run card is folded into one lane, in both the rail (one chip) and the list (one group),
// rather than one identical-looking chip per card.

const withCards = (...cards: { id: string; label: string; kind: "endpoint" | "localmodel" }[]): void => {
    endpointProviders.value = cards;
};

afterEach(() => {
    endpointProviders.value = [];
});

test("folds every locally-run card into one lane, so the rail draws one chip and the list one group", () => {
    withCards({ id: `endpoint/ollama-a`, label: `Ollama A`, kind: `localmodel` }, { id: `endpoint/ollama-b`, label: `Ollama B`, kind: `localmodel` });

    expect(lanesOf([`claude`, `endpoint/ollama-a`, `endpoint/ollama-b`])).toEqual([
        { key: `claude`, label: providerLabel(`claude`), providers: [`claude`] },
        { key: LOCAL_MODELS_GROUP, label: `Local models`, providers: [`endpoint/ollama-a`, `endpoint/ollama-b`] },
    ]);
});

test("keeps each card's families apart, so one machine's model never hides behind another's disclosure", () => {
    // qwen3-8 and qwen3-32 share a family id; folding must not file one machine under another's version.
    withCards({ id: `endpoint/ollama-a`, label: `Ollama A`, kind: `localmodel` }, { id: `endpoint/ollama-b`, label: `Ollama B`, kind: `localmodel` });
    const twins = [entry(`endpoint/ollama-a`, `qwen3-8`, `qwen3-8`), entry(`endpoint/ollama-b`, `qwen3-32`, `qwen3-32`)];

    const [local] = sectionsOf(twins, `endpoint/ollama-a`, readyOnly());

    expect(pickerBlocks(local!.groups, undefined, false)[0]?.entries.map((row) => row.value)).toEqual([`qwen3-8`, `qwen3-32`]);
});

/* THE AUTO ROW: a mode in the list's grammar, which must never leave the picker as a provider. */

// "opus" finds Opus 5 and Opus 5.5 alike and Enter takes the first row; a catalog listed oldest-first (Cursor's, any
// registry order) put the superseded version there. An older row sinks below every equal hit, and only below those.
test("sinks a version its family superseded below the equal hits, never below a better one", () => {
    const rows = [entry(`cursor`, `claude-opus-5`, `Claude Opus 5`), entry(`cursor`, `claude-opus-5-5`, `Claude Opus 5.5`)];
    const older = (row: PickerEntry): boolean => row.value === `claude-opus-5`;

    expect(found(rows, `opus`, readyOnly(`cursor`)).map((row) => row.value)).toEqual([`claude-opus-5`, `claude-opus-5-5`]);
    expect(filterEntries(rows, `opus`, undefined, standing(readyOnly(`cursor`)), older).map((row) => row.value)).toEqual([`claude-opus-5-5`, `claude-opus-5`]);
    // Runnable still outranks it: an older row that can run leads a newer one that cannot.
    const mixed = [entry(`claude`, `claude-opus-5`, `Claude Opus 5`), entry(`cursor`, `claude-opus-5-5`, `Claude Opus 5.5`)];
    expect(filterEntries(mixed, `opus`, undefined, standing(readyOnly(`claude`)), older).map((row) => row.provider)).toEqual([`claude`, `cursor`]);
});

// A vendor's API key is filed under the sign-in it is the alternative to (the owner, 2026-11-05): its lane is that
// provider's, and the lane draws one credential's catalog, the others being picked in the footer as accounts are.
describe("a vendor's API key under its sign-in", () => {
    const KEY = `endpoint/anthropic`;
    beforeEach(() => {
        endpointProviders.value = [
            { id: KEY, label: `anthropic`, kind: `endpoint`, beside: `claude` },
            { id: `endpoint/openrouter`, label: `openrouter`, kind: `endpoint` },
        ];
    });
    const KEYED: readonly PickerEntry[] = [
        entry(`claude`, `claude-opus-5`, `Claude Opus 5`),
        entry(KEY, `claude-opus-5-20260201`, `Claude Opus 5`),
        entry(`endpoint/openrouter`, `gpt-oss-120b`, `gpt-oss-120b`),
    ];

    test("draws the conversation's own credential, else the one that can run, the sign-in before the key", () => {
        // On the key: its catalog, which is what the key serves.
        expect(drawnCredential(`claude`, KEY, readyOnly(`claude`, KEY))).toBe(KEY);
        // Elsewhere with both connected: the sign-in, the key one press away in the footer.
        expect(drawnCredential(KEY, `codex`, readyOnly(`claude`, KEY))).toBe(`claude`);
        // On a Claude with nothing signed in, beside a key that runs: the key, rather than a lane of locked rows.
        expect(drawnCredential(`claude`, `claude`, readyOnly(KEY))).toBe(KEY);
        // Nothing of either runs: the conversation's own, as any provider's lane would be.
        expect(drawnCredential(KEY, KEY, readyOnly())).toBe(KEY);
        expect(offeredProviders(`codex`, readyOnly(`claude`, KEY))).not.toContain(KEY);
        expect(offeredProviders(KEY, readyOnly(`claude`, KEY))).not.toContain(`claude`);
        // Seated where the sign-in sits, so the provider's chip keeps its place whichever of the two is picked.
        expect(offeredProviders(KEY, readyOnly(`claude`, KEY))[0]).toBe(KEY);
    });

    test("one lane, one catalog: the list never shows a model twice, under the sign-in's id and the key's", () => {
        const sections = sectionsOf(KEYED, KEY, readyOnly(`claude`, KEY));
        const claude = sections.find((section) => section.key === `claude`);

        expect(claude?.providers).toEqual([KEY]);
        expect(claude?.groups.map((group) => group.latest.value)).toEqual([`claude-opus-5-20260201`]);
        // A gateway is nobody's key: it keeps a lane of its own.
        expect(sections.some((section) => section.key === `endpoint/openrouter`)).toBe(true);
        // The rail's Claude chip scopes search to the key's rows as well.
        expect(filterEntries(KEYED, `opus`, `claude`, standing(readyOnly(`claude`, KEY)), () => false).map((row) => row.provider)).toEqual([`claude`, KEY]);
    });
});

// Cursor lists oldest first, a registry in no order: a search and `@model` read these rows as they are given.
it(`lists every provider's models in its line-up's order, whatever order its catalog came in`, () => {
    providerAccounts.value = { ...providerAccounts.value, cursor: [{ id: `c`, label: `Cursor`, connectedAt: 0 }] };
    const ids = [`claude-haiku-5-5`, `claude-opus-5`, `claude-sonnet-5-6`, `claude-opus-5-5`];
    providerModels.value = { ...providerModels.value, cursor: ids.map((value) => ({ value, label: value })) };

    expect(pickerEntries.value.filter((row) => row.provider === `cursor`).map((row) => row.value)).toEqual([
        `claude-opus-5-5`,
        `claude-opus-5`,
        `claude-sonnet-5-6`,
        `claude-haiku-5-5`,
    ]);
    providerAccounts.value = { ...providerAccounts.value, cursor: [] };
});

// Google's channel names each thinking level of a model as an id of its own; the picker listed every one beside the
// composer's effort meter, which picks the same level on the row that takes it.
it(`lists a thinking level folded into another row nowhere, which the meter picks instead`, () => {
    translatorAccounts.value = { ...translatorAccounts.value, gemini: [{ name: `g`, label: `Google` }] };
    providerModels.value = {
        ...providerModels.value,
        gemini: [
            { label: `Gemini 4 Neon`, value: `gemini-4-neon`, foldedInto: `gemini-4-neon-xhigh` },
            { label: `Gemini 4 Neon (High)`, value: `gemini-4-neon-high`, foldedInto: `gemini-4-neon-xhigh` },
            { label: `Gemini 4 Neon`, value: `gemini-4-neon-xhigh`, efforts: [`low`, `medium`, `high`, `xhigh`] },
            { label: `Gemini 3.8 Flash`, value: `gemini-3.8-flash` },
        ],
    };

    expect(pickerEntries.value.filter((row) => row.provider === `gemini`).map((row) => [row.value, row.label])).toEqual([
        [`gemini-4-neon-xhigh`, `Gemini 4 Neon`],
        [`gemini-3.8-flash`, `Gemini 3.8 Flash`],
    ]);
    translatorAccounts.value = { ...translatorAccounts.value, gemini: [] };
});

// A list whose entries may follow a line ("the latest Opus") rather than name one release: a rung of the model ladder, a
// role's models.
describe(`rows standing for the newest of their line`, () => {
    const google = [
        entry(`gemini`, `gemini-helium`, `Gemini Helium`),
        entry(`gemini`, `gemini-3.8-flash`, `Gemini 3.8 Flash`),
        entry(`gemini`, `gemini-3.1-flash-lite`, `Gemini 3.1 Flash-Lite`),
    ];
    const claude = [
        entry(`claude`, `claude-opus-5-5`, `Claude Opus 5.5`),
        entry(`claude`, `claude-opus-5-6`, `Claude Opus 5.6`),
        entry(`claude`, `claude-haiku-5-5`, `Claude Haiku 5.5`),
    ];
    const drawn = (rows: readonly PickerEntry[]): (readonly [string, string | undefined])[] => rows.map((row) => [row.label, row.latest]);

    test(`one per line, named without a version, at the release it is today`, () => {
        expect(drawn(lineEntries(claude))).toEqual([
            [`Claude Opus`, `Claude Opus 5.6`],
            [`Claude Haiku`, `Claude Haiku 5.5`],
        ]);
        // Flash went on as Helium, so it is no line of its own.
        expect(drawn(lineEntries(google))).toEqual([
            [`Gemini Helium`, `Gemini Helium`],
            [`Gemini Flash-Lite`, `Gemini 3.1 Flash-Lite`],
        ]);
    });

    test(`none for a local model, a helper-only one, or a name with no version to follow`, () => {
        expect(lineEntries([entry(`endpoint/ollama`, `qwen3-32`, `Qwen3 32`)])).toEqual([]);
        expect(lineEntries([{ ...claude[0]!, helperOnly: `no-tool-calls` }])).toEqual([]);
        expect(lineEntries([entry(`cursor`, `auto`, `Auto`)])).toEqual([]);
    });

    test(`lead their lane, with every exact version behind the fold`, () => {
        const lines = lineEntries(claude);
        const shown = (selected: string | undefined, expanded: boolean) =>
            lineBlocks(familyGroups(claude), lines, selected, expanded).map((block) => [block.label, block.entries.map((row) => row.key)]);

        expect(shown(undefined, false)).toEqual([[undefined, [`claude:claude-opus-5-6@latest`, `claude:claude-haiku-5-5@latest`]]]);
        // An entry kept on one release is on the list, whichever release that is.
        expect(shown(`claude-opus-5-6`, false)[0]?.[1]).toContain(`claude:claude-opus-5-6`);
        expect(shown(undefined, true).slice(1)).toEqual([
            [`Claude Opus`, [`claude:claude-opus-5-6`, `claude:claude-opus-5-5`]],
            [`Claude Haiku`, [`claude:claude-haiku-5-5`]],
        ]);
    });

    test(`leave a lane with no line as it is drawn anywhere`, () => {
        const local = familyGroups([entry(`endpoint/ollama`, `qwen3-32`, `Qwen3 32`)]);
        expect(lineBlocks(local, [], undefined, false)).toEqual(pickerBlocks(local, undefined, false));
    });

    test(`answer a search for the line and not for a version`, () => {
        const rows = [...lineEntries(claude), ...claude];
        const keys = (query: string): string[] => found(rows, query, () => true).map((row) => row.key);
        expect(keys(`opus`)[0]).toBe(`claude:claude-opus-5-6@latest`);
        expect(keys(`opus 5.6`)).toEqual([`claude:claude-opus-5-6`]);
    });
});
