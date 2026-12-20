import type { ModelRung, PickedModel } from "@intentic/extension-api";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { messages } from "../i18n";
import { manifest } from "../manifest";
import { modelsLine, rungChoices, runsOn } from "./rungWords";

await registerExtensionMessages(extensionIdOf(manifest), messages);

// What the Runs on row says: the rung by the Jobs page's name for it and the model it tries first, with a count for the
// rest; a list of its own from before rungs by its first model; nothing, said as nothing.

const picked = (label: string): PickedModel => ({ provider: `claude`, model: label.toLowerCase(), label });
const LADDER: readonly ModelRung[] = [
    { id: `low`, name: `Low`, preset: `low`, models: [] },
    { id: `medium`, name: `Medium`, preset: `medium`, models: [picked(`Opus 5.5`), picked(`Sonnet 5`)] },
    { id: `setup-1`, name: `Night shift`, models: [picked(`Haiku 5`)] },
];
const OWN = [
    { provider: `claude`, model: `claude-sonnet-4-6` },
    { provider: `codex`, model: `gpt-5.3-codex` },
    { provider: `codex`, model: `gpt-5.2` },
] as const;
const label = (pin: { readonly model: string }): string => `named ${pin.model}`;

test(`a list of models reads as its first and how many follow it`, () => {
    expect(modelsLine([])).toBeUndefined();
    expect(modelsLine([`Opus 5.5`])).toBe(`Opus 5.5`);
    expect(modelsLine([`Opus 5.5`, `Sonnet 5`, `Haiku 5`])).toBe(`Opus 5.5 +2`);
});

test(`an automation on a rung reads as the rung, by the name the Jobs page gives it`, () => {
    expect(runsOn({ setup: `medium` }, LADDER, label)).toEqual({ kind: `rung`, name: `Medium`, models: `Opus 5.5 +1` });
    expect(runsOn({ setup: `setup-1` }, LADDER, label)).toEqual({ kind: `rung`, name: `Night shift`, models: `Haiku 5` });
    // A preset with nothing connected yet has no models to name.
    expect(runsOn({ setup: `low` }, LADDER, label)).toEqual({ kind: `rung`, name: `Low`, models: undefined });
});

test(`a rung the host does not list is named by its id`, () => {
    // A host older than the ladder's read, or one whose settings are not read yet, lists none.
    expect(runsOn({ setup: `high` }, [], label)).toEqual({ kind: `rung`, name: `high`, models: undefined });
});

test(`a list of its own from before rungs reads as its first model, until a rung is named`, () => {
    expect(runsOn({ models: [...OWN] }, LADDER, label)).toEqual({ kind: `own`, models: `named claude-sonnet-4-6 +2` });
    expect(runsOn({ setup: `medium`, models: [...OWN] }, LADDER, label)).toEqual({ kind: `rung`, name: `Medium`, models: `Opus 5.5 +1` });
});

test(`one on no rung, holding no list, says so`, () => {
    expect(runsOn({}, LADDER, label)).toEqual({ kind: `none` });
});

test(`the rungs are offered by name, with their models in a line`, () => {
    expect(rungChoices(LADDER)).toEqual([
        { value: `low`, title: `Low`, note: `No models yet` },
        { value: `medium`, title: `Medium`, note: `Opus 5.5 +1` },
        { value: `setup-1`, title: `Night shift`, note: `Haiku 5` },
    ]);
});
