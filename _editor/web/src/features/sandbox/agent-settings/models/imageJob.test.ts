import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import type { ModelSource } from "@intentic/sandbox-contract/models/model-pins";
import { imageDrawer, imageWarning } from "./imageJob";

const gemini: ModelPin = { provider: `gemini`, model: `gemini-4` };
const gpt: ModelPin = { provider: `codex`, model: `gpt-6.1` };
const claude: ModelPin = { provider: `claude`, model: `sonnet-5.5` };
const flux: ModelPin = { provider: `endpoint/openrouter`, model: `flux-2` };
const voice: ModelPin = { provider: `endpoint/openrouter`, model: `tts` };
const OPENROUTER: ModelSource = { provider: `endpoint/openrouter`, ready: true, models: [], produces: { "flux-2": [`image`], tts: [`speech`] } };
const everything = (): boolean => true;

test(`a mixed setup draws on its first model that draws, stepping over the rest`, () => {
    expect(imageDrawer([gemini, gpt, claude], everything, [])).toEqual({ kind: `pin`, pin: gpt, skipped: 2 });
});

test(`a drawing model on another provider's loop does not draw`, () => {
    expect(imageDrawer([{ ...gpt, harness: `claude-code` }], everything, [])).toEqual({ kind: `fallback`, provider: `codex` });
});

test(`a drawing model whose provider is not connected is stepped over, as the daemon does`, () => {
    expect(imageDrawer([gpt], (provider) => provider !== `codex`, [])).toEqual({ kind: `none`, offered: false });
});

test(`a setup with no model that draws falls back where something connected draws`, () => {
    expect(imageDrawer([gemini, claude], everything, [])).toEqual({ kind: `fallback`, provider: `codex` });
});

test(`an image model on a connection draws, and its other models do not`, () => {
    expect(imageDrawer([claude, flux, gpt], everything, [OPENROUTER])).toEqual({ kind: `pin`, pin: flux, skipped: 1 });
    expect(imageDrawer([voice], everything, [OPENROUTER])).toEqual({ kind: `fallback`, provider: `codex` });
    // Taken off the sandbox, or not listed there: stepped over like any other.
    expect(imageDrawer([flux], everything, [])).toEqual({ kind: `fallback`, provider: `codex` });
});

test(`a connection that could draw is never fallen back to, and the panel asks for its model on the setup`, () => {
    const drawer = imageDrawer([claude], (provider) => provider !== `codex`, [OPENROUTER]);
    expect(drawer).toEqual({ kind: `none`, offered: true });
    expect(imageWarning(drawer, true)).toContain(`image model`);
    expect(imageWarning(drawer, true)).not.toBe(imageWarning({ kind: `none`, offered: false }, true));
});
