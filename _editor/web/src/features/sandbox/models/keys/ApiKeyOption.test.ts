// An API key beside a provider's sign-in (ApiKeyOption.vue): one quiet line until asked for, the cost said before the
// field, and a key the vendor lists no models for taken back out rather than left as a dead provider in the picker.
import "@intentic/testing/dom";
import { defineComponent, h, nextTick, ref } from "vue";
import { ui as recipes } from "@intentic/ui/recipes";
import { installI18n } from "@intentic/ui/i18n";
import { mounting } from "../../../../testing/mounting";

const draw = mounting();

interface Held {
    id: string;
    status: { state: string };
}
const held = ref<Held[]>([]);
let answerState = `active`;
const add = jest.fn(async (input: { id: string }) => void held.value.push({ id: input.id, status: { state: answerState } }));
const remove = { mutateAsync: jest.fn(async (id: string) => void (held.value = held.value.filter((entry) => entry.id !== id))) };
const refetch = jest.fn(async () => ({ data: { capabilities: held.value } }));

jest.doMock(`../../../../models/capabilities/useCapabilities`, () => ({ useCapabilities: () => ({ capabilities: held, add, remove, refetch }) }));
jest.doMock(`../../../../models/conversations/accounts/useChat-accounts`, () => ({ refreshConnections: jest.fn(async () => undefined) }));
jest.doMock(`@intentic/ui`, () => ({
    ui: recipes,
    Icon: defineComponent({ render: () => h(`i`) }),
    // What it asks and when is design-system/overlays/leaveAsk.test.ts's.
    LeaveAsk: defineComponent({ render: () => null }),
    RowNote: defineComponent({ setup: (_props, { slots }) => () => h(`div`, slots[`default`]?.()) }),
    Button: defineComponent({
        props: { label: String, disabled: Boolean, loading: Boolean },
        emits: [`click`],
        setup: (props, { emit }) => () => h(`button`, { disabled: props.disabled, onClick: () => emit(`click`) }, props.label),
    }),
}));

afterEach(() => {
    held.value = [];
    answerState = `active`;
    add.mockClear();
    remove.mutateAsync.mockClear();
});

const mount = async (provider: string, onAdded?: (endpoint: string, label: string) => void, another = false): Promise<HTMLElement> => {
    const { default: ApiKeyOption } = await import(`./ApiKeyOption.vue`);
    return draw(ApiKeyOption, { provider, onAdded, another }, { plugins: [installI18n] });
};

const press = (host: HTMLElement, label: string): void => [...host.querySelectorAll(`button`)].find((button) => button.textContent?.includes(label))!.click();
const flush = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
};

const openWithKey = async (host: HTMLElement, key: string): Promise<void> => {
    press(host, `Use an API key from Anthropic instead`);
    await nextTick();
    const field = host.querySelector<HTMLInputElement>(`input[name="providerApiKey"]`)!;
    field.value = key;
    field.dispatchEvent(new Event(`input`));
    await nextTick();
};

it(`adds the key as an endpoint at the vendor's own address, and hands the page what it became`, async () => {
    const added = jest.fn();
    const host = await mount(`claude`, added);
    await openWithKey(host, `  sk-ant-test-123  `);
    press(host, `Add key`);
    await flush();
    expect(add).toHaveBeenCalledWith({
        id: `anthropic`,
        kind: `endpoint`,
        config: { baseUrl: `https://api.anthropic.com`, protocol: `anthropic`, apiKey: `sk-ant-test-123` },
    });
    expect(added).toHaveBeenCalledWith(expect.any(String), `Anthropic`);
    expect(host.querySelector(`input`), `the form stayed open after the key landed`).toBeNull();
});

it(`takes back a key the vendor lists no models for, and says so at the field`, async () => {
    answerState = `error`;
    const added = jest.fn();
    const host = await mount(`claude`, added);
    await openWithKey(host, `sk-ant-wrong`);
    press(host, `Add key`);
    await flush();
    expect(remove.mutateAsync).toHaveBeenCalledWith(`anthropic`);
    expect(added).not.toHaveBeenCalled();
    expect(host.querySelector(`[role="alert"]`)?.textContent).toContain(`Anthropic didn't accept this key`);
    expect(host.querySelector<HTMLInputElement>(`input[name="providerApiKey"]`)?.value, `the key to correct was cleared`).toBe(`sk-ant-wrong`);
});

it(`offers one more key on a card that holds one, and numbers the endpoint it becomes`, async () => {
    held.value = [{ id: `anthropic`, status: { state: `active` } }];
    const host = await mount(`claude`, undefined, true);
    expect(host.textContent?.trim()).toBe(`Add another Anthropic API key`);
    press(host, `Add another Anthropic API key`);
    await nextTick();
    const field = host.querySelector<HTMLInputElement>(`input[name="providerApiKey"]`)!;
    field.value = `sk-ant-second`;
    field.dispatchEvent(new Event(`input`));
    await nextTick();
    press(host, `Add key`);
    await flush();
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ id: `anthropic-2`, config: expect.objectContaining({ apiKey: `sk-ant-second` }) }));
});

it.each([
    [`deepseek`, `DeepSeek`, `https://api.deepseek.com/v1`, [`https://api-docs.deepseek.com/quick_start/pricing`, `https://platform.deepseek.com/api_keys`]],
    [`mistral`, `Mistral`, `https://api.mistral.ai/v1`, [`https://mistral.ai/pricing/`, `https://console.mistral.ai/api-keys`]],
] as const)(`opens %s on its first key with pricing and key creation, then uses the existing endpoint flow`, async (vendor, name, baseUrl, links) => {
    const added = jest.fn();
    const host = await mount(vendor, added);
    expect(host.textContent).toContain(`Billed per token by ${name}`);
    expect([...host.querySelectorAll(`a`)].map((link) => link.href)).toEqual([...links]);
    const field = host.querySelector<HTMLInputElement>(`input[type="password"]`)!;
    field.value = `  fixture-key  `;
    field.dispatchEvent(new Event(`input`));
    await nextTick();
    press(host, `Add key`);
    await flush();
    expect(add).toHaveBeenCalledWith({
        id: vendor,
        kind: `endpoint`,
        config: { baseUrl, protocol: `openai`, apiKey: `fixture-key` },
    });
    expect(added).toHaveBeenCalledWith(`endpoint/${vendor}`, name);
    expect(field.value).toBe(``);
});

it(`folds additional DeepSeek keys until asked`, async () => {
    const host = await mount(`deepseek`, undefined, true);
    expect(host.querySelector(`input`)).toBeNull();
    expect(host.textContent?.trim()).toBe(`Add another DeepSeek API key`);
});

it(`keeps the first DeepSeek field open for correction when the key lists no models`, async () => {
    answerState = `pending`;
    const added = jest.fn();
    const host = await mount(`deepseek`, added);
    const field = host.querySelector<HTMLInputElement>(`input[type="password"]`)!;
    field.value = `wrong-key`;
    field.dispatchEvent(new Event(`input`));
    await nextTick();
    press(host, `Add key`);
    await flush();
    expect(remove.mutateAsync).toHaveBeenCalledWith(`deepseek`);
    expect(added).not.toHaveBeenCalled();
    expect(host.querySelector(`[role="alert"]`)?.textContent).toContain(`DeepSeek didn't accept this key`);
    expect(field.value).toBe(`wrong-key`);
});
