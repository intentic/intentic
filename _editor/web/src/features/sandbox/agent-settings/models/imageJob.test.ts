import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { imageChipNote, imageDrawer, imageWarning } from "./imageJob";

const gemini: ModelPin = { provider: `gemini`, model: `gemini-4` };
const gpt: ModelPin = { provider: `codex`, model: `gpt-6.1` };
const claude: ModelPin = { provider: `claude`, model: `sonnet-5.5` };
const everything = (): boolean => true;

test(`a mixed setup draws on its first model that draws, stepping over the rest`, () => {
    expect(imageDrawer([gemini, gpt, claude], everything)).toEqual({ kind: `pin`, pin: gpt, skipped: 2 });
});

test(`a drawing model on another provider's loop does not draw`, () => {
    expect(imageDrawer([{ ...gpt, harness: `claude-code` }], everything)).toEqual({ kind: `fallback`, provider: `codex` });
});

test(`a drawing model whose provider is not connected is stepped over, as the daemon does`, () => {
    expect(imageDrawer([gpt], (provider) => provider !== `codex`)).toEqual({ kind: `none` });
});

test(`a setup with no model that draws falls back where something connected draws`, () => {
    expect(imageDrawer([gemini, claude], everything)).toEqual({ kind: `fallback`, provider: `codex` });
});

test(`the chip names the drawing model only where others are stepped over, and warns where nothing on its setup draws`, () => {
    expect(imageChipNote({ kind: `pin`, pin: gpt, skipped: 0 }, true)).toBeUndefined();
    expect(imageChipNote({ kind: `pin`, pin: gpt, skipped: 2 }, true)?.warn).toBeUndefined();
    expect(imageChipNote({ kind: `fallback`, provider: `codex` }, true)?.warn).toBe(true);
    // A job on no setup is expected to fall back: no warning there.
    expect(imageChipNote({ kind: `fallback`, provider: `codex` }, false)).toBeUndefined();
    expect(imageChipNote({ kind: `none` }, false)?.warn).toBe(true);
});

test(`the panel warns only where the job's own placement cannot draw`, () => {
    expect(imageWarning({ kind: `pin`, pin: gpt, skipped: 1 }, true)).toBeUndefined();
    expect(imageWarning({ kind: `fallback`, provider: `codex` }, false)).toBeUndefined();
    expect(imageWarning({ kind: `fallback`, provider: `codex` }, true)).toContain(`Codex`);
    expect(imageWarning({ kind: `none` }, true)).toEqual(expect.any(String));
});
