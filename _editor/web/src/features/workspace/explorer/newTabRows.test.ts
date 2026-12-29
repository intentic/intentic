import "@intentic/testing/dom";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { workspaceView } from "../../../app/workspaceScope";
import { pinFolder, pinnedFolders } from "../../../models/workspace/tree/pinnedFolders";
import { newTabRows } from "./newTabRows";

// The press in a folder's menu that puts it on a new tab, on the Intentic OS PC whose files they are.

const onItsPc = (app: object = { ownFolders: true }): void => {
    Object.assign(window, {
        __INTENTIC_DESKTOP__: { version: `1.0.0`, installId: `id`, update: null, ...app },
        __INTENTIC_OWN_SANDBOX__: { id: `own1`, name: `Office PC` },
    });
    activeSandboxId.value = `own1`;
};
afterEach(() => {
    Object.assign(window, { __INTENTIC_DESKTOP__: undefined, __INTENTIC_OWN_SANDBOX__: undefined });
    activeSandboxId.value = undefined;
    workspaceView.value = {};
    localStorage.clear();
});

it(`keeps the pins of each sandbox by itself, in the order they were made`, () => {
    pinFolder(`own1`, `notes`, true);
    pinFolder(`own1`, `shop`, true);
    pinFolder(`own2`, `other`, true);
    pinFolder(`own1`, `notes`, true);
    expect([pinnedFolders(`own1`), pinnedFolders(`own2`), pinnedFolders(`own3`)]).toEqual([[`shop`, `notes`], [`other`], []]);
    pinFolder(`own1`, `shop`, false);
    expect(pinnedFolders(`own1`)).toEqual([`notes`]);
});

it(`pins a folder from its menu, and then takes it off again`, () => {
    onItsPc();
    const press = (label: string): void => {
        const [row] = newTabRows(`notes/2026`);
        expect(row?.label).toBe(label);
        row?.command?.({ originalEvent: new Event(`click`), item: row });
    };
    press(`Pin to new tab`);
    expect(pinnedFolders(`own1`)).toEqual([`notes/2026`]);
    press(`Unpin from new tab`);
    expect(pinnedFolders(`own1`)).toEqual([]);
});

it.each<[string, () => void]>([
    [`in another sandbox`, () => void (activeSandboxId.value = `other`)],
    [`in a conversation's copy of the files`, () => void (workspaceView.value = { agent: `c1` })],
    [`in an app from before it`, () => onItsPc({})],
    [`in a browser`, () => void Object.assign(window, { __INTENTIC_DESKTOP__: undefined })],
])(`offers no pin %s`, (_where, there) => {
    onItsPc();
    there();
    expect(newTabRows(`notes`)).toEqual([]);
});

it(`offers none for what is Intentic's own, which nobody may open`, () => {
    onItsPc();
    expect(newTabRows(`.git`)).toEqual([]);
});
