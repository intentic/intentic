// A folder a chat named, listed in the side panel: what is in it, each entry one press from being looked at beside it,
// and a folder deleted since told apart from an empty one, which the daemon lists alike.
import "@intentic/testing/dom";
import type { Loaded } from "@intentic/extension-api";
import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { installUi } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { type App, computed, createApp, h, nextTick } from "vue";
import { folderSideInput } from "../../workbench/side/sideFileInput";
import { closeAllTabs, openBeside, useSidePanel } from "../../workbench/side/sideTabs";
import { FOLDER_LISTING, type FolderListing, readFolder } from "./folderListing";
import SideFolder from "./SideFolder.vue";

const FOLDER = `${ARTIFACTS_DIR}blood-port`;
const entry = (name: string, type: "file" | "dir" = `file`): WorkspaceTreeEntry => ({ name, path: `${FOLDER}/${name}`, type });

const panel = useSidePanel();
const gone = jest.fn();

let app: App | undefined;
const mount = async (listing: FolderListing): Promise<HTMLElement> => {
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp({ render: () => h(SideFolder, { path: FOLDER, onGone: gone }) });
    installUi(app);
    app.provide(FOLDER_LISTING, () => computed((): Loaded<FolderListing> => ({ state: `ready`, data: listing, refreshing: false, refreshError: undefined })));
    app.mount(host);
    await nextTick();
    return host;
};
const options = (host: HTMLElement): HTMLElement[] => [...host.querySelectorAll<HTMLElement>(`[role="option"]`)];

beforeEach(() => {
    closeAllTabs();
    gone.mockClear();
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`lists folders before files and opens a pick beside, the folder kept to pick the next from`, async () => {
    openBeside(`file`, folderSideInput(FOLDER, undefined));
    const host = await mount({ entries: [entry(`cut-over.md`), entry(`shots`, `dir`)], hidden: 0, there: true });
    expect(options(host).map((option) => option.dataset[`homeTile`])).toEqual([`${FOLDER}/shots`, `${FOLDER}/cut-over.md`]);
    options(host)[1]?.click();
    expect(panel.tabs.value.map((tab) => tab.input)).toEqual([{ path: FOLDER, folder: true }, { path: `${FOLDER}/cut-over.md` }]);
    options(host)[0]?.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }));
    expect(panel.tabs.value.map((tab) => tab.input)).toEqual([
        { path: FOLDER, folder: true },
        { path: `${FOLDER}/shots`, folder: true },
    ]);
    expect(gone).not.toHaveBeenCalled();
});

it(`says an empty folder is empty, and a deleted one is gone`, async () => {
    expect((await mount({ entries: [], hidden: 0, there: true })).textContent).toContain(t(`workspace.homeView.nothingHere`));
    expect(gone).not.toHaveBeenCalled();
    app?.unmount();
    await mount({ entries: [], hidden: 0, there: false });
    expect(gone).toHaveBeenCalledTimes(1);
});

it(`asks whether a folder that lists as empty is there at all, and only then`, async () => {
    const resolve = jest.fn(async (): Promise<{ path?: string }> => ({}));
    const holding = (...entries: WorkspaceTreeEntry[]) => ({ children: async () => ({ entries, hidden: 0 }), resolve });
    expect((await readFolder(holding(entry(`a.md`)), FOLDER, undefined)).there).toBe(true);
    expect(resolve).not.toHaveBeenCalled();
    expect((await readFolder(holding(), FOLDER, undefined)).there).toBe(false);
    resolve.mockResolvedValue({ path: FOLDER });
    expect((await readFolder(holding(), FOLDER, undefined)).there).toBe(true);
});
