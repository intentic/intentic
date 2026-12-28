// newerVersionOf: the one rule behind the composer pill's "older" word, the picker's older tag, and the newest version a
// new chat opens on. Opus 5 and Opus 5.5 differ by two characters, so the rule has to say which one is behind.
import "@intentic/testing/dom";
import { endpointProviders, keyedBeside, keyPanelFor, keysBeside, newerVersionOf, perProvider, providerDisplayLabel, providerModels } from "./providerCatalog";

const listed = (provider: string, ids: readonly string[]): void => {
    providerModels.value = { ...providerModels.value, [provider]: ids.map((id) => ({ label: id, value: id })) };
};

afterEach(() => {
    providerModels.value = perProvider(() => []);
    endpointProviders.value = [];
});

it(`names the newest version of the family for an older one, and nothing for the newest`, () => {
    listed(`claude`, [`claude-haiku-5-5`, `claude-sonnet-5-5`, `claude-opus-5-5`, `claude-fable-5-1`, `claude-opus-5`, `claude-opus-4-8`]);

    expect(newerVersionOf(`claude`, `claude-opus-5`)?.value).toBe(`claude-opus-5-5`);
    expect(newerVersionOf(`claude`, `claude-opus-4-8`)?.value).toBe(`claude-opus-5-5`);
    expect(newerVersionOf(`claude`, `claude-opus-5-5`)).toBeUndefined();
    // Another family is not a newer version, however new: Fable 5.1 is not "Opus".
    expect(newerVersionOf(`claude`, `claude-fable-5-1`)).toBeUndefined();
});

it(`reads an order the catalog does not keep: a registry lists oldest first`, () => {
    listed(`cursor`, [`claude-opus-5`, `gpt-6-sol`, `claude-opus-5-5`, `gpt-6.1-sol`]);

    expect(newerVersionOf(`cursor`, `claude-opus-5`)?.value).toBe(`claude-opus-5-5`);
    expect(newerVersionOf(`cursor`, `gpt-6-sol`)?.value).toBe(`gpt-6.1-sol`);
});

it(`says nothing for a model the catalog does not list, or before it has answered`, () => {
    expect(newerVersionOf(`claude`, `claude-opus-5`)).toBeUndefined();
    listed(`claude`, [`claude-opus-5-5`]);
    expect(newerVersionOf(`claude`, `claude-opus-5`)).toBeUndefined();
});

it(`leaves endpoint models alone: a newer local model is another download, not a newer version`, () => {
    endpointProviders.value = [{ id: `endpoint/ollama`, label: `Ollama`, kind: `localmodel` }];
    listed(`endpoint/ollama`, [`phi-3`, `phi-4`]);

    expect(newerVersionOf(`endpoint/ollama`, `phi-3`)).toBeUndefined();
});

// A vendor's API key is filed under the sign-in it is the alternative to, as the daemon names it, and is named as a key
// rather than by the id its endpoint was stored under. A provider this build does not know files it nowhere.
it(`files a vendor's key under its sign-in and names it as a key, unless two keys need their own names`, () => {
    endpointProviders.value = [
        { id: `endpoint/anthropic`, label: `anthropic`, kind: `endpoint`, beside: `claude` },
        { id: `endpoint/openrouter`, label: `openrouter`, kind: `endpoint` },
        { id: `endpoint/future`, label: `future`, kind: `endpoint`, beside: `a-provider-from-next-year` },
    ];

    expect(keyedBeside(`endpoint/anthropic`)).toBe(`claude`);
    expect(keyedBeside(`endpoint/openrouter`)).toBeUndefined();
    expect(keyedBeside(`endpoint/future`)).toBeUndefined();
    expect(keysBeside(`claude`).map((key) => key.id)).toEqual([`endpoint/anthropic`]);
    expect(providerDisplayLabel(`endpoint/anthropic`)).toBe(`Anthropic API key`);
    expect(providerDisplayLabel(`endpoint/openrouter`)).toBe(`openrouter`);

    endpointProviders.value = [...endpointProviders.value, { id: `endpoint/anthropic-2`, label: `anthropic-2`, kind: `endpoint`, beside: `claude` }];
    expect(providerDisplayLabel(`endpoint/anthropic-2`)).toBe(`anthropic-2`);
});

it(`groups renamed DeepSeek keys without offering a nonexistent subscription`, () => {
    endpointProviders.value = [{ id: `endpoint/deepseek`, label: `deepseek`, kind: `endpoint`, beside: `deepseek` }];
    expect(providerDisplayLabel(`endpoint/deepseek`)).toBe(`DeepSeek API key`);
    expect(keyedBeside(`endpoint/deepseek`)).toBeUndefined();
    endpointProviders.value = [{ id: `endpoint/work`, label: `work`, kind: `endpoint`, beside: `deepseek` }];
    expect(keyPanelFor(`endpoint/work`)).toBe(`deepseek`);
    expect(keysBeside(`deepseek`)).toEqual(endpointProviders.value);
    expect(providerDisplayLabel(`endpoint/work`)).toBe(`work`);
});
