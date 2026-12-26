import { LOCAL_PAGES, localPath } from "@intentic/sandbox-contract/app-routes";
import { t } from "@intentic/ui/i18n";
import type { RouteLocationRaw, RouteRecordRaw } from "vue-router";
import { inBrowserTab, localFace } from "../app/environments/local";
import { localHost } from "../app/environments/localHost";
import { drawsOsBar } from "../app/environments/osScreen";
import { useAccount } from "../client/auth/useAccount";
import { asyncView } from "../components/asyncView";
import { localFirstScreen } from "../lib/routes/firstScreens";
import { accountSettingsView, settingsPartRoutes } from "./routeParts";
import { requireAuth } from "./sessionGuard";
import { requireSetup } from "./shellGates";

// The account's Settings in a desktop window on a folder: only while there is an account (useAccount.ts), since every
// section but the look is about one. Waits on one ask of the platform at most, which the app gives up on in seconds.
const requireAccount = async (): Promise<true | RouteLocationRaw> => {
    const account = useAccount();
    await account.settled();
    return account.user.value === null ? localPath(`files`) : true;
};

// The account's settings were at `settings/<section>` until 2026-11-04, when "settings" came to mean a sandbox's alone.
const ACCOUNT = LOCAL_PAGES.account.split(`/`)[0] ?? ``;

// INTENTIC OS'S SCREEN GONE INTO THIS COMPUTER (shell/os/ComputerDesktop.vue): nothing opened in it yet, its rail over the
// wallpaper, where the app's first press on This computer and Super+0 land (its shell/places.rs). Routed off that screen too,
// where nothing asks for it.
const desktopRoute: RouteRecordRaw = {
    path: LOCAL_PAGES.desktop,
    name: `local-desktop`,
    meta: { title: () => t(`sandbox.sandboxSwitcher.thisComputer`) },
    component: asyncView(() => import(`../shell/os/ComputerDesktop.vue`)),
};

// A page over one part of the app's: routed only where the app behind this window has that part.
const given = (part: unknown, route: RouteRecordRaw): RouteRecordRaw[] => (part === undefined ? [] : [route]);

// A tab of Intentic Browser's: what it shows (local/tab/LocalTab.vue), and no shell round it.
const tabRoutes = (): RouteRecordRaw[] => [
    {
        path: localPath(`files`),
        name: `workspace`,
        meta: { title: () => localFace()?.name ?? t(`shared.files`) },
        beforeEnter: [requireAuth, requireSetup],
        component: asyncView(() => import(`../local/tab/LocalTab.vue`)),
    },
    { path: `/:pathMatch(.*)*`, redirect: localPath(`files`) },
];

// A DESKTOP WINDOW ON A FOLDER OF THIS COMPUTER (app/environments/local.ts) has a shell of its own, not a sandbox's: the
// same rail, holding what needs no sandbox (local/LocalShell.vue). Files is the folder; every other tile is a view the app
// adds (localHost.ts), This device first; the account's Settings open from the rail's foot, as in the sandbox shell.
// Guarded like the sandbox shell: the window's bootstrap seeds what both guards read, so neither waits on a server.
// The bare address is the window's first screen (lib/routes/firstScreens.ts `localFirstScreen`): Agents in the app's
// main window, the folder in a window opened on a folder or a document. Anything else leads back to the folder, since
// every other screen reads a sandbox.
export const localRoutes = (): RouteRecordRaw[] => (inBrowserTab() ? tabRoutes() : shellRoutes());

const shellRoutes = (): RouteRecordRaw[] => [
    {
        path: `/`,
        beforeEnter: [requireAuth, requireSetup],
        // On Intentic OS's screen, under the bar of that screen.
        component: drawsOsBar() ? () => import(`../shell/os/ComputerScreen.vue`) : () => import(`../local/LocalShell.vue`),
        children: [
            { path: ``, redirect: localFirstScreen },
            {
                // The folder's tree and its documents. The path is the tree's, not the window's: the window is one folder.
                path: LOCAL_PAGES.files,
                name: `workspace`,
                meta: { title: () => localFace()?.name ?? t(`shared.files`) },
                component: asyncView(() => import(`../local/LocalFiles.vue`)),
            },
            desktopRoute,
            // The agents that run on this computer itself, in the window's folder (local/agents/LocalAgents.vue): this
            // folder's conversations and the chat. Always routed, since the route table is built before the sidecar has
            // said whether it runs any; the page goes back to the folder where it does not, and the rail's tile is drawn
            // only where it does (LocalShell.vue).
            {
                path: LOCAL_PAGES.agents,
                name: `local-agents`,
                meta: { title: () => t(`local.agents.title`) },
                component: asyncView(() => import(`../local/agents/LocalAgents.vue`)),
            },
            // Intentic Browser (local/browser/LocalBrowser.vue), as its own window draws it. On Intentic OS it is the screen's
            // other place, a press on the strip away.
            ...given(drawsOsBar() ? undefined : localHost().browser, {
                path: LOCAL_PAGES.browser,
                name: `local-browser`,
                props: () => ({ host: localHost().browser }),
                meta: { title: () => t(`local.browser.title`) },
                component: asyncView(() => import(`../local/browser/LocalBrowser.vue`)),
            }),
            // This computer's own shells, in the window's folder (local/terminal/LocalTerminal.vue).
            ...given(localHost().terminals, {
                path: LOCAL_PAGES.terminal,
                name: `local-terminal`,
                props: () => ({ host: localHost().terminals, browser: localHost().browser }),
                meta: { title: () => t(`shared.terminal`) },
                component: asyncView(() => import(`../local/terminal/LocalTerminal.vue`)),
            }),
            // The folder's way to a sandbox of its own (local/setup/LocalSandboxSetup.vue): its tile is on the rail while the
            // folder is on its way (LocalShell.vue), and "Work on this with an agent" in Files opens it.
            ...given(localHost().project, {
                path: LOCAL_PAGES.sandboxSetup,
                name: `local-sandbox-setup`,
                meta: { title: () => t(`local.sandboxSetup.tile`, { name: localFace()?.name ?? `` }) },
                component: asyncView(() => import(`../local/setup/LocalSandboxSetup.vue`)),
            }),
            // Repair, the agent that runs on this computer outside every sandbox: its tile is on the rail while it is open or at work (LocalShell.vue). (This PC's
            // own first-run setup is the app's This computer view since 2026-10-12, not a route of the shell's.)
            ...given(localHost().repair, {
                path: LOCAL_PAGES.repair,
                name: `local-repair`,
                meta: { title: () => t(`local.repair.title`) },
                component: asyncView(() => import(`../local/repair/LocalRepair.vue`)),
            }),
            // A process's page (local/process/LocalProcess.vue), opened from its tile in the rail's group of processes under
            // way, the same page Home draws in the chat's place.
            ...given(localHost().processes, {
                path: LOCAL_PAGES.process,
                name: `local-process`,
                props: true,
                meta: { title: () => t(`processes.group`) },
                component: asyncView(() => import(`../local/process/LocalProcess.vue`)),
            }),
            // A new sandbox made from this window (local/newSandbox/LocalNewSandbox.vue): Devices' "Set one up" and the
            // switcher's "Add a sandbox", made here rather than in the workspace.
            ...given(localHost().newSandbox, {
                path: LOCAL_PAGES.newSandbox,
                name: `local-new-sandbox`,
                meta: { title: () => t(`sandbox.words.addSandbox`) },
                component: asyncView(() => import(`../local/newSandbox/LocalNewSandbox.vue`)),
            }),
            ...localHost().views.map((view): RouteRecordRaw => ({
                path: view.path,
                name: view.path,
                meta: { title: view.title },
                component: asyncView(view.load),
            })),
            ...settingsPartRoutes(ACCOUNT, `settings`),
            {
                path: LOCAL_PAGES.account,
                name: `settings`,
                meta: { page: `account`, title: () => t(`shared.account`) },
                beforeEnter: requireAccount,
                component: accountSettingsView(),
            },
            { path: `settings/:tab?`, redirect: (to) => ({ name: `settings`, params: to.params, query: to.query, hash: to.hash }) },
        ],
    },
    { path: `/:pathMatch(.*)*`, redirect: localPath(`files`) },
];
