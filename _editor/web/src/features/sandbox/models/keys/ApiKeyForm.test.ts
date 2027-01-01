// An API key pasted into a provider's card (ApiKeyForm.vue): the cost said before the field, a key that lands handed to the
// page, and a key the vendor lists no models for taken back out rather than left as a dead provider in the picker.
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

const track = jest.fn();
jest.doMock(`../../../../app/analytics`, () => ({ track }));

afterEach(() => {
    track.mockClear();
    held.value = [];
    answerState = `active`;
    add.mockClear();
    remove.mutateAsync.mockClear();
});

const mount = async (provider: string, props: { onAdded?: () => void; first?: boolean } = {}): Promise<HTMLElement> => {
    const { default: ApiKeyForm } = await import(`./ApiKeyForm.vue`);
    return draw(ApiKeyForm, { provider, ...props }, { plugins: [installI18n] });
};

const press = (host: HTMLElement, label: string): void => [...host.querySelectorAll(`button`)].find((button) => button.textContent?.includes(label))!.click();
const flush = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
};

const type = async (host: HTMLElement, key: string): Promise<void> => {
    const field = host.querySelector<HTMLInputElement>(`input[name="providerApiKey"]`)!;
    field.value = key;
    field.dispatchEvent(new Event(`input`));
    await nextTick();
};

it(`adds the key as an endpoint at the vendor's own address, and hands the page what it became`, async () => {
    const added = jest.fn();
    const host = await mount(`claude`, { onAdded: added });
    expect(host.textContent).toContain(`Paid per token to Anthropic`);
    await type(host, `  sk-ant-test-123  `);
    press(host, `Add key`);
    await flush();
    expect(add).toHaveBeenCalledWith({
        id: `anthropic`,
        kind: `endpoint`,
        config: { baseUrl: `https://api.anthropic.com`, protocol: `anthropic`, apiKey: `sk-ant-test-123` },
    });
    expect(added).toHaveBeenCalledWith(expect.any(String), `Anthropic`);
    expect(host.querySelector(`input`)?.value, `the key stayed in the field after it landed`).toBe(``);
});

// Google's key is free until its owner sets up billing, and the form told everybody it was paid per token.
it(`says a key with a free tier costs nothing, and who may read what it sends`, async () => {
    const host = await mount(`gemini`);
    expect(host.textContent).toContain(`Free up to a daily limit until you set up billing. Google may read what a free key sends.`);
    expect(host.textContent).not.toContain(`Paid per token`);
});

it(`reports a key asked for, turned down and taken, with nothing of the key in it`, async () => {
    const host = await mount(`claude`);
    answerState = `error`;
    await type(host, `sk-ant-wrong`);
    press(host, `Add key`);
    await flush();
    answerState = `active`;
    press(host, `Add key`);
    await flush();
    const told = { provider: `claude`, way: `key` };
    expect(track.mock.calls).toEqual([
        [`model_connect_started`, told],
        [`model_connect_failed`, { ...told, reason: `refused` }],
        [`model_connected`, told],
    ]);
});

it(`takes back a key the vendor lists no models for, and says so at the field`, async () => {
    answerState = `error`;
    const added = jest.fn();
    const host = await mount(`claude`, { onAdded: added });
    await type(host, `sk-ant-wrong`);
    press(host, `Add key`);
    await flush();
    expect(remove.mutateAsync).toHaveBeenCalledWith(`anthropic`);
    expect(added).not.toHaveBeenCalled();
    expect(host.querySelector(`[role="alert"]`)?.textContent).toContain(`Anthropic didn't accept this key`);
    expect(host.querySelector<HTMLInputElement>(`input[name="providerApiKey"]`)?.value, `the key to correct was cleared`).toBe(`sk-ant-wrong`);
});

it(`numbers the endpoint a second key becomes`, async () => {
    held.value = [{ id: `anthropic`, status: { state: `active` } }];
    const host = await mount(`claude`);
    await type(host, `sk-ant-second`);
    press(host, `Add key`);
    await flush();
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ id: `anthropic-2`, config: expect.objectContaining({ apiKey: `sk-ant-second` }) }));
});

it.each([
    [`deepseek`, `DeepSeek`, `https://api.deepseek.com/v1`, [`https://api-docs.deepseek.com/quick_start/pricing`, `https://platform.deepseek.com/api_keys`]],
    [`mistral`, `Mistral`, `https://api.mistral.ai/v1`, [`https://mistral.ai/pricing/`, `https://console.mistral.ai/api-keys`]],
] as const)(`opens %s on its first key with pricing and key creation, then uses the existing endpoint flow`, async (vendor, name, baseUrl, links) => {
    const added = jest.fn();
    const host = await mount(vendor, { onAdded: added, first: true });
    expect(host.textContent).toContain(`Billed per token by ${name}`);
    expect(host.textContent, `a form with nothing to go back to offered Cancel`).not.toContain(`Cancel`);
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

it(`keeps the first DeepSeek field open for correction when the key lists no models`, async () => {
    answerState = `pending`;
    const added = jest.fn();
    const host = await mount(`deepseek`, { onAdded: added, first: true });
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
