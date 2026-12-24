// What an entry becomes when a control or a model is picked for it: every write is explicit, since the panel has no way to
// show an absence.
import "@intentic/testing/dom";
import { defineComponent, h, nextTick, ref } from "vue";
import { mounting } from "../../../../testing/mounting";

const draw = mounting();

// Stubbed: the model list has its own suite; this stub renders the footer slot and can answer with a pick.
jest.doMock(`../../../chat/models/ModelPicker.vue`, () => ({
    __esModule: true,
    default: defineComponent({
        props: { provider: String, model: String, unpickable: Function },
        emits: [`pick`, `close`],
        setup(props, { emit, slots }) {
            unpickable = props.unpickable as (entry: { provider: string; value: string }) => boolean;
            return () =>
                h(`div`, [
                    h(`button`, { class: `pick-claude`, onClick: () => emit(`pick`, { provider: `claude`, value: `claude-opus-5` }) }, `Claude`),
                    h(`button`, { class: `pick-latest`, onClick: () => emit(`pick`, { provider: `claude`, value: `claude-opus-5`, latest: `Claude Opus 5` }) }, `Opus`),
                    h(`button`, { class: `pick-codex`, onClick: () => emit(`pick`, { provider: `codex`, value: `gpt-5.6` }) }, `Codex`),
                    h(
                        `button`,
                        { class: `pick-gemini`, onClick: () => emit(`pick`, { provider: `gemini`, value: `gemini-3-flash-lite` }) },
                        `Gemini`,
                    ),
                    slots[`footer`]?.(),
                ]);
        },
    }),
}));
let unpickable: ((entry: { provider: string; value: string }) => boolean) | undefined;
// Only used as the floor when adding, where there's no entry to read a provider off.
jest.doMock(`../../../../models/conversations/run/useChat`, () => ({ useChat: () => ({ provider: ref(`claude`), model: ref(`claude-haiku-4-5`) }) }));
const providerCatalogOriginal = { ...(await import("../../../../models/providers/providerCatalog")) };
jest.doMock(`../../../../models/providers/providerCatalog`, () => ({
    ...providerCatalogOriginal,
    // Empty: puts every model on the static effort scale.
    providerModels: ref({}),
    providerDisplayLabel: (provider: string) => provider.toUpperCase(),
    // <ProviderLogo> names it; bun links an ESM import against exactly what this factory returns.
    providerGlyph: () => `cpu`,
    // <ProviderLogo> and the effort ladder ask which sign-in a key is filed under; none of these providers is a key.
    keyedBeside: () => undefined,
}));

// The composer's account rows and their header read accounts off the network; what they draw is their own suite's.
const quietRows = { default: defineComponent({ render: () => h(`span`) }) };
jest.doMock(`../../../chat/accounts/PickerAccounts.vue`, () => quietRows);
jest.doMock(`../../../chat/accounts/PickerStatus.vue`, () => quietRows);
jest.doMock(`../../../chat/accounts/pickerAccounts`, () => ({ usePickerAccounts: () => ({ choosable: ref(true) }) }));

const { default: ModelPinPickerBody } = await import("./ModelPinPickerBody.vue");

const written: unknown[] = [];
const picked: unknown[] = [];

const mount = (props: Record<string, unknown>): HTMLElement =>
    draw(ModelPinPickerBody, { ...props, onConfigure: (pin: unknown) => written.push(pin), onPick: (pin: unknown) => picked.push(pin) });

afterEach(() => {
    written.length = 0;
    picked.length = 0;
    unpickable = undefined;
});

/* The two switches, on the toolbar and not rows: each the app's switch, named by the words of the label it sits in. */
const switchName = (input: HTMLInputElement): string => input.closest(`label`)?.querySelector(`[data-switch-name]`)?.textContent?.trim() ?? ``;
const chip = (host: HTMLElement, label: string): HTMLInputElement =>
    [...host.querySelectorAll<HTMLInputElement>(`input[role="switch"]`)].find((candidate) => switchName(candidate) === label)!;

/* THE CHIP WRITES BOTH OF ITS STATES, and the off one is stored rather than dropped. */
test("switching a chip off stores the off rather than dropping the field", async () => {
    const host = mount({ pin: { provider: `claude`, model: `claude-haiku-4-5`, thinking: true }, knobs: true });
    await nextTick();

    chip(host, `Extended thinking`).click();
    expect(written).toEqual([{ provider: `claude`, model: `claude-haiku-4-5`, thinking: false }]);
});

/* RE-POINTING within the provider keeps every setting; across providers it keeps only the tier. */
test("re-pointing within the provider keeps every knob; across providers it keeps only the tier", async () => {
    const host = mount({ pin: { provider: `codex`, model: `gpt-5.6`, effort: `high`, harness: `claude-code` }, knobs: true });
    await nextTick();

    host.querySelector<HTMLButtonElement>(`.pick-codex`)!.click();
    expect(picked).toEqual([{ provider: `codex`, model: `gpt-5.6`, effort: `high`, harness: `claude-code` }]);

    picked.length = 0;
    host.querySelector<HTMLButtonElement>(`.pick-claude`)!.click();
    expect(picked).toEqual([{ provider: `claude`, model: `claude-opus-5`, effort: `high`, thinking: true }]);
});

// OpenCode carries an effort tier as a model variant, so the tier rides along; it has no thinking switch, so that does not.
test("a Google entry keeps the effort tier its loop honours, and no thinking knob it cannot", async () => {
    const host = mount({ pin: { provider: `claude`, model: `claude-haiku-4-5`, effort: `high`, thinking: false }, knobs: true });
    await nextTick();

    host.querySelector<HTMLButtonElement>(`.pick-gemini`)!.click();
    expect(picked).toEqual([{ provider: `gemini`, model: `gemini-3-flash-lite`, effort: `high` }]);
});

test("a model another entry already holds cannot be pinned twice, but the entry's own can be re-picked", async () => {
    mount({ pin: { provider: `codex`, model: `gpt-5.6` }, knobs: true, taken: [`codex:gpt-5.6`, `claude:claude-opus-5`] });
    await nextTick();

    expect(unpickable?.({ provider: `claude`, value: `claude-opus-5` })).toBe(true);
    expect(unpickable?.({ provider: `codex`, value: `gpt-5.6` })).toBe(false);
    expect(unpickable?.({ provider: `claude`, value: `claude-haiku-4-5` })).toBe(false);
});

/* A SETUP'S ENTRY NAMES THE ACCOUNT THAT PAYS, picked in place on the composer's own account rows. */
describe(`an entry's account`, () => {
    const opus = { provider: `claude`, model: `claude-opus-5` };

    test(`another model of its provider keeps the entry's account, another provider's drops it`, async () => {
        const host = mount({ pin: { ...opus, model: `claude-sonnet-5`, account: `work` }, knobs: true, accounts: true });
        await nextTick();

        host.querySelector<HTMLButtonElement>(`.pick-claude`)!.click();
        expect(picked.at(-1)).toMatchObject({ ...opus, account: `work` });
        host.querySelector<HTMLButtonElement>(`.pick-codex`)!.click();
        expect(picked.at(-1)).toEqual(expect.not.objectContaining({ account: expect.anything() }));
    });
});

// A line's row puts the entry on the latest of its line, and a release's own row takes it off; how it runs stays.
test("picking a line keeps the entry following it, and picking a release pins that release", async () => {
    const host = mount({ pin: { provider: `claude`, model: `claude-haiku-4-5`, effort: `high`, account: `work` }, knobs: true });
    await nextTick();
    host.querySelector<HTMLButtonElement>(`.pick-latest`)!.click();
    expect(picked).toEqual([{ provider: `claude`, model: `claude-opus-5`, latest: true, effort: `high`, account: `work` }]);

    const following = mount({ pin: { provider: `claude`, model: `claude-opus-5`, latest: true, effort: `high` }, knobs: true });
    await nextTick();
    // A knob is the entry's, not the model's: changing one leaves it on its line.
    chip(following, `Extended thinking`).click();
    expect(written.at(-1)).toMatchObject({ model: `claude-opus-5`, latest: true });
    following.querySelector<HTMLButtonElement>(`.pick-claude`)!.click();
    expect(picked.at(-1)).toEqual({ provider: `claude`, model: `claude-opus-5`, effort: `high` });
});
