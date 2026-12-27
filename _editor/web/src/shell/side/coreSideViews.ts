import type { Disposable } from "@intentic/extension-api";
import { onScopeDispose } from "vue";
import { isLockedWorkspacePath } from "@intentic/sandbox-contract/state/workspace-state";
import type { PortSummary } from "@intentic/sandbox-contract/schemas/ports";
import { explorerColorClass, iconForEntry, type IconName } from "@intentic/ui";
import { basename } from "@intentic/ui/path";
import { t } from "@intentic/ui/i18n";
import { useVocabulary } from "../../workbench/views/vocabulary";
import { useAgents } from "../../models/fleet/useAgents";
import { loopbackPreviewTarget } from "../../models/preview/previewModel";
import {
    BROWSERS_SIDE_VIEW,
    browsersFront,
    browsersSideInput,
    browsersTabNames,
    browsersTabOfInput,
    markBrowsersOpened,
    openBrowsers,
    showTab,
} from "../../workbench/browsers/browsersSurface";
import { browsersPath, tabKey, type LiveTab } from "../../workbench/browsers/browsersPaths";
import { openInWorkspace } from "../../models/workspace/files/openFileRef";
import { rpcKey } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { navigation } from "../../workbench/navigation/navigation";
import { SKILL_SIDE_VIEW, SkillSideInputSchema } from "../../features/sandbox/agent-settings/skills/skillSide";
import { MEMORY_SIDE_VIEW, memoryFolderOf, MemorySideInputSchema } from "../../features/sandbox/agent-settings/memory/memorySide";
import { NOTE_SIDE_VIEW, NoteSideInputSchema } from "../../models/notes/noteSide";
import { noteTitleOf } from "../../models/notes/useNotes";
import { STORAGE_SIDE_VIEW, storagePageLook, StorageSideInputSchema } from "../../features/sandbox/overview/storage/storageSide";
import { STORAGE_ANCHOR } from "../../features/sandbox/overview/storage/storageAnchor";
import { here, isPage, page } from "../../lib/routes/links";
import { PHONE_SCREEN_QUERY, selectedKey } from "../../models/sandbox/devices/deviceLinks";
import { SCREEN_SIDE_VIEW, ScreenAtSchema, screenPageOf } from "../../models/sandbox/devices/remote/screenPlaces";
import { handOffToMainWindow } from "../../workbench/window/mainWindow";
import { browsersSlot } from "../../workbench/window/panelSlots";
import { FILE_SIDE_VIEW, FileSideInputSchema } from "../../workbench/side/sideFileInput";
import { registerSideView, type SideHome } from "../../workbench/side/sideViews";
import { agentScope } from "../../app/workspaceScope";

// What a side tab calls its tab of the view before the view has named it (browsersTabNames): the app, server or window
// read off the key itself. `app:shop/web` is `web`, `repo:shop` is `shop`, `port:5173` is `:5173`.
const targetName = (id: string): string => {
    const at = id.indexOf(`:`);
    const kind = id.slice(0, at);
    const rest = id.slice(at + 1);
    if (kind === `app`) {
        return rest.slice(rest.lastIndexOf(`/`) + 1);
    }
    if (kind === `repo`) {
        return rest;
    }
    return kind === `port` ? `:${rest}` : id;
};

// The ports the shell already holds (usePorts, at the rail), read at the click rather than fetched for it.
const heldPorts = (): readonly PortSummary[] =>
    queryClient.getQueryData<{ readonly ports: readonly PortSummary[] }>(rpcKey(`ports.list`))?.ports ?? [];

const fallbackName = (tab: LiveTab): string => {
    switch (tab.kind) {
        case `preview`:
            return targetName(tab.id);
        case `desktop`:
            return t(`shared.desktop`);
        case `app`:
            return t(`browsers.kind.window`);
        case `web`:
            return t(`shared.browsers`);
    }
};

// The glyph a tab of the view wears, as on the view's own strip: what kind of thing it is.
const ICONS = { preview: `eye`, web: `globe`, desktop: `screen`, app: `window-maximize` } as const satisfies Record<LiveTab[`kind`], IconName>;

// A computer's screen, or a phone's, live, beside whichever section is open (opened from its full page's toolbar), and back onto that
// page whole by "Open in Devices" (a phone's, in Phones).
const registerScreenSideView = (): Disposable =>
    registerSideView({
        id: SCREEN_SIDE_VIEW,
        owner: `builtin`,
        get label() {
            return t(`sandbox.deviceRemote.screen`);
        },
        describe: (input) => {
            const name = ScreenAtSchema.safeParse(input).data?.name ?? ``;
            return { title: name, icon: `screen`, tip: { title: t(`sandbox.deviceScreen.stageLabel`, { name }) } };
        },
        home: (input) => {
            const at = ScreenAtSchema.safeParse(input).data;
            return at === undefined
                ? undefined
                : {
                      label: at.form === `phone` ? t(`phoneRules.page.title`) : t(`sandbox.words.devicesSection`),
                      open: () => void navigation().push(screenPageOf(at)),
                  };
        },
        kept: true,
        component: async () => (await import(`../../features/sandbox/devices/remote/SideDeviceScreen.vue`)).default,
        // Its full page open in the section: one picture of a computer on screen, and one stream from it.
        lent: (input) => {
            const route = navigation().currentRoute.value;
            const shown = isPage(route, `phones`)
                ? route.query[PHONE_SCREEN_QUERY] !== undefined && route.params[`phone`]
                : isPage(route, `devices`) && selectedKey(route.query[`screen`]);
            return shown === input[`device`];
        },
    });

// One of the agent's skills, beside whatever section is open (opened from Settings ▸ Agent ▸ Instructions), and back to
// that list by "Open in Skills".
const registerSkillSideView = (): Disposable =>
    registerSideView({
        id: SKILL_SIDE_VIEW,
        owner: `builtin`,
        get label() {
            return t(`sandbox.agentSkills.skills`);
        },
        describe: (input) => ({ title: SkillSideInputSchema.safeParse(input).data?.name ?? ``, icon: `book` }),
        home: () => ({
            label: t(`sandbox.agentSkills.skills`),
            open: () => void navigation().push(here(page.sandboxSettings(`agent`, { query: { section: `instructions` } }))),
        }),
        component: async () => (await import(`./SideSkill.vue`)).default,
    });

// A file's own place, in the copy of the workspace it is read from; none for an input that names no file.
const workspaceHome = (path: string | undefined, agent?: string): SideHome | undefined =>
    path === undefined ? undefined : { label: useVocabulary().value.workspace, open: () => void openInWorkspace(path, undefined, agentScope(agent)) };

// One of the agent's memory files (an AGENTS.md), written beside whatever section is open (opened from Settings ▸ Agent ▸
// Instructions), and in the Workspace's own editor by "Open in Workspace". Its tab reads like that file's tab would.
const registerMemorySideView = (): Disposable =>
    registerSideView({
        id: MEMORY_SIDE_VIEW,
        owner: `builtin`,
        get label() {
            return t(`sandbox.agentMemory.memory`);
        },
        describe: (input) => {
            const path = MemorySideInputSchema.safeParse(input).data?.path ?? ``;
            const folder = memoryFolderOf(path);
            return {
                title: path,
                icon: iconForEntry(basename(path), `file`),
                iconClass: explorerColorClass(basename(path), `file`, false),
                tip: { title: folder === `` ? t(`sandbox.agentMemory.everyTurn`) : t(`sandbox.agentMemory.turnsInsideFolder`, { folder }) },
            };
        },
        home: (input) => workspaceHome(MemorySideInputSchema.safeParse(input).data?.path),
        component: async () => (await import(`./SideMemory.vue`)).default,
    });

// One note agents look up (opened from Agent ▸ Instructions, or from under the answer that wrote it), beside whatever
// section is open, and in the Workspace's own editor by "Open in Workspace". Its tab wears the note's name, not its file's.
const registerNoteSideView = (): Disposable =>
    registerSideView({
        id: NOTE_SIDE_VIEW,
        owner: `builtin`,
        get label() {
            return t(`sandbox.agentNotes.note`);
        },
        describe: (input) => {
            const path = NoteSideInputSchema.safeParse(input).data?.path ?? ``;
            return { title: noteTitleOf(path), icon: `file-edit`, tip: { title: path } };
        },
        home: (input) => workspaceHome(NoteSideInputSchema.safeParse(input).data?.path),
        component: async () => (await import(`./SideNote.vue`)).default,
    });

// One category of the Disk card's map (opened from Settings ▸ Overview ▸ Disk), beside whatever section is open, and back
// to the card by "Open in Overview".
const registerStorageSideView = (): Disposable =>
    registerSideView({
        id: STORAGE_SIDE_VIEW,
        owner: `builtin`,
        get label() {
            return t(`sandbox.sandboxStorageCard.heading`);
        },
        describe: (input) => {
            const category = StorageSideInputSchema.safeParse(input).data?.category;
            return category === undefined ? { title: ``, icon: `database` } : storagePageLook(category);
        },
        home: () => ({
            label: t(`sandbox.sandboxNav.overview`),
            open: () => void navigation().push(here(page.sandboxSettings(undefined, { hash: STORAGE_ANCHOR }))),
        }),
        component: async () => (await import(`./SideStorage.vue`)).default,
    });

// The side views the core draws itself, registered by each window with a side panel (the desktop shell, a popped-out
// chat). Each names its home, the section its thing belongs to, so a peek can be moved there whole.

export const registerCoreSideViews = (): void => {
    const words = useVocabulary();
    const { agentById } = useAgents();

    const file = registerSideView({
        id: FILE_SIDE_VIEW,
        owner: `builtin`,
        get label() {
            return words.value.workspace;
        },
        // A file tab reads like the Workspace's own: its name, the glyph and colour its type has in the tree, and on hover the
        // whole path and whose copy it is.
        describe: (input) => {
            const parsed = FileSideInputSchema.safeParse(input).data;
            const path = parsed?.path ?? ``;
            const name = basename(path);
            const agent = parsed?.agent;
            const type = parsed?.folder === true ? `dir` : `file`;
            return {
                title: name,
                // A reference nothing matched has no file to wear the glyph of.
                icon: parsed?.missing === true ? `link-broken` : isLockedWorkspacePath(path) ? `lock` : iconForEntry(name, type),
                iconClass: explorerColorClass(name, type, false),
                tip: {
                    title: path,
                    rows: agent === undefined ? undefined : [{ label: words.value.Agent, value: agentById(agent)?.title ?? agent }],
                },
            };
        },
        home: (input) => {
            const parsed = FileSideInputSchema.safeParse(input).data;
            // Nothing to move there: a reference that matched no file has no home but this card.
            return parsed === undefined || parsed.missing === true ? undefined : workspaceHome(parsed.path, parsed.agent);
        },
        component: async () => (await import(`./SideFile.vue`)).default,
    });

    // One side tab per tab of the view (an app, the desktop, a web window), so beside the section the panel's strip is the
    // only strip; the one view a window draws is shared between them and shows the tab on screen.
    const browsers = registerSideView({
        id: BROWSERS_SIDE_VIEW,
        owner: `builtin`,
        get label() {
            return t(`shared.browsers`);
        },
        describe: (input) => {
            const tab = browsersTabOfInput(input);
            const named = browsersTabNames.value.get(tabKey(tab));
            const title = named?.title ?? fallbackName(tab);
            return {
                title,
                icon: ICONS[tab.kind],
                tip: named?.note === undefined ? undefined : { title, note: named.note },
            };
        },
        // The tab, in the full view; from a popped-out chat, in the app's own window.
        home: (input) => ({
            label: t(`shared.browsers`),
            open: () => {
                const tab = browsersTabOfInput(input);
                if (!handOffToMainWindow({ kind: `route`, path: browsersPath(tab) })) {
                    openBrowsers(navigation(), tab);
                }
            },
        }),
        claim: (url) => {
            const target = loopbackPreviewTarget(url, heldPorts());
            return target === undefined ? undefined : browsersSideInput({ kind: `preview`, id: target });
        },
        // Opened on no tab in particular, it stands for the one in front.
        kept: true,
        opening: (input) => {
            markBrowsersOpened();
            const tab = input[`tab`] === undefined ? browsersFront.value : browsersTabOfInput(input);
            showTab(tab);
            return browsersSideInput(tab);
        },
        shared: true,
        component: async () => (await import(`./SideBrowsers.vue`)).default,
        // Standing on /browsers, the section draws the one view; its side tabs step aside until the reader leaves.
        lent: () => browsersSlot.value !== null,
    });

    const views = [
        file,
        browsers,
        registerScreenSideView(),
        registerSkillSideView(),
        registerMemorySideView(),
        registerNoteSideView(),
        registerStorageSideView(),
    ];
    onScopeDispose(() => views.forEach((view) => view.dispose()));
};
