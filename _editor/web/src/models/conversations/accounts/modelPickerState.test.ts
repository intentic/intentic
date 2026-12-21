import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { providerLabel, TRIAL_PROVIDER } from "@intentic/sandbox-contract/models/agent-catalog";
import {
    AUTO_KEY,
    autoEntry,
    customEntryFor,
    drawnCredential,
    familyGroups,
    filterEntries,
    foldUnconnected,
    pickerEntries,
    isAutoPick,
    laneKeyOf,
    lanesOf,
    lineBlocks,
    lineEntries,
    type PickerEntry,
    pickerBlocks,
    offeredProviders,
    pickerSections,
    promotesFreeAccess,
    retiresTrial,
} from "./modelPickerState";
import { endpointProviders, LOCAL_MODELS_GROUP, providerModels } from "../../providers/providerCatalog";
import { translatorAccounts } from "../../providers/providerAccounts";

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

test("stays silent when the target provider already publishes the id, so it never competes with a real row", () => {
    expect(customEntryFor(CATALOG, `claude-opus-5`, `claude`)).toBeUndefined();
});

test("still offers an id only ANOTHER provider publishes: model ids are provider-scoped", () => {
    expect(customEntryFor(CATALOG, `gpt-5.1`, `claude`)?.provider).toBe(`claude`);
});

test("treats a multi-word query as a search, never an id", () => {
    expect(customEntryFor(CATALOG, `claude opus`, `claude`)).toBeUndefined();
});

test("stays silent for a bare search word, so browsing never grows a junk row per keystroke", () => {
    // Typing "fast" to find Grok 4 Fast must not also offer a model named `fast`; real ids are hyphenated.
    expect(customEntryFor(CATALOG, `fast`, `claude`)).toBeUndefined();
    expect(customEntryFor(CATALOG, `opus`, `codex`)).toBeUndefined();
});

test("accepts the dotted and date-suffixed id shapes these providers actually ship", () => {
    expect(customEntryFor(CATALOG, `gpt-5.1`, `claude`)?.value).toBe(`gpt-5.1`);
    expect(customEntryFor(CATALOG, `claude-opus-5-20260301`, `claude`)?.value).toBe(`claude-opus-5-20260301`);
});

test("trims surrounding whitespace, so a pasted id still resolves to the bare model", () => {
    expect(customEntryFor(CATALOG, `  claude-opus-6  `, `claude`)?.value).toBe(`claude-opus-6`);
});

test("offers nothing for an empty query, so simply focusing the search box adds no row", () => {
    expect(customEntryFor(CATALOG, `   `, `claude`)).toBeUndefined();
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

test("orders families frontier-first, which the catalog's own order cannot express", () => {
    // Catalog order alone would seat Fable (a frontier model the SDK publishes no alias for) under Sonnet.
    expect(familyGroups(CLAUDE).map((group) => group.label)).toEqual([`Claude Opus`, `Claude Fable`, `Claude Sonnet`, `Claude Haiku`]);
});

test("leads with a family no tier rank names, so a brand-new flagship is never buried by its own novelty", () => {
    // An unrecognized family sits on the frontier rung, where its newer release leads the recognized lines.
    const groups = familyGroups([entry(`claude`, `claude-mythos-6`, `Claude Mythos 6`), ...CLAUDE]);

    expect(groups[0]?.key).toBe(`claude-mythos`);
});

test("leads Kimi's catalog with K3.1 Pro, not the older ids that carry no tier word", () => {
    const groups = familyGroups([
        entry(`kimi`, `kimi-k3`, `Kimi K3`),
        entry(`kimi`, `kimi-k3-256k`, `Kimi K3 256K`),
        entry(`kimi`, `kimi-k2.8-code-preview`, `Kimi K2.8 Code Preview`),
        entry(`kimi`, `kimi-k2.7-code-highspeed`, `Kimi K2.7 Code HighSpeed`),
        entry(`kimi`, `kimi-k2-thinking`, `Kimi K2 Thinking`),
        entry(`kimi`, `kimi-k3.1-pro`, `Kimi K3.1 Pro`),
        entry(`kimi`, `kimi-k3.1-pro-highspeed`, `Kimi K3.1 Pro Highspeed`),
    ]);

    expect(groups.slice(0, 3).map((group) => group.latest.value)).toEqual([`kimi-k3.1-pro`, `kimi-k3.1-pro-highspeed`, `kimi-k3`]);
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

test("opens Kimi on K3 when its live catalog also contains K2.x releases", () => {
    const kimi = [entry(`kimi`, `kimi-k2.6`, `Kimi K2.6`), entry(`kimi`, `kimi-k2.7-code`, `Kimi K2.7 Code`), entry(`kimi`, `kimi-k3`, `Kimi K3`)];

    expect(pickerBlocks(familyGroups(kimi), undefined, false)[0]?.entries.map((row) => row.value)).toEqual([`kimi-k3`, `kimi-k2.7-code`]);
});

test("opens a group at one row per family: every tier visible, no version history", () => {
    expect(pickerBlocks(familyGroups(CLAUDE), `claude-opus-5`, false)).toEqual([
        { key: `latest`, entries: [CLAUDE[0]!, CLAUDE[2]!, CLAUDE[1]!, CLAUDE[6]!] },
    ]);
});

test("keeps the selected model visible when it is an older version the latest band drops", () => {
    // Otherwise a user pinned to an older version opens the picker with no checkmark anywhere in it.
    const [band] = pickerBlocks(familyGroups(CLAUDE), `claude-opus-4-7`, false);

    expect(band?.entries.at(-1)?.value).toBe(`claude-opus-4-7`);
});

test("ignores a selected id the group does not publish, rather than padding the band", () => {
    // A custom model rides an id in no catalog; it must not conjure a phantom row into a provider's group.
    expect(pickerBlocks(familyGroups(CLAUDE), `claude-opus-9`, false)[0]?.entries).toHaveLength(4);
});

test("expands into per-family blocks, because the intent is 'Opus, an older one': never 'row 11'", () => {
    expect(pickerBlocks(familyGroups(CLAUDE), undefined, true).map((block) => [block.label, block.entries.map((row) => row.value)])).toEqual([
        [undefined, [`claude-opus-5`, `claude-fable-5`, `claude-sonnet-5`, `claude-haiku-4-5-20251001`]],
        [`Claude Opus`, [`claude-opus-4-8`, `claude-opus-4-7`]],
        [`Claude Sonnet`, [`claude-sonnet-4-6`]],
    ]);
});

test("gives a single-version provider no older blocks, so a short group never grows a disclosure", () => {
    const codex = [entry(`codex`, `gpt-5.1`, `GPT 5.1`), entry(`codex`, `gpt-5`, `GPT 5`)];

    expect(pickerBlocks(familyGroups(codex), undefined, false)).toEqual([{ key: `latest`, entries: [codex[0]!] }]);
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

test("seats connected providers above the ones that still need a credential", () => {
    // PROVIDERS order alone put Kimi (with no Kimi Code subscription) above a connected Gemini purely by position.
    const sections = pickerSections(MIXED, `claude`, undefined, readyOnly(`claude`, `gemini`));

    expect(sections.slice(0, 3).map((section) => section.key)).toEqual([`claude`, `gemini`, `codex`]);
});

// The first-run picker showed every provider's catalogue, most of it locked, while the one model that worked sat on top.
// Once anything can run, the list is what can run, and the rest waits behind one disclosure.
describe("folding the providers nothing here can run yet", () => {
    const keys = (sections: readonly { key: string }[]): readonly string[] => sections.map((section) => section.key);

    test("keeps the ready lanes open and folds every locked one, in the order they would have been listed", () => {
        const { shown, folded } = foldUnconnected(pickerSections(MIXED, `claude`, undefined, readyOnly(`claude`)), `claude`, readyOnly(`claude`));

        expect(keys(shown)).toEqual([`claude`]);
        expect(keys(folded)).toEqual([`codex`, `grok`, `kimi`, `gemini`, `cursor`, `devin`, `meta`, `zai`]);
    });

    test("counts the free trial as something that can run, so a first-run reader sees it alone", () => {
        endpointProviders.value = [{ id: TRIAL_PROVIDER, label: `Free trial`, kind: `endpoint` }];
        const ready = readyOnly(TRIAL_PROVIDER);
        const { shown, folded } = foldUnconnected(pickerSections(MIXED, TRIAL_PROVIDER, undefined, ready), TRIAL_PROVIDER, ready);

        expect(keys(shown)).toEqual([TRIAL_PROVIDER]);
        // Cheapest first inside the fold, as the open list ordered them before.
        expect(keys(folded)).toEqual([`gemini`, `devin`, `claude`, `codex`, `grok`, `kimi`, `cursor`, `meta`, `zai`]);
    });

    test("never folds the lane the conversation is on, even locked", () => {
        const { shown } = foldUnconnected(pickerSections(MIXED, `kimi`, undefined, readyOnly(`claude`)), `kimi`, readyOnly(`claude`));

        expect(keys(shown)).toEqual([`kimi`, `claude`]);
    });

    // A spent trial with nothing connected: the locked lanes are the only way on, so nothing hides them.
    test("folds nothing while nothing can run", () => {
        const sections = pickerSections(MIXED, `codex`, undefined, readyOnly());

        expect(foldUnconnected(sections, `codex`, readyOnly())).toEqual({ shown: sections, folded: [] });
    });
});

test("keeps the ACTIVE provider first even when it is the locked one", () => {
    // It's the provider the composer will send on; burying it would hide the selection the user is already on.
    expect(pickerSections(MIXED, `kimi`, undefined, readyOnly(`claude`))[0]?.key).toBe(`kimi`);
});

// For a reader who has connected nothing, the cheapest way in leads the locked band (free Google ahead of paid
// subscriptions), not sorted last by PROVIDERS order.
test("leads the locked band with the provider that costs nothing while nothing is connected", () => {
    const sections = pickerSections(MIXED, `codex`, undefined, readyOnly());

    // Active first, then the free ways in (Google, Devin) ahead of paid; ties keep PROVIDERS order.
    expect(sections.map((section) => section.key)).toEqual([`codex`, `gemini`, `devin`, `claude`, `grok`, `kimi`, `cursor`, `meta`, `zai`]);
});

// The trial is the platform's allowance, not a model the reader connected: running on it alone is still the first-run
// state, so the free sign-in keeps its place at the head of the locked band.
test("still leads with the free sign-in when only the free trial can run", () => {
    endpointProviders.value = [{ id: TRIAL_PROVIDER, label: `Free trial`, kind: `endpoint` }];
    const sections = pickerSections(MIXED, `codex`, undefined, readyOnly(TRIAL_PROVIDER));

    expect(sections.map((section) => section.key)).toEqual([`codex`, TRIAL_PROVIDER, `gemini`, `devin`, `claude`, `grok`, `kimi`, `cursor`, `meta`, `zai`]);
});

// One connected model ends the promotion: the reader chose a way in, so the locked band falls back to PROVIDERS order
// and the free sign-in is one more locked row. Cost never re-sorts a connected provider either way.
test("stops leading with the free sign-in once any model is connected", () => {
    const sections = pickerSections(MIXED, `codex`, undefined, readyOnly(`claude`));

    expect(sections.map((section) => section.key)).toEqual([`codex`, `claude`, `grok`, `kimi`, `gemini`, `cursor`, `devin`, `meta`, `zai`]);
    // A local model counts as much as an account does.
    endpointProviders.value = [{ id: `endpoint/ollama-a`, label: `Ollama A`, kind: `localmodel` }];
    expect(pickerSections(MIXED, `codex`, undefined, readyOnly(`endpoint/ollama-a`)).map((section) => section.key)).toEqual([
        `codex`,
        LOCAL_MODELS_GROUP,
        `claude`,
        `grok`,
        `kimi`,
        `gemini`,
        `cursor`,
        `devin`,
        `meta`,
        `zai`,
    ]);
});

test("promotes free access only while nothing but the free trial is ready", () => {
    expect(promotesFreeAccess([`claude`, `gemini`, TRIAL_PROVIDER], readyOnly())).toBe(true);
    expect(promotesFreeAccess([`claude`, `gemini`, TRIAL_PROVIDER], readyOnly(TRIAL_PROVIDER))).toBe(true);
    expect(promotesFreeAccess([`claude`, `gemini`, TRIAL_PROVIDER], readyOnly(`claude`))).toBe(false);
    // Google itself connected: nothing left to promote.
    expect(promotesFreeAccess([`claude`, `gemini`, TRIAL_PROVIDER], readyOnly(`gemini`))).toBe(false);
});

// The trial is the floor under nothing connected. Once the reader's own account runs, its chip only crowded the rail
// past the picker's width; a local model alone is no substitute, so it keeps the trial on offer.
describe("retiring the free trial", () => {
    const LOCAL = `endpoint/ollama-a`;
    beforeEach(() => {
        endpointProviders.value = [
            { id: TRIAL_PROVIDER, label: `Free trial`, kind: `endpoint` },
            { id: LOCAL, label: `Ollama A`, kind: `localmodel` },
        ];
    });

    test("keeps the trial while only it or a local model can run", () => {
        expect(retiresTrial([TRIAL_PROVIDER, LOCAL, `claude`], readyOnly(TRIAL_PROVIDER, LOCAL))).toBe(false);
        expect(offeredProviders(`claude`, readyOnly(LOCAL))).toContain(TRIAL_PROVIDER);
    });

    test("drops the trial from the rail and the list once an account of the reader's own runs", () => {
        const ready = readyOnly(`claude`, TRIAL_PROVIDER);

        expect(offeredProviders(`claude`, ready)).not.toContain(TRIAL_PROVIDER);
        expect(pickerSections(MIXED, `claude`, undefined, ready).map((section) => section.key)).not.toContain(TRIAL_PROVIDER);
    });

    test("keeps a retired trial while the conversation is on it", () => {
        const ready = readyOnly(`claude`, TRIAL_PROVIDER);

        expect(pickerSections(MIXED, TRIAL_PROVIDER, undefined, ready)[0]?.key).toBe(TRIAL_PROVIDER);
    });
});

test("ranks a runnable match above a locked one, however well the locked id matched", () => {
    // A query can hit multiple rows; match quality still decides ranking within an access band.
    const matched = filterEntries(MIXED, `5`, undefined, readyOnly(`codex`));

    expect(matched.map((row) => row.provider)).toEqual([`codex`, `claude`]);
});

test("leaves an unqueried list in access order too, so simply opening the picker leads with what can run", () => {
    expect(filterEntries(MIXED, ``, undefined, readyOnly(`gemini`)).map((row) => row.provider)).toEqual([`gemini`, `claude`, `codex`, `kimi`]);
});

// The local lane: every locally-run card is folded into one lane, in both the rail (one chip) and the list (one group),
// rather than one identical-looking chip per card.

const LOCAL: readonly PickerEntry[] = [
    entry(`endpoint/ollama-a`, `qwen3-8`, `qwen3-8`),
    entry(`endpoint/ollama-b`, `qwen3-5-64k`, `qwen3-5-64k`),
    entry(`claude`, `claude-opus-5`, `Claude Opus 5`),
];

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

test("leaves a remote endpoint its own lane: a server the user pointed us at is not their machine", () => {
    withCards({ id: `endpoint/ollama-a`, label: `Ollama A`, kind: `localmodel` }, { id: `endpoint/vllm`, label: `vLLM`, kind: `endpoint` });

    expect(lanesOf([`endpoint/ollama-a`, `endpoint/vllm`]).map((lane) => lane.key)).toEqual([LOCAL_MODELS_GROUP, `endpoint/vllm`]);
});

test("draws one section holding every card's models, which is the group the rail chip now opens", () => {
    withCards({ id: `endpoint/ollama-a`, label: `Ollama A`, kind: `localmodel` }, { id: `endpoint/ollama-b`, label: `Ollama B`, kind: `localmodel` });

    const local = pickerSections(LOCAL, `claude`, undefined, readyOnly(`claude`)).find((section) => section.key === LOCAL_MODELS_GROUP);

    expect(local?.total).toBe(2);
    expect(local?.groups.map((group) => group.latest.value)).toEqual([`qwen3-8`, `qwen3-5-64k`]);
});

test("keeps each card's families apart, so one machine's model never hides behind another's disclosure", () => {
    // qwen3-8 and qwen3-32 share a family id; folding must not file one machine under another's version.
    withCards({ id: `endpoint/ollama-a`, label: `Ollama A`, kind: `localmodel` }, { id: `endpoint/ollama-b`, label: `Ollama B`, kind: `localmodel` });
    const twins = [entry(`endpoint/ollama-a`, `qwen3-8`, `qwen3-8`), entry(`endpoint/ollama-b`, `qwen3-32`, `qwen3-32`)];

    const [local] = pickerSections(twins, `endpoint/ollama-a`, undefined, readyOnly());

    expect(pickerBlocks(local!.groups, undefined, false)[0]?.entries.map((row) => row.value)).toEqual([`qwen3-8`, `qwen3-32`]);
});

test("filters to the whole lane, so the one chip scopes the list to every card at once", () => {
    withCards({ id: `endpoint/ollama-a`, label: `Ollama A`, kind: `localmodel` }, { id: `endpoint/ollama-b`, label: `Ollama B`, kind: `localmodel` });

    expect(filterEntries(LOCAL, ``, LOCAL_MODELS_GROUP, readyOnly()).map((row) => row.value)).toEqual([`qwen3-8`, `qwen3-5-64k`]);
});

/* THE AUTO ROW: a mode in the list's grammar, which must never leave the picker as a provider. */

test("the Auto row is a pick like any other, recognisable as the mode it is", () => {
    const row = autoEntry(`Auto`, `Let a model choose`);

    expect(isAutoPick(row)).toBe(true);
    expect(row.key).toBe(AUTO_KEY);
    // No model id: there is nothing to run yet, which is the whole point of the row.
    expect(row.value).toBe(``);
});

test("no real catalog row is ever mistaken for the mode", () => {
    // A pick carrying a provider and a model id is a model, whatever it is called; only the sentinel is the mode.
    expect(CATALOG.some(isAutoPick)).toBe(false);
    expect(isAutoPick({ provider: `claude`, value: `` })).toBe(false);
});

test("the Auto row searches like a catalog row, so typing its name finds it", () => {
    const withAuto = [autoEntry(`Auto`, `Let a model choose`), ...CATALOG];

    expect(filterEntries(withAuto, `auto`, undefined, readyOnly(`claude`)).map((row) => row.key)).toEqual([AUTO_KEY]);
});

// "opus" finds Opus 5 and Opus 5.5 alike and Enter takes the first row; a catalog listed oldest-first (Cursor's, any
// registry order) put the superseded version there. An older row sinks below every equal hit, and only below those.
test("sinks a version its family superseded below the equal hits, never below a better one", () => {
    const rows = [entry(`cursor`, `claude-opus-5`, `Claude Opus 5`), entry(`cursor`, `claude-opus-5-5`, `Claude Opus 5.5`)];
    const older = (row: PickerEntry): boolean => row.value === `claude-opus-5`;

    expect(filterEntries(rows, `opus`, undefined, readyOnly(`cursor`)).map((row) => row.value)).toEqual([`claude-opus-5`, `claude-opus-5-5`]);
    expect(filterEntries(rows, `opus`, undefined, readyOnly(`cursor`), older).map((row) => row.value)).toEqual([`claude-opus-5-5`, `claude-opus-5`]);
    // Runnable still outranks it: an older row that can run leads a newer one that cannot.
    const mixed = [entry(`claude`, `claude-opus-5`, `Claude Opus 5`), entry(`cursor`, `claude-opus-5-5`, `Claude Opus 5.5`)];
    expect(filterEntries(mixed, `opus`, undefined, readyOnly(`claude`), older).map((row) => row.provider)).toEqual([`claude`, `cursor`]);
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

    test("draws in the sign-in's lane, named for it, never as a provider of its own", () => {
        expect(laneKeyOf(KEY)).toBe(`claude`);
        expect(laneKeyOf(`endpoint/openrouter`)).toBe(`endpoint/openrouter`);
        expect(lanesOf([KEY, `codex`])).toEqual([
            { key: `claude`, label: providerLabel(`claude`), providers: [KEY] },
            { key: `codex`, label: providerLabel(`codex`), providers: [`codex`] },
        ]);
    });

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
        const sections = pickerSections(KEYED, KEY, undefined, readyOnly(`claude`, KEY));
        const claude = sections.find((section) => section.key === `claude`);

        expect(claude?.providers).toEqual([KEY]);
        expect(claude?.groups.map((group) => group.latest.value)).toEqual([`claude-opus-5-20260201`]);
        // A gateway is nobody's key: it keeps a lane of its own.
        expect(sections.some((section) => section.key === `endpoint/openrouter`)).toBe(true);
        // The rail's Claude chip scopes search to the key's rows as well.
        expect(filterEntries(KEYED, `opus`, `claude`, readyOnly(`claude`, KEY)).map((row) => row.provider)).toEqual([`claude`, KEY]);
    });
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

    expect(pickerEntries.value.filter((entry) => entry.provider === `gemini`).map((entry) => [entry.value, entry.label])).toEqual([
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
        const found = (query: string): string[] => filterEntries(rows, query, undefined, () => true).map((row) => row.key);
        expect(found(`opus`)[0]).toBe(`claude:claude-opus-5-6@latest`);
        expect(found(`opus 5.6`)).toEqual([`claude:claude-opus-5-6`]);
    });
});
