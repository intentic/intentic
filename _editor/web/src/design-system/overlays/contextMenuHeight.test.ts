import "@intentic/testing/dom";
import { ContextMenu } from "@intentic/ui";
import type { MenuItem } from "primevue/menuitem";
import PrimeVue from "primevue/config";
import { h, nextTick, ref } from "vue";
import { mounting } from "../../testing/mounting";

// A menu is only as tall as the screen has room for: PrimeVue flips the whole box and then clamps it to the top, so
// an uncapped model longer than the viewport (the workspace scope chip lists every conversation in the fleet) runs
// off the bottom edge with its last rows unreachable. The cap has to be on the list, which scrolls, not on the model.

const model: MenuItem[] = Array.from({ length: 60 }, (_, index) => ({ label: `Conversation ${index}` }));

const draw = mounting();
const openAt = async (clientY: number): Promise<HTMLElement> => {
    const menu = ref<{ show: (event: Event) => void } | undefined>();
    draw(() => h(ContextMenu, { ref: menu, model }), {}, { plugins: [(app) => app.use(PrimeVue)] });
    menu.value?.show(new MouseEvent(`click`, { bubbles: true, clientY }));
    await nextTick();
    await nextTick();
    return document.querySelector<HTMLElement>(`.p-contextmenu-root-list`)!;
};

it(`keeps a menu opened near the top inside the room below it`, async () => {
    const list = await openAt(40);
    // window.innerHeight is jsdom's 768: 768 - 40 below the click, less the edge gap.
    expect(list.style.maxHeight).toBe(`720px`);
    // The cap only hides rows unless the list itself scrolls.
    expect(list.classList.contains(`overflow-y-auto`)).toBe(true);
});

it(`keeps a menu opened near the bottom inside the room above it, where PrimeVue flips it`, async () => {
    const list = await openAt(700);
    expect(list.style.maxHeight).toBe(`692px`);
});

it(`renders submenu check gutters, aria-checked, and clamps minWidth to the viewport`, async () => {
    const nested: MenuItem[] = [
        { label: `Plain root` },
        { label: `Options`, items: [{ label: `Enabled`, checked: true }] },
    ];
    const menu = ref<{ show: (event: Event) => void } | undefined>();
    draw(() => h(ContextMenu, { ref: menu, model: nested }), {}, { plugins: [(app) => app.use(PrimeVue)] });
    menu.value?.show(new MouseEvent(`click`, { bubbles: true, clientY: 40 }));
    await nextTick();
    await nextTick();
    const root = document.querySelector<HTMLElement>(`[data-area="menu"]`)!;
    expect(root.style.minWidth).toContain(`min(13rem`);
    // Root row reserves the gutter even though only a submenu item carried `checked`.
    const rootRow = [...document.querySelectorAll<HTMLAnchorElement>(`a`)].find((a) => a.textContent?.includes(`Plain root`))!;
    expect(rootRow.querySelector(`.w-3\\.5`)).not.toBeNull();

    // A checkable item exposes menuitemcheckbox role and aria-checked state.
    const checkedMenu = ref<{ show: (event: Event) => void } | undefined>();
    draw(() => h(ContextMenu, { ref: checkedMenu, model: [{ label: `Show hidden`, checked: true }] }), {}, { plugins: [(app) => app.use(PrimeVue)] });
    checkedMenu.value?.show(new MouseEvent(`click`, { bubbles: true, clientY: 40 }));
    await nextTick();
    await nextTick();
    const checkedRow = [...document.querySelectorAll<HTMLAnchorElement>(`a`)].find((a) => a.textContent?.includes(`Show hidden`))!;
    expect(checkedRow.getAttribute(`role`)).toBe(`menuitemcheckbox`);
    expect(checkedRow.getAttribute(`aria-checked`)).toBe(`true`);
});
