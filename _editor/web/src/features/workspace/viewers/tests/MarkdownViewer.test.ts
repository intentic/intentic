// The markdown surface mounted for real (jsdom), its source view's Monaco stood in for.
import "@intentic/testing/dom";
import { defineComponent, h, nextTick } from "vue";
import { mounting } from "../../../../testing/mounting";

jest.doMock("../CodeView.vue", () => ({
    default: defineComponent({
        props: { editable: Boolean, code: String },
        setup: (props) => () => h(`section`, { class: `code-view`, "data-editable": String(props.editable) }, props.code),
    }),
}));

const { default: MarkdownViewer } = await import("../MarkdownViewer.vue");
const { viewerActionsTarget } = await import("../../files/viewerChrome");

const mountIn = mounting();
const mount = (editable: boolean, source = `# Notes\n\nFirst line.`) => {
    // Where the viewer hangs its Source toggle: the breadcrumb's slot, there before the viewer is.
    const actions = document.createElement(`div`);
    actions.id = viewerActionsTarget(`main`);
    document.body.append(actions);
    return { element: mountIn(MarkdownViewer, { source, path: `notes.md`, editable }), actions };
};

// A browser with nothing saved, as a newly joined member's is: an Edit switch it never pressed once kept it read-only.
beforeEach(() => localStorage.clear());

it.each([[true], [false]])(`may be typed into in both of its views exactly where the host lets the reader write the file: %p`, async (editable) => {
    const { element, actions } = mount(editable);
    await nextTick();
    expect(element.querySelector(`.md-editing[contenteditable="true"]`) !== null).toBe(editable);
    actions.querySelector<HTMLButtonElement>(`[aria-label="View source"]`)?.click();
    await nextTick();
    expect(element.querySelector(`.code-view`)?.getAttribute(`data-editable`)).toBe(String(editable));
});

// The section name in the breadcrumb is the outline's opener when the rail is not docked. It anchored the panel to the
// kit <Button>'s component instance rather than its element, so a press did nothing at all.
it(`opens the outline from the current section's name while the rail is off`, async () => {
    // jsdom lays nothing out; a zero-size anchor closes its panel on purpose, so give everything a box.
    const box = jest.spyOn(Element.prototype, `getBoundingClientRect`).mockImplementation(() => new DOMRect(0, 0, 1200, 20));
    const { actions } = mount(false, `# One\n\nA.\n\n## Two\n\nB.\n\n## Three\n\nC.`);
    const outlines = (): number => document.querySelectorAll(`nav[aria-label="Document outline"]`).length;
    await nextTick();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await nextTick();
    // The rail's preference is shared app state: whatever it was left at, turn it off.
    actions.querySelector<HTMLButtonElement>(`[aria-label="Hide outline"]`)?.click();
    await nextTick();
    expect(outlines()).toBe(0);
    // The one control there without a label of its own: it shows the section's name instead.
    actions.querySelector<HTMLButtonElement>(`button:not([aria-label])`)?.click();
    await nextTick();
    await nextTick();
    expect(outlines()).toBe(1);
    box.mockRestore();
});
