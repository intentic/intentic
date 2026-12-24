import "@intentic/testing/dom";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { ref } from "vue";
import { pinnedList } from "./modelPinList";

const listOf = (pins: readonly ModelPin[]) => {
    const stored = ref(pins);
    return pinnedList<ModelPin>({ read: () => stored.value, write: (next) => (stored.value = next), decode: (held) => held, encode: (held) => held });
};
const gemini: ModelPin = { provider: `gemini`, model: `gemini-3.1-pro` };
const haiku: ModelPin = { provider: `claude`, model: `claude-haiku-4-5` };

// Keyed on its words, a row was redrawn when a catalog landed, taking the open picker's anchor with it.
it(`keys a row by the model it names, each of a repeated model apart`, () => {
    expect(listOf([gemini, haiku, gemini]).entries.value.map((entry) => entry.key)).toEqual([
        `gemini:gemini-3.1-pro`,
        `claude:claude-haiku-4-5`,
        `gemini:gemini-3.1-pro#1`,
    ]);
});

it(`leaves a model whose entry names its account free to add again, on any account or another`, () => {
    expect(listOf([{ ...haiku, account: `work` }, gemini]).taken.value).toEqual([`gemini:gemini-3.1-pro`]);
});
