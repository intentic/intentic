import { modelTierOf } from "./modelTier";
import { endpointProviders } from "./providerCatalog";

it(`reads a model's tier off its id, and says none for an id that names neither a tier nor a release`, () => {
    endpointProviders.value = [{ id: `endpoint/box`, label: `Box`, kind: `localmodel` }];
    const tiers = (
        [
            [`claude`, `claude-opus-5-6`],
            [`claude`, `claude-sonnet-5-6`],
            [`claude`, `claude-haiku-4-5-20251001`],
            [`codex`, `gpt-6-terra`],
            [`claude`, `default`],
            // A small model on the reader's own machine carries a release and no tier word, which reads as a frontier id.
            [`endpoint/box`, `qwen-4`],
            [`claude`, undefined],
        ] as const
    ).map(([provider, model]) => modelTierOf(provider, model));
    expect(tiers).toEqual([3, 2, 1, 2, undefined, undefined, undefined]);
    endpointProviders.value = [];
});
