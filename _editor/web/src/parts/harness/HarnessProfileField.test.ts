// "Runs as" on an endpoint's and a local model's card form: a pick writes the one field the card stores it in (a local
// model's profile, an endpoint's JSON text), Auto writes nothing, the line under the choice follows the pick, and a
// connected endpoint lists its models, each with a pick of its own over the endpoint's.
import "@intentic/testing/dom";
import { parseEndpointHarness } from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { nextTick, reactive } from "vue";
import { mounting } from "../../testing/mounting";

const { queryClient } = await import("../../lib/queryPersistence");
const { rpcKey } = await import("../../lib/queryKeys");
const { default: HarnessProfileField } = await import("./HarnessProfileField.vue");

const mountField = mounting();

const mount = async (props: {
    kind: `endpoint` | `localmodel`;
    fieldKey: string;
    values: Record<string, string>;
    connection?: string;
}): Promise<void> => {
    mountField(HarnessProfileField, props, { plugins: [(app) => app.use(PrimeVue), (app) => app.use(VueQueryPlugin, { queryClient })] });
    await settle();
};

const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i += 1) {
        await nextTick();
        await Promise.resolve();
    }
};
// The server's list as the editor's cache already holds it: no daemon answers here.
const served = (id: string, models: readonly string[]): void => {
    queryClient.setQueryData<{ models: Model[]; default: string }>(rpcKey(`endpoints.models`, { id }), {
        models: models.map((model) => ({ id: model, label: model })),
        default: models[0] ?? ``,
    });
};

const tab = (label: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll<HTMLButtonElement>(`[data-harness-choice] [role="tab"]`)].find(
        (button) => button.textContent?.trim() === label,
    );
const modelRows = (): string[] =>
    [...document.body.querySelectorAll<HTMLElement>(`[data-model-profile]`)].map((row) => row.dataset[`modelProfile`] ?? ``);
// The picker's panel points at its trigger, and closes on one with no size, which is every element jsdom lays out.
const pickFor = async (model: string, label: string): Promise<void> => {
    const trigger = document.body.querySelector<HTMLButtonElement>(`[data-model-profile="${model}"] button[aria-haspopup="listbox"]`);
    if (trigger === null) {
        throw new Error(`no picker for ${model}`);
    }
    trigger.getBoundingClientRect = () => new DOMRect(0, 0, 160, 28);
    trigger.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>(`[role="option"]`)].find((row) => row.textContent?.includes(label) === true)?.click();
    await settle();
};

afterEach(() => queryClient.clear());

it(`writes the profile a local model runs as, and nothing for Auto`, async () => {
    const values = reactive<Record<string, string>>({ model: `unsloth/Qwen3.5-9B-GGUF/Qwen3.5-9B-Q4_K_M.gguf`, profile: `` });
    await mount({ kind: `localmodel`, fieldKey: `profile`, values });
    tab(`Standard`)?.click();
    await settle();
    expect(values[`profile`]).toBe(`standard`);
    tab(`Auto`)?.click();
    await settle();
    expect(values[`profile`]).toBe(``);
});

it(`writes an endpoint's own pick into its JSON, and one per model it lists`, async () => {
    served(`together`, [`qwen3:32b`, `llama3.3:70b`]);
    const values = reactive<Record<string, string>>({ baseUrl: `https://api.together.xyz/v1`, harness: `` });
    await mount({ kind: `endpoint`, fieldKey: `harness`, values, connection: `together` });
    expect(modelRows()).toEqual([`qwen3:32b`, `llama3.3:70b`]);
    tab(`Lean`)?.click();
    await settle();
    expect(values[`harness`]).toBe(`{"profile":"lean"}`);
    await pickFor(`qwen3:32b`, `Full`);
    expect(parseEndpointHarness(values[`harness`])).toEqual({ profile: `lean`, models: { "qwen3:32b": `strong` } });
    await pickFor(`qwen3:32b`, `As the endpoint`);
    expect(values[`harness`]).toBe(`{"profile":"lean"}`);
});

it(`keeps a model the card sets in reach after the server stops listing it`, async () => {
    served(`ollama`, [`llama3.2:latest`]);
    const values = { baseUrl: `http://host.docker.internal:11434/v1`, harness: `{"models":{"qwen3:32b":"standard"}}` };
    await mount({ kind: `endpoint`, fieldKey: `harness`, values, connection: `ollama` });
    expect(modelRows()).toEqual([`llama3.2:latest`, `qwen3:32b`]);
});
