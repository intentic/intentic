import "@intentic/testing/dom";
import { nextTick } from "vue";
import { mounting } from "../../../../testing/mounting";

const { default: DiffToolbar } = await import("../DiffToolbar.vue");
const { showComments, toggleShowComments } = (await import("../../../../workbench/window/useLayout")).useLayout();

const mount = mounting();
const settings = (el: HTMLElement): string | undefined => el.querySelector(`[aria-expanded] [data-icon]`)?.getAttribute(`data-icon`) ?? undefined;

// Comments are hidden by default, so the diff under this bar is silently withholding lines: the closed control says so.
it(`keeps saying that comments are being withheld while the settings are closed`, async () => {
    const el = mount(DiffToolbar, { path: `src/db/schema.ts` });
    expect([showComments.value, settings(el)]).toEqual([false, `eye-slash`]);
    toggleShowComments();
    await nextTick();
    expect(settings(el)).toBe(`eye`);
    toggleShowComments();
});

// A staged row is labelled "a.pdf (staged)": the label's suffix once hid that the file is a document, which left the
// bar with no reading switch at all, and a reader who had chosen Before / After with no way back to the text.
it(`offers a document its readings in the bar itself, read off the file and not off a label carrying a suffix`, () => {
    const el = mount(DiffToolbar, { path: `demo/Regulamin.pdf (staged)`, file: `demo/Regulamin.pdf` });
    expect([...el.querySelectorAll(`button`)].map((button) => button.textContent?.trim())).toEqual(expect.arrayContaining([`Text`, `Before / After`]));
});
