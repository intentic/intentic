import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { nextTick, reactive } from "vue";
import { mounting } from "../../testing/mounting";

const set = jest.fn(async (_input: { key: string; value: string }) => undefined);
const setCapability = jest.fn(async (_input: { id: string; value: string }) => undefined);
jest.doMock(`../../models/capabilities/useSecrets`, () => ({ useSecrets: () => ({ set: { mutateAsync: set } }) }));
jest.doMock(`../../models/capabilities/useCapabilities`, () => ({ useCapabilitySecret: () => ({ mutateAsync: setCapability }) }));

const { default: SecretField } = await import(`./SecretField.vue`);

const mount = mounting();

const fieldOf = async (typed: string, props: { multiline?: boolean; collect?: boolean } = {}) => {
    const given = reactive<Record<string, unknown> & { modelValue: string }>({
        secretKey: `DEMO_KEY`,
        ...props,
        modelValue: ``,
        "onUpdate:modelValue": (value: string) => {
            given.modelValue = value;
        },
    });
    const host = mount(SecretField, given);
    const input = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`input, textarea`)!;
    input.value = typed;
    input.dispatchEvent(new Event(`input`));
    await nextTick();
    /** Whether the field took the press for itself. */
    const enter = (held: KeyboardEventInit = {}): boolean =>
        !input.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true, cancelable: true, ...held }));
    return { host, input, given, enter };
};

beforeEach(() => {
    set.mockClear();
    setCapability.mockClear();
});

it(`saves a value on Enter, trimmed, and lets go of it`, async () => {
    const { given, enter } = await fieldOf(`  token-value \n`);
    enter();
    await waitFor(() => expect(given.modelValue).toBe(``));
    expect(set.mock.calls).toEqual([[{ key: `DEMO_KEY`, value: `token-value` }]]);
    expect(setCapability).not.toHaveBeenCalled();
});

it(`saves a multiline value on Ctrl+Enter as it was pasted, leaving Enter to break its lines`, async () => {
    const pasted = `KEY=value-one\nOTHER=value-two\n`;
    const { enter } = await fieldOf(pasted, { multiline: true });
    expect(enter()).toBe(false);
    expect(set).not.toHaveBeenCalled();
    enter({ ctrlKey: true });
    await waitFor(() => expect(set.mock.calls).toEqual([[{ key: `DEMO_KEY`, value: pasted }]]));
});

it(`masks a value until it is shown`, async () => {
    const show = async (host: HTMLElement): Promise<void> => {
        host.querySelector<HTMLButtonElement>(`button[aria-label="Show value"]`)!.click();
        await nextTick();
    };
    const line = await fieldOf(`token-value`);
    expect(line.input.type).toBe(`password`);
    await show(line.host);
    expect(line.input.type).toBe(`text`);
    const lines = await fieldOf(`one\ntwo`, { multiline: true });
    expect(lines.input.classList.contains(`blur-mask`)).toBe(true);
    await show(lines.host);
    expect(lines.input.classList.contains(`blur-mask`)).toBe(false);
});

it(`leaves Enter to the form around it where it only collects, writing no secret itself`, async () => {
    const { given, enter } = await fieldOf(`collected-value`, { collect: true });
    expect(enter()).toBe(false);
    expect(given.modelValue).toBe(`collected-value`);
    expect(set).not.toHaveBeenCalled();
    expect(setCapability).not.toHaveBeenCalled();
});
