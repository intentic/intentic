import { ui as current } from "@intentic/ui/recipes";

// `@intentic/extension-ui/roles` is what an installed extension draws a dot or a disc with on an editor from before the kit
// had them (2.108.0), where calling the editor's own `ui.disc` would throw in the middle of a view.

const { disc: _, ...older } = current;
let host: Record<string, unknown> = older;
// The kit is a graph of components; all the module reads of it is the editor's `ui`.
jest.doMock(`@intentic/extension-ui`, () => ({
    get ui() {
        return host;
    },
}));

const rolesOn = async (editor: Record<string, unknown>): Promise<typeof current> => {
    host = editor;
    const { ui } = await import(`@intentic/extension-ui/roles?on=${Object.keys(editor).length}`);
    return ui;
};

test(`an editor without a role is drawn with the recipes the extension brought`, async () => {
    const ui = await rolesOn(older);
    expect(ui.disc({ tone: `success` })).toBe(current.disc({ tone: `success` }));
});

test(`an editor with every role draws them itself`, async () => {
    expect(await rolesOn(current)).toBe(current);
});
