// The one way the app names a model, and the catalog read a name can ask for.
import { modelLabelFor, perProvider, providerModels, providerModelsState, readCatalogsWith } from "../../../models/providers/providerCatalog";

// The loader as a label reaches it; recorded, never run, so each read is one the resolver itself asked for.
const reads = jest.fn<(provider: string) => void>();

beforeEach(() => {
    providerModels.value = perProvider(() => []);
    providerModelsState.value = perProvider(() => `idle` as const);
    readCatalogsWith(reads);
    jest.useFakeTimers();
    jest.setSystemTime(1_800_000_000_000);
});

afterEach(() => {
    jest.useRealTimers();
    reads.mockClear();
});

// The defect: a chat on a catalog nobody had read showed `claude-opus-5-5` until a picker happened to be opened.
it(`names an id no read catalog lists as a person would, reading that catalog once until a failed read has cooled`, async () => {
    const ask = async (): Promise<string> => {
        const label = modelLabelFor(`claude`, `claude-opus-6`);
        modelLabelFor(`claude`, `claude-opus-6`);
        await Promise.resolve();
        return label;
    };
    expect(await ask()).toBe(`Claude Opus 6`);
    expect(reads.mock.calls).toEqual([[`claude`]]);

    providerModelsState.value = { ...providerModelsState.value, claude: `error` };
    await ask();
    expect(reads).toHaveBeenCalledTimes(1);
    jest.setSystemTime(1_800_000_030_000);
    await ask();
    expect(reads).toHaveBeenCalledTimes(2);
});

it(`names a listed model by its catalog's label, and reads no loaded catalog again`, async () => {
    providerModels.value = { ...providerModels.value, gemini: [{ label: `Gemini 3.8 Flash`, value: `gemini-3.8-flash-high` }] };
    providerModelsState.value = { ...providerModelsState.value, gemini: `loaded` };

    expect(modelLabelFor(`gemini`, `gemini-3.8-flash-high`)).toBe(`Gemini 3.8 Flash`);
    expect(modelLabelFor(`gemini`, `gemini-9`)).toBe(`Gemini 9`);
    await Promise.resolve();
    expect(reads).not.toHaveBeenCalled();
});
