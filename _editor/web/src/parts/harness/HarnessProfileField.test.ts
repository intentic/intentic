// "Runs as" on an endpoint's and a local model's card form: a pick writes the one field the card stores it in (a local
// model's profile, an endpoint's JSON text), Auto writes nothing, the line under the choice follows the pick, and a
// connected endpoint lists its models, each with a pick of its own over the endpoint's.
import "@intentic/testing/dom";
import { parseEndpointHarness } from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick, reactive } from "vue";

const { queryClient } = await import("../../lib/queryPersistence");
const { activeSandboxScope, SANDBOX_SCOPE } = await import("../../client/sandbox/scope/useSandboxScope");
const { default: HarnessProfileField } = await import("./HarnessProfileField.vue");

let app: App | undefined;
const mount = async (props: { kind: `endpoint` | `localmodel`; fieldKey: string; values: Record<string, string>; connection?: string }): Promise<void> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(HarnessProfileField, props) });
    app.use(PrimeVue);
    app.use(VueQueryPlugin, { queryClient });
    app.provide(SANDBOX_SCOPE, activeSandboxScope);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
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
    queryClient.setQueryData<{ models: Model[]; default: string }>(activeSandboxScope.key(`endpoints.models`, { id }), {
        models: models.map((model) => ({ id: model, label: model })),
        default: models[0] ?? ``,
    });
};

const tab = (label: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll<HTMLButtonElement>(`[data-harness-choice] [role="tab"]`)].find((button) => button.textContent?.trim() === label);
const line = (): string => document.body.querySelector(`[data-harness-line]`)?.textContent?.trim() ?? ``;
const modelRows = (): string[] => [...document.body.querySelectorAll<HTMLElement>(`[data-model-profile]`)].map((row) => row.dataset[`modelProfile`] ?? ``);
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

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    queryClient.clear();
});

describe(`a local model's Runs as`, () => {
    it(`writes the profile picked, nothing for Auto, and says what each runs it on`, async () => {
        const values = reactive<Record<string, string>>({ model: `unsloth/Qwen3.5-9B-GGUF/Qwen3.5-9B-Q4_K_M.gguf`, profile: `` });
        await mount({ kind: `localmodel`, fieldKey: `profile`, values });

        expect(line()).toMatch(/^Auto runs it Lean/u);
        tab(`Standard`)?.click();
        await settle();
        expect(values[`profile`]).toBe(`standard`);
        expect(line()).toMatch(/^Shorter instructions and no tool search/u);
        tab(`Auto`)?.click();
        await settle();
        expect(values[`profile`]).toBe(``);
    });
});

describe(`an endpoint's Runs as`, () => {
    it(`writes the endpoint's own pick into its JSON, and one per model it lists`, async () => {
        served(`together`, [`qwen3:32b`, `llama3.3:70b`]);
        const values = reactive<Record<string, string>>({ baseUrl: `https://api.together.xyz/v1`, harness: `` });
        await mount({ kind: `endpoint`, fieldKey: `harness`, values, connection: `together` });

        expect(line()).toMatch(/^Auto runs it Standard/u);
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
        const values = reactive<Record<string, string>>({ baseUrl: `http://host.docker.internal:11434/v1`, harness: `{"models":{"qwen3:32b":"standard"}}` });
        await mount({ kind: `endpoint`, fieldKey: `harness`, values, connection: `ollama` });

        expect(line()).toMatch(/^Auto runs it Lean/u);
        expect(modelRows()).toEqual([`llama3.2:latest`, `qwen3:32b`]);
        expect(document.body.querySelector(`[data-model-profile="qwen3:32b"]`)?.textContent).toContain(`not listed now`);
    });

    it(`lists no models for a server with one, nor for a connection not added yet`, async () => {
        served(`lmstudio`, [`gemma-4-12b`]);
        await mount({ kind: `endpoint`, fieldKey: `harness`, values: reactive({ baseUrl: `http://localhost:1234/v1`, harness: `` }), connection: `lmstudio` });
        expect(document.body.querySelector(`[data-model-profiles]`)).toBeNull();
        app?.unmount();
        document.body.innerHTML = ``;

        await mount({ kind: `endpoint`, fieldKey: `harness`, values: reactive({ baseUrl: ``, harness: `` }) });
        expect(document.body.querySelector(`[data-harness-choice]`)).not.toBeNull();
        expect(document.body.querySelector(`[data-model-profiles]`)).toBeNull();
    });
});
