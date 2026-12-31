import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { BrowserPermission } from "@intentic/sandbox-contract/schemas/browser-tools";
import { IntenticOsPrintedSchema, IntenticOsPrintersSchema } from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import type {
    LocalBrowserAgents,
    LocalBrowserDownload,
    LocalBrowserExtension,
    LocalBrowserHost,
    LocalBrowserPlaying,
    LocalBrowserRoster,
    LocalBrowserSource,
    LocalBrowserState,
    LocalBrowserTranslationJob,
    LocalBrowserWanted,
} from "@intentic/web/local-host";
import { defineAsyncComponent } from "vue";

// The browser on this computer, answered by the app (src-tauri/src/browser.rs): each verb is one of its commands, and what
// it says comes to this webview alone.

const heard = <Said>(event: string, listener: (said: Said) => void): (() => void) => {
    const listening = getCurrentWebview().listen<Said>(event, ({ payload }) => listener(payload));
    return () => void listening.then((stop) => stop());
};

// WebView2's bridge, as far as this uses it. The message is a string, as nativeCopy.ts says why.
interface WebviewBridge {
    postMessageWithAdditionalObjects?(message: string, objects: ArrayLike<unknown>): void;
}

// No page is told where a file dropped on it is; the app is, of files posted to it. That is Windows's: under WebKitGTK no
// page hears of files at all, and the app takes the drop itself (its browser/drops.rs). An engine of the browser's own knows
// them, and is told only that they are the app's to open.
const drop = (files: FileList): void => {
    const { chrome, __INTENTIC_DROPPED__: dropped } = globalThis as { chrome?: { webview?: WebviewBridge }; __INTENTIC_DROPPED__?: () => void };
    if (dropped !== undefined) {
        dropped();
        return;
    }
    chrome?.webview?.postMessageWithAdditionalObjects?.(JSON.stringify({ intentic: `browser-drop` }), files);
};

const pictureOf = async (asked: Promise<ArrayBuffer>): Promise<Blob | undefined> => {
    const bytes = await asked;
    return bytes.byteLength === 0 ? undefined : new Blob([bytes]);
};

const SystemPanel = defineAsyncComponent(() => import(`../systemPanel/SystemPanel.vue`));

export const browserHost = (): LocalBrowserHost => ({
    // On an engine of its own, which hands this page what it hears itself (browser/engine/window.rs `SHIM`).
    seesThrough: `__INTENTIC_HEARD__` in window,
    // Only where a sign is pressed, on Intentic OS: a browser anywhere else never fetches it.
    systemPanel: SystemPanel,
    state: () => invoke<LocalBrowserState>(`browser_state`),
    onState: (listener) => heard(`browser://state`, listener),
    onWanted: (listener) => heard<LocalBrowserWanted>(`browser://ask`, listener),
    act: (act) => invoke(`browser_act`, { act }),
    drop,
    onFilesOver: (listener) => heard(`browser://files-over`, listener),
    roster: async () => (await invoke<LocalBrowserRoster | null>(`browser_roster`)) ?? undefined,
    onRoster: (listener) => heard(`browser://roster`, listener),
    place: (place, cuts, tabs, own, rows, hanging, room) =>
        invoke(`browser_place`, { place: place ?? null, cuts, tabs, own, rows, hanging, room: room ?? null }),
    picture: (id) => pictureOf(invoke(`browser_picture`, { id })),
    dialogs: (own, hanging) => pictureOf(invoke(`browser_dialogs`, { own, hanging })),
    onDialogs: (listener) => heard(`browser://dialogs`, listener),
    playing: () => invoke<readonly LocalBrowserPlaying[]>(`browser_playing`),
    onPlaying: (listener) => heard(`browser://playing`, listener),
    play: (id, does) => invoke(`browser_play`, { id, does }),
    focusPage: () => invoke(`browser_focus_page`),
    readingSource: async (id) => (await invoke<LocalBrowserSource | null>(`browser_reading`, { id })) ?? undefined,
    readingPicture: async (id, url) => (await invoke<string | null>(`browser_reading_picture`, { id, url })) ?? undefined,
    elsewhere: () => invoke(`browser_elsewhere`),
    history: (since) => invoke(`browser_history`, { since: since ?? null }),
    forget: (what) => invoke(`browser_forget`, { what }),
    menuWords: (words) => invoke(`browser_menu_words`, { words }),
    addAccount: (name) => invoke<number>(`browser_account_add`, { name }),
    renameAccount: (id, name) => invoke(`browser_account_rename`, { id, name }),
    removeAccount: (id) => invoke(`browser_account_remove`, { id }),
    onNameAccount: (listener) => heard(`browser://account`, listener),
    icons: async () => new Map(Object.entries(await invoke<Readonly<Record<string, string>>>(`browser_icons`))),
    agents: () => invoke<LocalBrowserAgents>(`browser_agents`),
    onAgents: (listener) => heard(`browser://agents`, listener),
    allowAgents: (site, mode) => invoke(`browser_allow_agents`, { site, mode: mode ?? null }),
    pauseAgents: (paused) => invoke(`browser_pause_agents`, { paused }),
    watchAgents: (on) => invoke(`browser_watch_agents`, { on }),
    onAgentsAsk: (listener) => heard(`browser://agents-ask`, listener),
    answerAgents: (id, answer) => invoke(`browser_answer_agents`, { id, answer }),
    scriptCode: async (of) => {
        const { source, previous } = await invoke<{ source: string; previous: string | null }>(`browser_script_code`, of);
        return previous === null ? { source } : { source, previous };
    },
    turnScript: (id, on) => invoke(`browser_script_turn`, { id, on }),
    removeScript: (id) => invoke(`browser_script_remove`, { id }),
    clearAgentActivity: () => invoke(`browser_clear_agent_activity`),
    disconnectSandbox: (url) => invoke(`browser_disconnect_sandbox`, { url }),
    connectSandbox: () => invoke(`browser_connect_sandbox`),
    sendTab: (id, sandbox, signIn) => invoke(`browser_send`, { id, sandbox, signIn }),
    extensions: async () => (await invoke<readonly LocalBrowserExtension[] | null>(`browser_extensions`)) ?? undefined,
    onExtensions: (listener) => heard<readonly LocalBrowserExtension[] | null>(`browser://extensions`, (list) => listener(list ?? undefined)),
    onExtensionWanted: (listener) => heard(`browser://extension-wanted`, listener),
    offerExtension: (store, id) => invoke<LocalBrowserExtension>(`browser_extension_offer`, { store, id }),
    addExtension: (store, id, version) => invoke(`browser_extension_add`, { store, id, version }),
    turnExtension: (id, on) => invoke(`browser_extension_turn`, { id, on }),
    removeExtension: (id) => invoke(`browser_extension_remove`, { id }),
    openExtension: (id, at) => invoke(`browser_extension_open`, { id, settings: at === `settings`, at: at === `settings` ? null : at }),
    downloads: async () => (await invoke<readonly LocalBrowserDownload[] | null>(`browser_downloads`)) ?? undefined,
    onDownloads: (listener) => heard(`browser://downloads`, listener),
    actOnDownload: (id, does) => invoke(`browser_download_act`, { id, does }),
    clearDownloads: () => invoke(`browser_downloads_clear`),
    sendDownload: (id, sandbox) => invoke(`browser_download_send`, { id, sandbox }),
    fileDownload: (id, folder) => invoke(`browser_download_file`, { id, folder }),
    filing: async () => (await invoke<`on` | `off` | `offer` | null>(`browser_filing`)) ?? undefined,
    openFiling: () => invoke(`browser_filing_open`),
    openPasswords: (at) => invoke(`browser_passwords`, { bringIn: at === `import` }),
    suggest: (url) => invoke<string>(`browser_suggest`, { url }),
    newWindow: (options) => invoke(`browser_window`, { url: null, private: options?.private === true }),
    answer: (id, reply) => invoke(`browser_answer`, { id, reply }),
    stopSharing: (id) => invoke(`browser_stop_sharing`, { id }),
    restart: (now) => invoke(`browser_restart`, { now }),
    h264: (on) => invoke(`browser_h264`, { on }),
    h264Licence: () => invoke<string>(`browser_h264_licence`),
    logIn: (id, given) => invoke(`browser_log_in`, { id, given: given ?? null }),
    prints: {
        printers: async () => {
            const said = await invoke<unknown>(`browser_printers`);
            return said === null ? undefined : IntenticOsPrintersSchema.parse(said);
        },
        settings: () => invoke(`browser_printers_settings`),
        lay: (id, sheet) => invoke(`browser_print_lay`, { id, sheet }),
        pages: (id) => invoke<ArrayBuffer>(`browser_print_pages`, { id }),
        print: async (id, options) => IntenticOsPrintedSchema.parse(await invoke<unknown>(`browser_print`, { id, options })),
        save: (id) => invoke(`browser_print_save`, { id }),
        end: (id) => invoke(`browser_print_end`, { id }),
        cancel: (job) => invoke(`browser_print_cancel`, { job }),
    },
    dark: (when) => invoke(`browser_dark`, { when }),
    darkSite: (on) => invoke(`browser_dark_site`, { on: on ?? null }),
    translation: (language) => invoke(`browser_translation`, { language }),
    translate: (act) => invoke(`browser_translate`, { act }),
    onTranslate: (listener) => heard<LocalBrowserTranslationJob>(`browser://translate`, listener),
    translated: (job, texts) => invoke(`browser_translated`, { job, texts: texts ?? null }),
    translationPart: (name) => invoke<ArrayBuffer>(`browser_translation_part`, { name }),
    blocker: (on, notices, strict) => invoke(`browser_blocker`, { on, notices, strict: strict ?? null }),
    blockerSite: (on) => invoke(`browser_blocker_site`, { on }),
    permissions: async () => {
        const decided = await invoke<readonly { permission: BrowserPermission; setting: `allow` | `block` | null }[]>(`browser_permissions`);
        return decided.map(({ permission, setting }) => ({ permission, setting: setting ?? `ask` }));
    },
    permit: (permission, setting) => invoke(`browser_permit`, { permission, setting: setting === `ask` ? null : setting }),
    clearSite: () => invoke(`browser_clear_site`),
});
