import {
    ACCOUNT_PAGES,
    type AccountPageName,
    FORMER_IN_FRAME,
    type FrameKind,
    HOME_SEGMENT,
    legacyTarget,
    page,
    type PageName,
    SANDBOX_PAGES,
    SANDBOX_SEGMENT,
    type SandboxPageName,
} from "@intentic/sandbox-contract/app-routes";
import { useDevice } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { Component } from "vue";
import { z } from "zod";
import type { NavigationGuardWithThis, RouteLocationNormalized, RouteLocationRaw, RouteRecordRaw } from "vue-router";
import { asyncView } from "../components/asyncView";
import { heldView } from "../components/heldPlace";
import { frameOf, here, routeName, routeSandbox, toHome } from "../lib/routes/links";
import { mobileChatPath } from "../lib/routes/phoneScreens";
import { ASSISTANT_TAB, CONTACTS_TAB, FILES_TAB } from "../lib/routes/placeTab";
import { activeSandboxId } from "../app/storage/activeSandbox";
import { assistantWord } from "../models/home/assistantSandbox";
import { useVocabulary } from "../workbench/views/vocabulary";
import { sandboxSectionGroups } from "../models/sandbox/sandboxNav";
import { accountSettingsView, hubOutline, settingsPartRoutes } from "./routeParts";

// THE SHELL'S PAGES, ONE RECORD PER PAGE AND FRAME (2026-11-04). Every page of the shared table
// (@intentic/sandbox-contract/app-routes) is routed twice: inside its sandbox, under `s/:sandbox`, and in Home's frame,
// under `home/:sandbox`, the same view in both. The record says which (`meta.frame`, `meta.page`), so the shell, the
// links and the readers of the route (lib/routes/links.ts) never infer the frame from where the reader came from.
// The account's own pages are routed the same way, without a sandbox in Home's frame.

/** How a page is drawn, the same in either frame. */
interface PageView {
    readonly title?: () => string;
    readonly component: Component;
    readonly beforeEnter?: readonly NavigationGuardWithThis<undefined>[];
}

// The conversation the chat has open. The store is imported when asked, not at module load, so the router does not pull
// the chat's whole graph into every first paint.
export const activeConversation = async (): Promise<string> => {
    const { useChat } = await import(`../models/conversations/run/useChat`);
    return useChat().active.value.conversationId;
};

/** Whether a chat here is a look at another's work, or a fork of it, not sent yet: that link is this page's alone, and the app would open an
 *  empty chat in its place (nativeHandoff.ts). */
export const draftedHere = async (conversationId: string): Promise<boolean> => {
    const { useChat } = await import(`../models/conversations/run/useChat`);
    return useChat().conversations.value.some((chat) => chat.conversationId === conversationId && (chat.pendingFreshOf.value ?? chat.pendingForkOf.value) !== undefined);
};

// The chat on a phone is the active conversation's own screen, in the same frame and sandbox. On a desktop the chat stands
// beside every page, and its page is the Agents board beside it: a link to /chat (a bookmark, a
// notification's `?focus=`) lands there, its query kept.
// Whoever goes to the chat is shown it, folded away or not.
const chatEntry = async (to: RouteLocationNormalized): Promise<RouteLocationRaw> => {
    if (useDevice().mobile.value) {
        return mobileChatPath(await activeConversation(), to);
    }
    const { showChat } = await import(`../models/conversations/panel/chatPanelLayout`);
    showChat();
    return { path: here(page.agents(), to), query: to.query };
};

// A sandbox's home conversation stands beside its own rail on a desktop alone. Everywhere else it is Home's own page: with
// the rail unrolled, and on a phone, which has no rail to keep still.
const besideRail = (to: RouteLocationNormalized): boolean | RouteLocationRaw =>
    frameOf(to) === `home` || useDevice().mobile.value ? { path: toHome(routeSandbox(to)), query: to.query, hash: to.hash } : true;

// Menu and Terminal are full-screen pages only on the mobile shell, opened from its rail; the desktop shell docks the
// terminal and puts the menu's contents on the rail, so a desktop hit lands on the workspace of the same frame instead.
const mobileOnly = (to: RouteLocationNormalized): boolean | RouteLocationRaw => (useDevice().mobile.value ? true : here(page.workspace(), to));

// The sections under the name they had: Roles was called Personas until 2026-11-18, Contacts Messages until 2026-12-31. An
// address from before (a bookmark, a daemon's message, an extension's link) still opens it.
const FORMER_SECTIONS: ReadonlyMap<string, string> = new Map([
    [`personas`, `roles`],
    [`messages`, `contacts`],
]);
const formerSection = (to: RouteLocationNormalized): boolean | RouteLocationRaw => {
    const tab = FORMER_SECTIONS.get([to.params[`tab`]].flat()[0] ?? ``);
    return tab === undefined ? true : { name: to.name ?? undefined, params: { ...to.params, tab }, query: to.query, hash: to.hash };
};

const FORMER_OPEN = z.string().min(1);

// Settings ▸ Contacts, under its former name, held the inbox and the contacts until 2026-11-30; they are the Contacts page
// now. An address from before (a bookmark, a push saying a contact's task waits, an older daemon's link) opens the page, on
// the contact it named. Only the inbox's and the contacts' parts (`?section=inbox|contacts`) and an open thread (`?open=`)
// were the conversations: any other address of it is the section's own (`formerSection`).
const formerMessages = (to: RouteLocationNormalized): boolean | RouteLocationRaw => {
    const section = to.query[`section`];
    const open = FORMER_OPEN.safeParse(to.query[`open`]).data;
    if (to.params[`tab`] !== `messages` || (section !== `contacts` && section !== `inbox` && open === undefined)) {
        return true;
    }
    // A contact the contacts part named is the conversation with it; a thread the inbox named has no contact in its address.
    return here(page.contacts(section === `contacts` ? open : undefined), to);
};

// Home's own page, and the same conversation beside its sandbox's rail: one component, so the rail unrolling around it keeps it
// as it stands.
export const homeView = asyncView(() => import(`../features/home/MasterHomeView.vue`));

// The Agents board: its own page, and where a desktop's /chat lands.
const agentsView = asyncView(() => import(`../features/agents/fleet/Agents.vue`));

// The Connections page before its code, Devices being one of its filters: what is here (Connected, Devices), over the
// catalog (All and the categories Simple lists). Drawn as one run of nine rows until 2026-12-23, every one of them off.
// A phone has the list alone there, and Devices under its own name.
const connectionsOutline = (title: () => string) =>
    hubOutline(
        title,
        () => t(`capabilities.slices.catalogDescription`),
        () => [10],
        { pinned: 2, labels: () => [t(`capabilities.capabilityRail.add`)], wide: true, plain: true },
    );

// In-shell routes wrap in asyncView so a click never blocks on a chunk download; only first-paint entry routes (login,
// setup, invite, the shell) stay bare lazy imports. `mobile` ranks a view in a phone's idle prefetch: `first` where its
// next tap goes (an agent's page from the board, the menu), `skip` for the two surfaces a phone never draws.
const SANDBOX_VIEWS = {
    // The chat's old page, never drawn: every visit is sent on by `chatEntry` (the conversation's own screen on a phone, the
    // Agents board on a desktop), so it names the board's view rather than one of its own.
    chat: { title: () => t(`shared.chat`), beforeEnter: [chatEntry], component: agentsView },
    assistant: { title: () => assistantWord(activeSandboxId.value), beforeEnter: [besideRail], component: homeView },
    agents: { title: () => useVocabulary().value.agents, component: agentsView },
    // Drill-in for one agent: full-screen chat plus isolated diff review; an agent's conversation is its chat surface.
    agent: {
        title: () => t(`shared.agent`),
        component: asyncView(() => import(`../features/agents/review/AgentDetail.vue`), undefined, { mobile: `first` }),
    },
    // One page an agent showed in its conversation, alone on the screen, by the page's own id: what a link to it opens,
    // and what the Android app shows in its WebView (lib/routes/phoneScreens.ts `agentPagePath`).
    agentPage: {
        title: () => t(`chat.chatPages.screenTitle`),
        component: asyncView(() => import(`../features/chat/transcript/pages/ChatPageScreen.vue`)),
    },
    // One need alone, for the Android app, whose own screens cannot draw every kind; the web answers them on their chat's card.
    need: { title: () => t(`agents.agentStatus.seeWhatItNeeds`), component: asyncView(() => import(`../features/needs/NeedScreen.vue`)) },
    // One card of the board that is no agent's, opened: where the Android app's own board leads (native/nativeCards.ts).
    boardCard: { title: () => useVocabulary().value.agents, component: asyncView(() => import(`../features/agents/board/native/BoardCardScreen.vue`)) },
    // The open file's path lives in the address (`…/workspace/src/foo.ts`), so a reload or a shared link reopens it.
    workspace: { title: () => useVocabulary().value.workspace, component: asyncView(() => import(`../features/workspace/page/Workspace.vue`)) },
    // Everything live the sandbox shows: its browser windows, the apps it serves, its desktop and the windows on it, as
    // tabs of one view. The tab in front is in the address so a reload reopens it (browsersSurface.ts's keys: a window's
    // session name, `preview:<target>`, `desktop`, `app:<window>`); optional, since bare it opens on whatever was in front
    // last. A target id holds a slash (`app:shop/web`), hence the open pattern.
    browsers: { title: () => t(`shared.browsers`), component: asyncView(() => import(`../shell/browsers/BrowsersArea.vue`)) },
    // The machines this sandbox reaches: the Connections page with its Devices filter open (DevicesView.vue), held for
    // maintainers as that page is.
    devices: {
        title: () => t(`sandbox.words.devicesSection`),
        component: asyncView(
            async () =>
                heldView(
                    (await import(`../features/sandbox/devices/DevicesView.vue`)).default,
                    () => t(`sandbox.words.devicesSection`),
                    `capabilities.list`,
                ),
            connectionsOutline(() => (useDevice().mobile.value ? t(`sandbox.words.devicesSection`) : t(`shared.capabilities`))),
        ),
    },
    // A paired phone's rules, for whoever manages it and for whoever carries it, who may be a guest with a home and nothing
    // else (guestPaths.ts), so held for nobody: the daemon answers each reader about their own phones alone.
    phones: { title: () => t(`phoneRules.page.title`), component: asyncView(() => import(`../features/phones/PhonesView.vue`)) },
    // The contacts and the conversation with one of them (`contacts/<contact>`), a messenger beside the agents: its contact
    // list is the split's index, the conversation its document.
    contacts: { title: () => t(`sandbox.contacts.view.title`), component: asyncView(() => import(`../features/contacts/ContactsView.vue`)) },
    // The Connections page (Capabilities until 2026-12-19, its name in code).
    capabilities: {
        title: () => t(`shared.capabilities`),
        // Held for maintainers: anyone below meets the gate naming it, never the catalog's refused reads.
        component: asyncView(
            async () =>
                heldView((await import(`../features/capabilities/Capabilities.vue`)).default, () => t(`shared.capabilities`), `capabilities.list`),
            connectionsOutline(() => t(`shared.capabilities`)),
        ),
    },
    extension: { component: asyncView(() => import(`../features/extensions/ExtensionHost.vue`)) },
    // The sandbox's own settings: "settings" in an address is always the sandbox's, "account" always the reader's. The
    // hub retitles itself with the sandbox's name once mounted; the outline just says what the page is.
    sandboxSettings: {
        title: () => t(`shared.sandboxHub`),
        beforeEnter: [formerMessages, formerSection],
        component: asyncView(
            () => import(`../features/sandbox/SandboxHub.vue`),
            hubOutline(
                () => t(`shared.settings`),
                () => ``,
                () => sandboxSectionGroups().map((group) => group.items.length),
                { search: true, labels: () => sandboxSectionGroups().map((group) => group.label) },
            ),
        ),
    },
    terminal: {
        title: () => t(`shared.terminal`),
        beforeEnter: [mobileOnly],
        component: asyncView(() => import(`../features/terminal/MobileTerminal.vue`)),
    },
    menu: {
        title: () => t(`shared.menu`),
        beforeEnter: [mobileOnly],
        component: asyncView(() => import(`../shell/MobileMenu.vue`), undefined, { mobile: `first` }),
    },
} satisfies Record<SandboxPageName, PageView>;

const ACCOUNT_VIEWS = {
    account: { title: () => t(`shared.account`), component: accountSettingsView() },
    // The account's deleted sandboxes: every sandbox the account deleted, wherever it ran, so a page of the account's.
    deletedSandboxes: {
        title: () => t(`sandbox.words.recentlyDeleted`),
        component: asyncView(() => import(`../features/home/SandboxTrashPage.vue`)),
    },
} satisfies Record<AccountPageName, PageView>;

// A page's address from before it was renamed or taken away (legacy.ts `FORMER_IN_FRAME`), sent on in the same frame and
// sandbox to the page it means once those two are off its front.
const formerRecord = (frame: FrameKind, base: string, pattern: string): RouteRecordRaw => ({
    path: `${base}/${pattern}`,
    redirect: (to) => {
        const { link } = legacyTarget(to.fullPath.replace(/^(?:\/[^/]+){2}/u, ``)) ?? { link: page.agents() };
        return {
            name: routeName(frame, link.page),
            params: { ...link.params, sandbox: to.params[`sandbox`] },
            query: link.query,
            hash: link.hash === `` ? `` : `#${link.hash}`,
        };
    },
});

const record = (frame: FrameKind, base: string, name: PageName, pattern: string, view: PageView): RouteRecordRaw => {
    const meta = view.title === undefined ? { frame, page: name } : { frame, page: name, title: view.title };
    const routed: RouteRecordRaw = { path: `${base}/${pattern}`, name: routeName(frame, name), meta, component: view.component };
    return view.beforeEnter === undefined ? routed : { ...routed, beforeEnter: [...view.beforeEnter] };
};

// Its files and its contacts again, in the tabs Intentic Browser has for them (lib/routes/placeTab.ts), and its assistant as
// Intentic OS has it on the desktop: the same pages, inside their sandbox.
const placeTabRecords = (): RouteRecordRaw[] => [
    {
        path: `${SANDBOX_SEGMENT}/:sandbox/floating/files/:path(.*)*`,
        name: FILES_TAB,
        meta: { frame: `inside`, page: `workspace`, title: () => t(`shared.files`) },
        component: SANDBOX_VIEWS.workspace.component,
    },
    {
        path: `${SANDBOX_SEGMENT}/:sandbox/floating/contacts/:contact?`,
        name: CONTACTS_TAB,
        meta: { frame: `inside`, page: `contacts`, title: SANDBOX_VIEWS.contacts.title },
        component: SANDBOX_VIEWS.contacts.component,
    },
    {
        path: `${SANDBOX_SEGMENT}/:sandbox/floating/assistant`,
        name: ASSISTANT_TAB,
        meta: { frame: `inside`, page: `assistant`, title: SANDBOX_VIEWS.assistant.title },
        component: asyncView(() => import(`../features/home/AssistantAlone.vue`), undefined, { mobile: `skip` }),
    },
];

const FRAME_BASES = { inside: `${SANDBOX_SEGMENT}/:sandbox`, home: `${HOME_SEGMENT}/:sandbox` } as const satisfies Record<FrameKind, string>;

// SAFETY: both tables are const literals whose own keys are exactly their page names; Object.entries only widens them.
const sandboxPages = Object.entries(SANDBOX_PAGES) as [SandboxPageName, string][];
// SAFETY: as above.
const accountPages = Object.entries(ACCOUNT_PAGES) as [AccountPageName, string][];

/**
 * The shell's child records for every page: each page of a sandbox in both frames, the account's pages inside a sandbox
 * and in Home's frame (static, so `/home/account` outranks `/home/<sandbox>`), and the old addresses of Settings' parts
 * under both (routeParts.ts).
 */
export const pageRoutes = (): RouteRecordRaw[] => {
    const frames: FrameKind[] = [`inside`, `home`];
    return [
        ...frames.flatMap((frame) => sandboxPages.map(([name, pattern]) => record(frame, FRAME_BASES[frame], name, pattern, SANDBOX_VIEWS[name]))),
        ...placeTabRecords(),
        ...frames.flatMap((frame) => FORMER_IN_FRAME.map((pattern) => formerRecord(frame, FRAME_BASES[frame], pattern))),
        ...settingsPartRoutes(`${FRAME_BASES.inside}/${ACCOUNT_PAGES.account.split(`/`)[0]}`, routeName(`inside`, `account`)),
        ...settingsPartRoutes(`${HOME_SEGMENT}/${ACCOUNT_PAGES.account.split(`/`)[0]}`, routeName(`home`, `account`)),
        ...accountPages.flatMap(([name, pattern]) => [
            record(`inside`, FRAME_BASES.inside, name, pattern, ACCOUNT_VIEWS[name]),
            record(`home`, HOME_SEGMENT, name, pattern, ACCOUNT_VIEWS[name]),
        ]),
    ];
};
