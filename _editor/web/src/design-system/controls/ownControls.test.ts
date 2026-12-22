import "@intentic/testing/dom";
import { Button, Checkbox, Icon, installUi, ToggleSwitch } from "@intentic/ui";
import { SETTLES, waitFor } from "@intentic/testing/bun";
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

it(`leaves a button to PrimeVue for what only that draws`, () => {
    expect(mount(() => h(Button, { label: `Mail`, badge: `3` })).querySelector(`.p-badge`)?.textContent).toBe(`3`);
});

it(`draws as a link, which says it is off only while it is`, () => {
    const link = (off: boolean) =>
        mount(() => h(Button, { label: `Open`, as: `a`, href: `#there`, tier: `quiet`, disabled: off })).querySelector(`a`);
    expect(link(false)?.getAttribute(`href`)).toBe(`#there`);
    expect(link(false)?.hasAttribute(`disabled`)).toBe(false);
    expect(link(true)?.hasAttribute(`disabled`)).toBe(true);
});

it(`ripples on a press and leaves nothing behind`, async () => {
    const pressed: string[] = [];
    const button = mount(() => h(Button, { label: `Save`, onMousedown: () => pressed.push(`down`) })).querySelector(`button`)!;
    expect(button.querySelector(`.p-ink`)).toBeNull();
    button.dispatchEvent(new MouseEvent(`mousedown`, { bubbles: true }));
    expect([pressed, button.querySelectorAll(`.p-ink-active`).length]).toEqual([[`down`], 1]);
    await waitFor(() => expect(button.querySelector(`.p-ink`)).toBeNull(), SETTLES);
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
