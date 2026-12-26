import type { ModelRung } from "@intentic/extension-api";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { messages } from "../i18n";
import { manifest } from "../manifest";
import { runsOn } from "./rungWords";

await registerExtensionMessages(extensionIdOf(manifest), messages);

const LADDER: readonly ModelRung[] = [
    { id: `low`, name: `Low`, preset: `low`, models: [] },
    {
        id: `setup-1`,
        name: `Night shift`,
        models: [`Opus 5.5`, `Sonnet 5`].map((label) => ({ provider: `claude`, model: label, label })),
    },
];
const models = [
    { provider: `claude`, model: `claude-sonnet-4-6` },
    { provider: `codex`, model: `gpt-5.3-codex` },
    { provider: `codex`, model: `gpt-5.2` },
];

it.each<[string, Parameters<typeof runsOn>[0], ReturnType<typeof runsOn>]>([
    [`its rung, by the Jobs page's name and first model`, { setup: `setup-1` }, { kind: `rung`, name: `Night shift`, models: `Opus 5.5 +1` }],
    [`a rung with nothing connected`, { setup: `low` }, { kind: `rung`, name: `Low`, models: undefined }],
    [`a rung an older host does not list, by its id`, { setup: `high` }, { kind: `rung`, name: `high`, models: undefined }],
    [`its own list from before rungs`, { models }, { kind: `own`, models: `named claude-sonnet-4-6 +2` }],
    [`the rung named since, over that list`, { setup: `low`, models }, { kind: `rung`, name: `Low`, models: undefined }],
    [`nothing, whose fires fail until it is placed`, {}, { kind: `none` }],
])(`an automation runs on %s`, (_name, automation, on) => {
    expect(runsOn(automation, LADDER, (pin) => `named ${pin.model}`)).toEqual(on);
});
