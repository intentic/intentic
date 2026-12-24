import type { SecretInventoryEntry } from "@intentic/sandbox-contract/schemas/secrets";
import PrimeVue from "primevue/config";
import { type Component, defineComponent, h, nextTick } from "vue";
import { type SecretRow, secretRow } from "../features/sandbox/secrets/secretRows";
import { mounting } from "./mounting";

// The panel a secret's setting is changed in, drawn in place while open: what it offers and what its Save sends are what
// a fact's suite pins; anchoring it to the value and swapping it for a sheet on a phone are the overlay's own business,
// tested where it lives. Its Save and Cancel are plain buttons named as the real ones are.
export const SecretPopoverStub = defineComponent({
    name: `SecretPopover`,
    props: {
        modelValue: { type: Boolean, required: true },
        header: { type: String, required: true },
        canSave: { type: Boolean, default: true },
        bare: { type: Boolean, default: false },
        saving: { type: Boolean, default: false },
        error: { type: Object, default: undefined },
    },
    emits: [`update:modelValue`, `save`],
    setup: (props, { slots, emit }) => () =>
        props.modelValue
            ? h(`div`, { "data-popover": props.header }, [
                  slots[`default`]?.(),
                  props.bare
                      ? null
                      : h(`button`, { type: `button`, onClick: () => emit(`update:modelValue`, false) }, `Cancel`),
                  props.bare ? null : h(`button`, { type: `button`, disabled: !props.canSave, onClick: () => emit(`save`) }, `Save`),
              ])
            : null,
});

/** A row built the way the Secrets view builds its rows, so it carries exactly what the view would hand a component. */
export const rowWith = (entry: Partial<SecretInventoryEntry> = {}): SecretRow =>
    secretRow({ key: `GITHUB_TOKEN`, kind: `env`, status: `set`, storedAt: `the sandbox`, revealable: true, ...entry }, { capabilities: [], extensions: [] });

/** Lets a save's awaited answer reach the template. */
export const settled = async (): Promise<void> => {
    await Promise.resolve();
    await nextTick();
};

/** The mount a secret's suite presses through: call it once at the top of the file, after the suite's mocks. */
export const secretMounting = () => {
    const mount = mounting();
    return (component: Component, props: Record<string, unknown>) => {
        const el = mount(component, props, { plugins: [(app) => app.use(PrimeVue)] });
        const found = <T>(element: T | null | undefined, what: string): T => {
            if (element === null || element === undefined) {
                throw new Error(`nothing here is ${what}`);
            }
            return element;
        };
        const button = (label: string): HTMLButtonElement =>
            found([...el.querySelectorAll(`button`)].find((candidate) => candidate.textContent?.trim() === label), `a "${label}" button`);
        const press = async (selector: string): Promise<void> => {
            found(el.querySelector<HTMLButtonElement>(selector), selector).click();
            await nextTick();
        };
        // One of the panel's answers, by its title.
        const choose = async (title: string): Promise<void> => {
            const radios = [...el.querySelectorAll<HTMLButtonElement>(`[role="radio"]`)];
            found(radios.find((radio) => radio.textContent?.includes(title)), `a "${title}" choice`).click();
            await nextTick();
        };
        const fill = async (text: string, within = ``): Promise<HTMLInputElement> => {
            const input = found(el.querySelector<HTMLInputElement>(`${within} input:not([role])`), `a text box ${within}`);
            input.value = text;
            input.dispatchEvent(new Event(`input`));
            await nextTick();
            return input;
        };
        // Typed and entered, as a list takes one more.
        const add = async (text: string, within = ``): Promise<void> => {
            (await fill(text, within)).form?.dispatchEvent(new Event(`submit`, { cancelable: true }));
            await nextTick();
        };
        const save = async (): Promise<void> => {
            button(`Save`).click();
            await settled();
        };
        const chips = (): (string | undefined)[] => [...el.querySelectorAll(`.ui-chip`)].map((chip) => chip.textContent?.trim());
        return { el, button, press, choose, fill, add, save, chips };
    };
};
