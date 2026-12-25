// A secret need's card: the value is kept in the sandbox unless the person picks a computer whose keyring answers, asking
// each time unless they pick another share; a paste loses its whitespace, a value with lines is kept exactly.
import "@intentic/testing/dom";
import type { SecretNeed } from "@intentic/sandbox-contract/schemas/needs";
import type { SandboxKeyring } from "@intentic/sandbox-contract/schemas/secrets";
import { waitFor } from "@intentic/testing/bun";
import { computed, defineComponent, h, nextTick, ref } from "vue";
import { buttonOf, needCards } from "../../testing/needCard";

const { answer, draw } = needCards();
const provideSecret = { mutateAsync: jest.fn(async (_input: { id: string; value: string; keepOn?: { device: string; mode: string } }): Promise<void> => undefined) };
jest.doMock(`../../models/needs/useNeeds`, () => ({ useNeeds: () => ({ provideSecret, answer }) }));
const keyrings = ref<SandboxKeyring[]>([]);
jest.doMock(`../capabilities/connect/secrets/useKeyrings`, () => ({
    useKeyrings: () => ({ keyrings, online: computed(() => keyrings.value.filter((keyring) => keyring.online)) }),
}));
const say = jest.fn((_message: string) => undefined);
jest.doMock(`../../workbench/notifications/notifications`, () => ({ useNotifications: () => ({ say }) }));
// The masked field is its own component with its own suite; here it is only somewhere to type.
jest.doMock(`../../parts/capabilities/SecretField.vue`, () => ({
    default: defineComponent({
        props: { modelValue: { type: String, default: `` }, multiline: Boolean },
        emits: [`update:modelValue`],
        setup: (props, { emit }) => () =>
            h(props.multiline ? `textarea` : `input`, {
                type: props.multiline ? undefined : `password`,
                value: props.modelValue,
                onInput: (event: Event) => {
                    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
                        emit(`update:modelValue`, event.target.value);
                    }
                },
            }),
    }),
}));
const { default: NeedSecretBody } = await import("./NeedSecretBody.vue");

const SUBJECT: SecretNeed = { kind: `secret`, name: `VPN_PASSWORD` };
const ROG: SandboxKeyring = { machine: `rog`, online: true, locked: false, shared: 0 };
const mount = (subject: SecretNeed = SUBJECT) => {
    const el = draw(NeedSecretBody, subject);
    const field = el.querySelector<HTMLInputElement | HTMLTextAreaElement>(`input[type="password"], textarea`)!;
    const typeValue = async (text: string): Promise<void> => {
        field.value = text;
        field.dispatchEvent(new Event(`input`));
        await nextTick();
    };
    const enter = (init: KeyboardEventInit = {}): void =>
        void field.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true, cancelable: true, ...init }));
    const press = async (label: string): Promise<void> => {
        buttonOf(el, label)?.click();
        await nextTick();
    };
    return { el, typeValue, enter, press };
};
const saved = async () => {
    await waitFor(() => expect(provideSecret.mutateAsync).toHaveBeenCalledTimes(1));
    return provideSecret.mutateAsync.mock.calls[0]?.[0];
};

beforeEach(() => {
    provideSecret.mutateAsync.mockClear();
    say.mockClear();
    keyrings.value = [];
});

it("saves from Enter in the field, trimmed, since a paste drags whitespace along", async () => {
    const { typeValue, enter } = mount();
    await typeValue(`  hunter2\n`);
    enter();
    expect(await saved()).toEqual({ id: `need-1`, value: `hunter2` });
});

it("keeps a multi-line value exactly, and saves it only from Ctrl+Enter, leaving Enter to break its lines", async () => {
    const env = `# dev\nAPI_KEY='abc def'\nDB_URL=postgres://u:***@h/db\n`;
    const { typeValue, enter } = mount({ kind: `secret`, name: `DEV_ENV`, multiline: true });
    await typeValue(env);
    enter();
    await nextTick();
    expect(provideSecret.mutateAsync).not.toHaveBeenCalled();
    enter({ ctrlKey: true });
    expect(await saved()).toEqual({ id: `need-1`, value: env });
});

it("keeps it in the sandbox unless a computer is picked, whatever keyrings come while the card is open", async () => {
    keyrings.value = [{ machine: `rog`, online: false, shared: 0 }];
    const { el, typeValue, press } = mount();
    expect(el.querySelector(`[data-keep-on]`)).toBeNull();
    await typeValue(`hunter2`);
    keyrings.value = [{ ...ROG, setUp: true }];
    await nextTick();
    expect(el.querySelector(`[data-keep-on]`)).not.toBeNull();
    await press(`Save`);
    expect(await saved()).toEqual({ id: `need-1`, value: `hunter2` });
});

it("keeps it on the computer picked, asking each time", async () => {
    keyrings.value = [ROG];
    const { typeValue, press } = mount();
    await press(`Keep it on my computer`);
    await typeValue(`hunter2`);
    await press(`Save`);
    expect(await saved()).toEqual({ id: `need-1`, value: `hunter2`, keepOn: { device: `rog`, mode: `each-use` } });
    expect(say).not.toHaveBeenCalled();
});

it("says a locked computer holds it from its next unlock, before the press and after it", async () => {
    keyrings.value = [ROG, { ...ROG, machine: `omen`, locked: true }];
    const { el, typeValue, press } = mount();
    await press(`Keep it on my computer`);
    await press(`omen`);
    await press(`While I'm at the computer`);
    expect(el.textContent).toContain(`omen is locked: the value waits there until its keyring is next unlocked.`);
    await typeValue(`hunter2`);
    await press(`Save`);
    expect(await saved()).toEqual({ id: `need-1`, value: `hunter2`, keepOn: { device: `omen`, mode: `while-here` } });
    await waitFor(() => expect(say).toHaveBeenCalledWith(`Sent to omen. It waits there until its keyring is next unlocked.`));
});
