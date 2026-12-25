import "@intentic/testing/dom";
import { Button, Checkbox, Icon, installUi, ToggleSwitch } from "@intentic/ui";
import PrimeButton from "../../../../ui/src/components/primitives/PrimeButton.vue";
import { type App, type Component, createApp, defineComponent, h, nextTick, ref, type Slots } from "vue";

// The button, the switch and the tick box are the kit's own elements in PrimeVue's classes (Button.vue says why). Pinned:
// the button wears exactly the classes and attributes PrimeVue's own would, and all three behave as PrimeVue's did.

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

const mount = (render: () => unknown): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp(defineComponent(() => () => h(`div`, [render()].flat() as never)));
    installUi(app);
    app.mount(el);
    return el.firstElementChild as HTMLElement;
};

// PrimeVue's own marks, which nothing reads: its data attributes, and the ink it kept in every button.
const MARK = /^(?:data-p|pc\d|pd\d)/u;
const drawing = (root: Element): string => {
    const lines: string[] = [];
    for (const el of root.querySelectorAll(`*`)) {
        if (!el.classList.contains(`p-ink`)) {
            const marks = [...el.attributes]
                .filter((mark) => !MARK.test(mark.name) && mark.name !== `class`)
                .map((mark) => `${mark.name}=${mark.value}`);
            lines.push([el.tagName, [...el.classList].toSorted().join(`.`), ...marks.toSorted()].join(` `));
        }
    }
    return `${lines.join(`\n`)}\n${root.textContent ?? ``}`;
};

const glyph = (): unknown => h(Icon, { name: `check` });
const LOOKS: readonly Record<string, unknown>[] = [
    ...[`accent`, `boring`, `quiet`, `loud`].flatMap((tier) => [undefined, `danger`, `warning`, `success`].map((tone) => ({ tier, tone }))),
    ...[{ disabled: true }, { disabled: `` }, { loading: true }, { size: `small` }, { size: `large` }, { gilded: true }, { thumb: true }].map(
        (more) => ({ tier: `boring`, ...more }),
    ),
    // An installed extension's, from before tiers: PrimeVue's own props are its look.
    { severity: `secondary`, text: true },
    { severity: `danger`, outlined: `` },
    { link: true },
    { rounded: true, raised: true },
    { variant: `text` },
    { fluid: true, plain: true },
    { tier: `quiet`, type: `submit`, class: `w-full`, style: `color: red`, title: `t`, "data-test": `z`, "aria-expanded": false },
];
const SHAPES: readonly { readonly props: Record<string, unknown>; readonly slots: Record<string, () => unknown> }[] = [
    { props: { label: `Save` }, slots: {} },
    { props: { label: `Next`, "icon-pos": `right` }, slots: { icon: glyph } },
    { props: { label: `Up`, icon: `mark`, iconPos: `top` }, slots: {} },
    { props: { "aria-label": `Close` }, slots: { icon: glyph } },
    { props: {}, slots: { default: () => [glyph(), ` Words`] } },
];

it(`draws a button as PrimeVue's own does, whatever it is asked for`, () => {
    const asked = SHAPES.flatMap(({ props, slots }) => LOOKS.map((look) => ({ props: { ...props, ...look }, slots: slots as unknown as Slots })));
    // One page of all of them: an app for each took longer than a test may.
    const drawnBy = (button: Component): readonly string[] => {
        const page = mount(() => asked.map((one) => h(`p`, [h(button, one.props, one.slots)])));
        const seen = [...page.children].map(drawing);
        app?.unmount();
        app = undefined;
        return seen;
    };
    expect(drawnBy(Button)).toEqual(drawnBy(PrimeButton));
});

it(`draws as a link, which says it is off only while it is`, () => {
    const link = (off: boolean) =>
        mount(() => h(Button, { label: `Open`, as: `a`, href: `#there`, tier: `quiet`, disabled: off })).querySelector(`a`);
    expect(link(false)?.getAttribute(`href`)).toBe(`#there`);
    expect(link(false)?.hasAttribute(`disabled`)).toBe(false);
    expect(link(true)?.hasAttribute(`disabled`)).toBe(true);
});

it(`shows a switch's press at once, tells the caller, and takes what the caller says next`, async () => {
    const told: boolean[] = [];
    const on = ref(false);
    const off = ref(false);
    const root = mount(() =>
        h(ToggleSwitch, {
            modelValue: on.value,
            disabled: off.value,
            inputId: `wifi`,
            "aria-label": `Wi-Fi`,
            class: `ui-switch-sm`,
            "onUpdate:modelValue": (value: boolean) => told.push(value),
        }),
    );
    const input = root.querySelector<HTMLInputElement>(`#wifi`)!;
    const plate = (): string[] => [...root.querySelector(`.p-toggleswitch`)!.classList].toSorted();
    expect([input.getAttribute(`role`), input.getAttribute(`aria-label`)]).toEqual([`switch`, `Wi-Fi`]);
    input.click();
    await nextTick();
    expect([told, input.checked, input.getAttribute(`aria-checked`)]).toEqual([[true], true, `true`]);
    expect(plate()).toEqual([`p-component`, `p-toggleswitch`, `p-toggleswitch-checked`, `ui-switch-sm`]);
    on.value = true;
    await nextTick();
    on.value = false;
    off.value = true;
    await nextTick();
    expect(input.checked).toBe(false);
    input.click();
    await nextTick();
    expect([told, plate()]).toEqual([[true], [`p-component`, `p-disabled`, `p-toggleswitch`, `ui-switch-sm`]]);
});

it(`ticks a box over a list of values, and takes a half-ticked one to on`, async () => {
    const lists: unknown[] = [];
    const list = ref<readonly string[]>([`a`]);
    const partly = ref(true);
    const heard = (next: string[]): void => {
        lists.push(next);
        list.value = next;
    };
    const root = mount(() => [
        h(Checkbox, { modelValue: list.value, value: `b`, "onUpdate:modelValue": heard }),
        h(Checkbox, {
            binary: true,
            modelValue: false,
            indeterminate: partly.value,
            "onUpdate:indeterminate": (next: boolean) => (partly.value = next),
            "onUpdate:modelValue": (next: boolean) => lists.push(next),
        }),
    ]);
    const [entry, half] = [...root.querySelectorAll(`input`)] as [HTMLInputElement, HTMLInputElement];
    expect([entry.checked, half.checked, half.indeterminate]).toEqual([false, false, true]);
    entry.click();
    await nextTick();
    entry.click();
    await nextTick();
    half.click();
    await nextTick();
    expect(lists).toEqual([[`a`, `b`], [`a`], true]);
    expect([half.checked, half.indeterminate]).toEqual([true, false]);
});

it(`disables clicks while loading on both Button and PrimeButton, and forwards PrimeButton asChild slot props`, async () => {
    const clicks = jest.fn();
    const root = mount(() => [
        h(Button, { label: `Delete`, tier: `accent`, loading: true, onClick: clicks }),
        h(PrimeButton, { label: `Delete`, tier: `accent`, loading: ``, onClick: clicks }),
        h(
            PrimeButton,
            { asChild: true, tier: `boring` },
            {
                default: (slotProps: { class?: unknown; a11yAttrs?: Record<string, unknown> }) =>
                    h(`a`, { class: slotProps.class, "data-a11y": String(slotProps.a11yAttrs !== undefined) }, `Custom`),
            },
        ),
    ]);
    const buttons = [...root.querySelectorAll(`button`)];
    expect(buttons[0]!.disabled).toBe(true);
    expect(buttons[1]!.disabled).toBe(true);
    expect(buttons[1]!.getAttribute(`aria-busy`)).toBe(`true`);
    buttons[0]!.click();
    buttons[1]!.click();
    expect(clicks).not.toHaveBeenCalled();

    const custom = root.querySelector(`a`)!;
    expect(custom.className).toContain(`p-button`);
    expect(custom.getAttribute(`data-a11y`)).toBe(`true`);
});

it(`enforces readonly and reconciles ToggleSwitch and Checkbox when a refused async save clears disabled`, async () => {
    const on = ref(false);
    const saving = ref(false);
    const root = mount(() => [
        h(ToggleSwitch, {
            modelValue: on.value,
            disabled: saving.value,
            "aria-label": `Async switch`,
            "onUpdate:modelValue": () => {
                // Simulates a save that starts (disabled=true) then throws without flipping `on`.
                saving.value = true;
            },
        }),
        h(ToggleSwitch, { modelValue: false, readonly: true, "aria-label": `Locked switch` }),
        h(Checkbox, { modelValue: false, binary: true, readonly: true, "aria-label": `Locked check` }),
    ]);
    const [asyncInput, roSwitch, roCheck] = [...root.querySelectorAll<HTMLInputElement>(`input`)];
    asyncInput!.click();
    await nextTick();
    expect(asyncInput!.checked).toBe(true);
    expect(saving.value).toBe(true);
    // Save fails and re-enables the switch while `on` stayed false -> snaps back to false.
    saving.value = false;
    await nextTick();
    expect(asyncInput!.checked).toBe(false);
    expect(asyncInput!.getAttribute(`aria-checked`)).toBe(`false`);

    // Readonly switch and checkbox stay unchecked on click.
    roSwitch!.click();
    roCheck!.click();
    await nextTick();
    expect(roSwitch!.checked).toBe(false);
    expect(roSwitch!.getAttribute(`aria-checked`)).toBe(`false`);
    expect(roCheck!.checked).toBe(false);
});
