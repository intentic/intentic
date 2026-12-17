/* WHEN A VENDOR NAMES TWO MODELS THE SAME. */
import { foldTargetOf, modelOptionsFor, perProvider, providerModels } from "../../../models/providers/providerCatalog";

beforeEach(() => {
    providerModels.value = perProvider(() => []);
});

it(`keeps the label on the row it fully names and names the others by their own id`, () => {
    providerModels.value = {
        ...providerModels.value,
        cursor: [
            { label: `Auto`, value: `auto` },
            { label: `Auto`, value: `auto-smart` },
            { label: `Composer 2.5`, value: `composer-2.5` },
        ],
    };

    expect(modelOptionsFor(`cursor`).map((option) => option.label)).toEqual([`Auto`, `Auto Smart`, `Composer 2.5`]);
});

// The Google channel's real catalog (2026-12): two ids under one name, and four under a name wrong for three of them.
it(`stays short where the vendor reuses a name, and says the id's truth where the name is wrong`, () => {
    providerModels.value = {
        ...providerModels.value,
        gemini: [
            { label: `Gemini 4 Hydrogen (High)`, value: `gemini-4-hydrogen-high` },
            { label: `Gemini 4 Hydrogen (High)`, value: `gemini-4-hydrogen-tiered-high` },
            { label: `Gemini 3.5 Flash Lite`, value: `gemini-2.5-flash` },
            { label: `Gemini 3.5 Flash Lite`, value: `gemini-2.5-flash-lite` },
            { label: `Gemini 3.5 Flash Lite`, value: `gemini-2.5-flash-thinking` },
            { label: `Gemini 3.5 Flash Lite`, value: `gemini-3.5-flash-lite` },
        ],
    };

    expect(modelOptionsFor(`gemini`).map((option) => option.label)).toEqual([
        `Gemini 4 Hydrogen (High)`,
        `Gemini 4 Hydrogen Tiered High`,
        `Gemini 2.5 Flash`,
        `Gemini 2.5 Flash Lite`,
        `Gemini 2.5 Flash Thinking`,
        `Gemini 3.5 Flash Lite`,
    ]);
});

it(`falls back to the id in brackets where its humanized name would still collide`, () => {
    providerModels.value = {
        ...providerModels.value,
        cursor: [
            { label: `Opus`, value: `claude-opus-5-5` },
            { label: `Opus`, value: `claude-opus-5.5` },
        ],
    };

    expect(modelOptionsFor(`cursor`).map((option) => option.label)).toEqual([`Opus (claude-opus-5-5)`, `Opus (claude-opus-5.5)`]);
});

// Google's bare `gemini-4-neon` and the `gemini-4-neon-xhigh` row it folds into are both "Gemini 4 Neon"; counted as a
// collision, the one row the picker lists lost its name to "Gemini 4 Neon Xhigh".
it(`keeps the name on the row a folded row shares it with, and on the folded row too`, () => {
    providerModels.value = {
        ...providerModels.value,
        gemini: [
            { label: `Gemini 4 Neon`, value: `gemini-4-neon`, foldedInto: `gemini-4-neon-xhigh` },
            { label: `Gemini 4 Neon`, value: `gemini-4-neon-xhigh`, efforts: [`low`, `xhigh`] },
            { label: `Gemini 4 Hydrogen (High)`, value: `gemini-4-hydrogen-high`, foldedInto: `gemini-4-hydrogen-xhigh` },
            { label: `Gemini 4 Hydrogen`, value: `gemini-4-hydrogen-xhigh`, efforts: [`high`, `xhigh`] },
            { label: `Gemini 4 Hydrogen (High)`, value: `gemini-4-hydrogen-tiered-high` },
        ],
    };

    expect(modelOptionsFor(`gemini`).map((option) => option.label)).toEqual([
        `Gemini 4 Neon`,
        `Gemini 4 Neon`,
        // A folded row under a name of its own still tells a listed row with that name apart.
        `Gemini 4 Hydrogen (High)`,
        `Gemini 4 Hydrogen`,
        `Gemini 4 Hydrogen Tiered High`,
    ]);
});

it(`lands a folded row on the row it folds into, at the level its id named where that row offers it`, () => {
    providerModels.value = {
        ...providerModels.value,
        gemini: [
            { label: `Gemini 4 Neon`, value: `gemini-4-neon`, foldedInto: `gemini-4-neon-xhigh` },
            { label: `Gemini 4 Neon (High)`, value: `gemini-4-neon-high`, foldedInto: `gemini-4-neon-xhigh` },
            { label: `Gemini 4 Neon (XHigh)`, value: `gemini-4-neon-tiered-xhigh`, foldedInto: `gemini-4-neon-xhigh` },
            { label: `Gemini 4 Neon`, value: `gemini-4-neon-xhigh`, efforts: [`low`, `medium`, `high`, `xhigh`] },
        ],
    };

    expect(foldTargetOf(`gemini`, `gemini-4-neon-high`)).toEqual({ model: `gemini-4-neon-xhigh`, effort: `high` });
    expect(foldTargetOf(`gemini`, `gemini-4-neon-tiered-xhigh`)).toEqual({ model: `gemini-4-neon-xhigh`, effort: `xhigh` });
    expect(foldTargetOf(`gemini`, `gemini-4-neon`)).toEqual({ model: `gemini-4-neon-xhigh` });
    expect(foldTargetOf(`gemini`, `gemini-4-neon-xhigh`)).toBeUndefined();
});
