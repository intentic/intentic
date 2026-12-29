import "@intentic/testing/dom";
import { ContextMenu } from "@intentic/ui";
import type { MenuItem } from "primevue/menuitem";
import PrimeVue from "primevue/config";
import { h, nextTick, ref } from "vue";
import { pullsSheet } from "../../../../ui/src/composables/useSheetDrag";
import { mounting } from "../../testing/mounting";

// The width is a singleton read when the kit is imported (useDevice), so the phone is said by the module itself.
jest.mock(`../../../../ui/src/composables/useDevice.js`, () => ({
    useDevice: () => ({ device: ref(`mobile`), mobile: ref(true), coarse: ref(true), keyboardInset: ref(0), keyboardOpen: ref(false) }),
}));

const draw = mounting();
const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 4; turn++) {
        await nextTick();
    }
};
const openMenu = async (model: MenuItem[]): Promise<void> => {
    const menu = ref<{ show: (event: Event) => void } | undefined>();
    draw(() => h(ContextMenu, { ref: menu, model, header: `notes.md` }), {}, { plugins: [(app) => app.use(PrimeVue)] });
    menu.value?.show(new MouseEvent(`click`, { bubbles: true }));
    await settle();
};
const rows = (): string[] => [...document.querySelectorAll(`.p-drawer [role^="menuitem"]`)].map((row) => row.textContent.trim());
const press = async (label: string): Promise<void> => {
    [...document.querySelectorAll<HTMLElement>(`.p-drawer [role^="menuitem"]`)].find((row) => row.textContent.includes(label))!.click();
    await settle();
};

it(`opens a menu as a named sheet, and a submenu in the sheet's own place with the way back over it`, async () => {
    await openMenu([
        { label: `Rename` },
        { separator: true },
        {
            label: `Viewing`,
            items: [
                { label: `Nobody`, checked: true },
                { label: `Guest`, checked: false },
            ],
        },
    ]);
    expect(document.querySelector(`.p-contextmenu`)).toBeNull();
    const name = document.querySelector(`.p-drawer`)?.getAttribute(`aria-labelledby`);
    expect(document.getElementById(name ?? ``)?.textContent).toBe(`notes.md`);
    expect(rows()).toEqual([`Rename`, `Viewing`]);

    await press(`Viewing`);
    expect(rows()).toEqual([`Viewing`, `Nobody`, `Guest`]);
    expect(document.querySelector(`[aria-checked="true"]`)?.textContent).toContain(`Nobody`);

    await press(`Viewing`);
    expect(rows()).toEqual([`Rename`, `Viewing`]);
});

it(`keeps an unticked row its own glyph, and gives it a tick once it is on`, async () => {
    const glyphs = (): number => document.querySelectorAll(`.p-drawer [role="menuitemcheckbox"] svg`).length;
    await openMenu([{ label: `Tell me`, icon: `bell`, checked: false }, { label: `Bare`, checked: false }]);
    expect(glyphs()).toBe(1);
    await openMenu([{ label: `Tell me`, icon: `bell`, checked: true }]);
    expect(document.querySelectorAll(`.p-drawer [aria-checked="true"] svg`)).toHaveLength(1);
});

it(`leaves a pull to the list under the finger until that list is at its top`, () => {
    document.body.innerHTML = `<div class="p-drawer"><div id="list"><button id="row"></button></div><div id="map" style="touch-action: none"></div></div>`;
    const sheet = document.querySelector(`.p-drawer`)!;
    const row = document.querySelector(`#row`)!;
    const list = document.querySelector(`#list`)!;
    expect(pullsSheet(row, sheet)).toBe(true);
    list.scrollTop = 40;
    expect(pullsSheet(row, sheet)).toBe(false);
    expect(pullsSheet(document.querySelector(`#map`), sheet)).toBe(false);
});
