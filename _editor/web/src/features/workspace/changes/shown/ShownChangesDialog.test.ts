import "@intentic/testing/dom";
import type { ShownChange, ShownChanges } from "@intentic/extension-api";
import type { FileDiff } from "@intentic/sandbox-contract/schemas/history";
import * as actualUi from "@intentic/ui";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { defineComponent, h, nextTick } from "vue";
import { queryClient } from "../../../../lib/queryPersistence";
import { mounting } from "../../../../testing/mounting";
import { sandboxIs } from "../../../../testing/sandboxAnswering";

// A pull request's files read over the board that asked for them.

// The kit's box and its menu are stood in by ones that draw their slot while open.
const realUi = { ...actualUi };
const drawnWhile = (open: `open` | `modelValue`) =>
    defineComponent({
        props: { [open]: Boolean },
        emits: [`update:${open}`, `hide`],
        setup:
            (props, { slots }) =>
            () =>
                props[open] ? h(`div`, slots[`default`]?.()) : null,
    });
jest.doMock("@intentic/ui", () => ({ ...realUi, Modal: drawnWhile(`open`), ResponsiveOverlay: drawnWhile(`modelValue`) }));
jest.doMock("../../viewers/FileDiffPane.vue", () => ({
    default: defineComponent({
        props: { path: String, before: String, after: String, partial: Object },
        setup: (props) => () => h(`pre`, `${props.before ?? `none`} > ${props.after ?? `none`}`),
    }),
}));
jest.doMock("../../files/useMonaco", () => ({ useMonaco: () => ({ warmEditor: () => undefined }) }));
const { default: ShownChangesDialog } = await import("./ShownChangesDialog.vue");
const { router } = await import("../../../../router");
const { useWorkspaceTabs } = await import("../../../../models/workspace/tabs/useWorkspaceTabs");

const FILES: readonly ShownChange[] = [
    { path: `src/a.ts`, status: `modified`, additions: 4, deletions: 1 },
    { path: `src/b.ts`, status: `renamed`, from: `src/old.ts`, additions: 2, deletions: 0 },
    { path: `shot.png`, status: `added` },
];
const SIDES: Record<string, FileDiff> = {
    "src/a.ts": { before: `a1`, after: `a2` },
    "src/b.ts": { before: `b1`, after: `b2` },
    "shot.png": { binary: true },
};

const mount = mounting();
const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
};
const asked: string[] = [];
const read = async ({ path }: ShownChange): Promise<FileDiff> => {
    asked.push(path);
    return SIDES[path]!;
};
const shown = async (given: Partial<ShownChanges> = {}): Promise<HTMLElement> => {
    const changes: ShownChanges = { key: `pull:7:abc`, scope: `web`, title: `#7 Fix it`, files: FILES, read, source: { label: `Open on GitHub`, url: `https://github.com/a/b/pull/7` }, ...given };
    const el = mount(ShownChangesDialog, { changes }, { plugins: [(app) => app.use(router), (app) => app.use(VueQueryPlugin, { queryClient })] });
    await settle();
    return el;
};
const press = async (el: HTMLElement, name: string): Promise<void> => {
    [...el.querySelectorAll(`button`)].find((button) => button.getAttribute(`aria-label`) === name || button.textContent?.trim() === name)!.click();
    await settle();
};
const picked = (el: HTMLElement): string | null | undefined => el.querySelector(`nav [aria-current]`)?.textContent;
const diff = (el: HTMLElement): string | null | undefined => el.querySelector(`pre`)?.textContent;

beforeEach(() => sandboxIs(`online`));
afterEach(() => {
    asked.length = 0;
    queryClient.clear();
    sandboxIs(`idle`);
});

it(`opens on the file that was pressed, and steps through the rest, reading each once`, async () => {
    const el = await shown({ open: `src/b.ts` });
    expect([picked(el)?.includes(`b.ts`), diff(el)]).toEqual([true, `b1 > b2`]);
    await press(el, `Previous file`);
    expect([picked(el)?.includes(`a.ts`), diff(el)]).toEqual([true, `a1 > a2`]);
    await press(el, `Next file`);
    expect(diff(el)).toBe(`b1 > b2`);
    expect(asked).toEqual([`src/b.ts`, `src/a.ts`]);
});

it(`a file that is not text says so and leads to the page that has it`, async () => {
    const el = await shown({ open: `shot.png` });
    expect(diff(el)).toBeUndefined();
    expect(el.querySelector(`section a`)?.getAttribute(`href`)).toBe(`https://github.com/a/b/pull/7`);
});

it(`a read that fails says why in place of the diff, and is asked again on a press`, async () => {
    let down = true;
    const el = await shown({ read: async (file) => (down ? Promise.reject(new Error(`GitHub did not answer in time.`)) : read(file)) });
    expect([el.querySelector(`section`)?.textContent?.includes(`GitHub did not answer in time.`), diff(el)]).toEqual([true, undefined]);
    down = false;
    await press(el, `Try again`);
    expect(diff(el)).toBe(`a1 > a2`);
});

it(`a file opened in the workspace is a tab there, under the change's own name`, async () => {
    const el = await shown();
    await press(el, `How this diff reads`);
    await press(el, `Open this diff in the workspace editor`);
    const { strip } = useWorkspaceTabs();
    expect(JSON.stringify(strip.value)).toContain(`pull:7:abc`);
    expect(el.querySelector(`nav`)).toBeNull();
});
