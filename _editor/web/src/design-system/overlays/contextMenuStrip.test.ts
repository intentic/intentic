import "@intentic/testing/dom";
import { ContextMenu, foldRows, menuGroups, menuPresses, quickRow } from "@intentic/ui";
import type { MenuItem } from "primevue/menuitem";
import PrimeVue from "primevue/config";
import { h, nextTick, ref } from "vue";
import { mounting } from "../../testing/mounting";

// The strip of labelled glyphs over a menu's rows: one line to the arrows up and down, and each of its glyphs a press.

const draw = mounting();
const settle = async (): Promise<void> => {
    await nextTick();
    await nextTick();
};
const hidden = jest.fn();
const openMenu = async (model: MenuItem[]): Promise<HTMLElement> => {
    const menu = ref<{ show: (event: Event) => void } | undefined>();
    draw(() => h(ContextMenu, { ref: menu, model, onHide: hidden }), {}, { plugins: [(app) => app.use(PrimeVue)] });
    menu.value?.show(new MouseEvent(`contextmenu`, { bubbles: true, clientY: 40 }));
    await settle();
    return document.querySelector<HTMLElement>(`.p-contextmenu-root-list`)!;
};
const press = async (list: HTMLElement, code: string): Promise<void> => {
    list.dispatchEvent(new KeyboardEvent(`keydown`, { key: code, code, bubbles: true, cancelable: true }));
    await settle();
};
const glyph = (label: string): HTMLButtonElement => [...document.querySelectorAll<HTMLButtonElement>(`[data-menu-quick] button`)].find((each) => each.textContent.includes(label))!;

const strip = () => {
    const did = { rename: jest.fn(), copy: jest.fn(), remove: jest.fn(), open: jest.fn() };
    const model = menuGroups(
        quickRow([
            { label: `Rename`, icon: `pencil`, command: did.rename },
            { label: `Copy`, icon: `copy`, command: did.copy },
            { label: `Delete`, icon: `trash`, danger: true, disabled: true, command: did.remove },
        ]),
        [{ label: `Open`, command: did.open }],
    );
    return { did, model };
};

it(`presses the glyph clicked and closes, and leaves a held one alone`, async () => {
    const { did, model } = strip();
    await openMenu(model);
    glyph(`Delete`).click();
    glyph(`Copy`).click();
    await settle();
    expect([did.rename, did.copy, did.remove, did.open].map((each) => each.mock.calls.length)).toEqual([0, 1, 0, 0]);
    expect(hidden).toHaveBeenCalledTimes(1);
});

it.each<[string, string[], keyof ReturnType<typeof strip>[`did`]]>([
    [`goes along the strip with right`, [`ArrowDown`, `ArrowRight`], `copy`],
    [`comes round its end with left`, [`ArrowDown`, `ArrowRight`, `ArrowLeft`], `rename`],
    [`goes past it in one step with down`, [`ArrowDown`, `ArrowRight`, `ArrowDown`], `open`],
])(`%s`, async (_name, keys, wanted) => {
    const { did, model } = strip();
    const list = await openMenu(model);
    list.focus();
    for (const key of [...keys, `Enter`]) {
        await press(list, key);
    }
    expect(Object.entries(did).flatMap(([name, fn]) => (fn.mock.calls.length > 0 ? [name] : []))).toEqual([wanted]);
});

it(`names the glyph the keys are on where the list says the keyboard's place`, async () => {
    const list = await openMenu(strip().model);
    const place = (): string | null | undefined => {
        const at = document.getElementById(list.getAttribute(`aria-activedescendant`) ?? ``);
        return at?.getAttribute(`aria-label`) ?? at?.textContent.trim();
    };
    list.focus();
    const said: unknown[] = [];
    for (const key of [`ArrowDown`, `ArrowRight`, `ArrowDown`, `ArrowUp`]) {
        await press(list, key);
        said.push(place());
    }
    expect(said).toEqual([`Rename`, `Copy`, `Open`, `Copy`]);
});

it(`folds only what is worth a press more, and draws no rule beside a group with nothing in it`, () => {
    const row = (label: string): MenuItem => ({ label });
    expect(foldRows({ label: `Open in` }, [row(`a`)])).toEqual([row(`a`)]);
    expect(foldRows({ label: `Open in` }, [row(`a`), row(`b`)])).toEqual([{ label: `Open in`, items: [row(`a`), row(`b`)] }]);
    expect(quickRow([row(`a`)])).toEqual([row(`a`)]);
    const model = menuGroups([], quickRow([row(`a`), row(`b`)]), [], foldRows({ label: `More` }, [row(`c`), row(`d`)]), []);
    expect(model.map((item) => item.separator === true)).toEqual([false, true, false]);
    expect(menuPresses(model).map((item) => item.label)).toEqual([`a`, `b`, `c`, `d`]);
});
