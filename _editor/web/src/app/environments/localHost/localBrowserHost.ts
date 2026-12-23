import type { BookmarkNode } from "@intentic/sandbox-contract/schemas/bookmarks";
import type { BrowserPermission, PermissionSetting } from "@intentic/sandbox-contract/schemas/browser-tools";
import type { BrowsingForget, BrowsingHistory } from "@intentic/sandbox-contract/schemas/browsing";

/* INTENTIC BROWSER, AS THE APP KEEPS IT (2026-12-22; its src-tauri/src/browser.rs, docs/architecture/browser.md): the tabs
   whose pages run on this computer, each in a webview the app lays over the rectangle this page leaves for it. The page
   draws the strip, the address bar and the new tab (local/browser/LocalBrowser.vue), in This computer and in a window of
   the browser's own alike. */

export interface LocalBrowserTab {
    readonly id: number;
    /** Empty for a new tab, which this page draws itself. */
    readonly url: string;
    readonly title?: string;
    /** The site's icon, as a `data:` URL. */
    readonly favicon?: string;
    readonly loading: boolean;
    readonly back: boolean;
    readonly forward: boolean;
    /** Its page's process died: nothing is drawn there until it is reloaded. */
    readonly crashed?: boolean;
    /** An agent opened it. */
    readonly agent?: boolean;
    /** Held at the strip's start, as its icon alone. */
    readonly pinned?: boolean;
}

/** What the page in front asks to use of this computer, until the reader answers. */
export interface LocalBrowserAsking {
    readonly id: number;
    /** The site, by its origin. */
    readonly site: string;
    readonly permissions: readonly BrowserPermission[];
}

/** A sandbox this browser is paired with (its browser/sandboxes.rs): its agents ask to work here, and a tab goes to it. */
export interface LocalBrowserSandbox {
    /** Its address, which names it in what is asked of the app. */
    readonly url: string;
    readonly name: string;
    readonly host: string;
    /** `joining`: said yes to, its code not redeemed yet; `failed`: it was not, and `why`. */
    readonly state: `open` | `connecting` | `joining` | `failed`;
    readonly why?: string;
}

/** One action on a page, in parts, for this page to say in the reader's language (`_devices/host-agents`, browser/consent.ts). */
export interface LocalBrowserDeed {
    readonly kind: string;
    readonly what?: string;
    readonly text?: string;
    readonly submit?: boolean;
}

/** What a sandbox's agents ask the reader, waiting for their press (its browser/asking.rs). */
export type LocalBrowserAsk = {
    readonly id: number;
    /** The sandbox that asks: what the reader calls it, and where it is. */
    readonly name: string;
    readonly host: string;
} & (
    | { readonly kind: `site`; readonly site: string; readonly why: string }
    | { readonly kind: `deed`; readonly site: string; readonly about: string; readonly deed: LocalBrowserDeed }
    | { readonly kind: `signIn`; readonly site: string; readonly account: string }
    /** A sandbox that wants its agents let in here. */
    | { readonly kind: `pair` }
);

/** What agents may do here for good (its browser/agent_access.rs), whose they are, and what they ask now. */
export interface LocalBrowserAgents {
    /** Everything they do here is refused until they are let go on. */
    readonly paused: boolean;
    /** Each allowed site, by its origin. */
    readonly sites: Readonly<Record<string, `read` | `act`>>;
    readonly sandboxes: readonly LocalBrowserSandbox[];
    readonly asks: readonly LocalBrowserAsk[];
}

/** Where an extension comes from. */
export type LocalBrowserExtensionStore = `chrome` | `edge`;

/** What an extension reaches of the reader's: the sites it reads and changes, and what else, as its manifest names it. */
export interface LocalBrowserExtensionReach {
    readonly everySite: boolean;
    readonly sites: readonly string[];
    readonly uses: readonly string[];
}

/** One extension (its browser/extensions.rs), added or offered. */
export interface LocalBrowserExtension {
    readonly id: string;
    readonly store: LocalBrowserExtensionStore;
    readonly name: string;
    readonly version: string;
    /** Its picture, as a `data:` URL. */
    readonly icon: string | null;
    readonly reach: LocalBrowserExtensionReach;
    readonly on: boolean;
    /** It has a page its button opens, and one of settings. */
    readonly popup: boolean;
    readonly options: boolean;
    /** A newer version is there that reaches further, and waits for a yes. */
    readonly waiting: boolean;
}

export interface LocalBrowserState {
    readonly tabs: readonly LocalBrowserTab[];
    readonly active: number | null;
    /** Closed tabs, newest first, under the ids they had. */
    readonly closed: readonly LocalBrowserTab[];
    /** A private window: nothing of it is kept, and no agent sees it. */
    readonly private?: boolean;
    readonly asking?: LocalBrowserAsking | null;
}

export type LocalBrowserAct =
    | { readonly do: `open`; readonly url?: string }
    | { readonly do: `close` | `select` | `back` | `forward` | `reload` | `stop`; readonly id: number }
    | { readonly do: `navigate`; readonly id: number; readonly url: string }
    | { readonly do: `move`; readonly id: number; readonly to: number }
    | { readonly do: `pin`; readonly id: number; readonly pinned: boolean }
    | { readonly do: `reopen`; readonly id?: number };

/** The rectangle left for the page in front, in this page's CSS pixels. */
export interface LocalBrowserPlace {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    /** How wide this page is in those pixels, which the app's own may not match. */
    readonly viewport: number;
}

export interface LocalBrowserHost {
    state(): Promise<LocalBrowserState>;
    onState(listener: (state: LocalBrowserState) => void): () => void;
    /** The keyboard is wanted in the address bar: Ctrl+L or Ctrl+T pressed while a page had it. */
    onAddress(listener: () => void): () => void;
    act(act: LocalBrowserAct): Promise<void>;
    /** Where the page in front is laid; nowhere while this page draws something of its own there. */
    place(place: LocalBrowserPlace | undefined): Promise<void>;
    /** The page in front as it looks now, drawn in its place while something of this page's lies over it. */
    picture(): Promise<Blob | undefined>;
    /** The keyboard to the page in front. */
    focusPage(): Promise<void>;
    history(since: string | undefined): Promise<BrowsingHistory>;
    forget(what: BrowsingForget): Promise<number>;
    /** The bookmarks as kept, depth first; empty before any were. */
    bookmarks(): Promise<readonly BookmarkNode[]>;
    /** Keeps them whole, and every window of the browser hears of it. */
    keepBookmarks(nodes: readonly BookmarkNode[]): Promise<void>;
    onBookmarks(listener: () => void): () => void;
    agents(): Promise<LocalBrowserAgents>;
    onAgents(listener: (agents: LocalBrowserAgents) => void): () => void;
    /** What agents may do on a site from now on; nothing, with no mode. */
    allowAgents(site: string, mode: `read` | `act` | undefined): Promise<void>;
    pauseAgents(paused: boolean): Promise<void>;
    /** Whether this page draws the browser now, and can show what an agent asks. */
    watchAgents(on: boolean): Promise<void>;
    /** Something was asked, and this is the page to show it. */
    onAgentsAsk(listener: () => void): () => void;
    /** `read`, `act` or `no` to a site; `yes` or `no` to anything else. */
    answerAgents(id: number, answer: `read` | `act` | `yes` | `no`): Promise<void>;
    disconnectSandbox(url: string): Promise<void>;
    /** The workspace, where a sandbox is connected to this browser. */
    connectSandbox(): Promise<void>;
    /** Opens a tab's page in a sandbox's own browser, and the workspace on it; with the reader's sign-in for its site
     *  where they said yes to that just now. */
    sendTab(id: number, sandbox: string, signIn: boolean): Promise<void>;
    /** The extensions added here; none at all where this computer's engine runs no store's. */
    extensions(): Promise<readonly LocalBrowserExtension[] | undefined>;
    onExtensions(listener: (list: readonly LocalBrowserExtension[] | undefined) => void): () => void;
    /** What a store's extension is and reaches, before anything of it runs. */
    offerExtension(store: LocalBrowserExtensionStore, id: string): Promise<LocalBrowserExtension>;
    /** Adds the version the reader was shown. */
    addExtension(store: LocalBrowserExtensionStore, id: string, version: string): Promise<void>;
    turnExtension(id: string, on: boolean): Promise<void>;
    removeExtension(id: string): Promise<void>;
    /** Its settings in a tab, or the page its button opens in a panel under `at`. */
    openExtension(id: string, at: LocalBrowserPlace | `settings`): Promise<void>;
    /** Passwords, which keeps this browser's sign-ins, or its bringing in of another browser's. */
    openPasswords(at: `kept` | `import`): Promise<void>;
    /** What a search engine answered at its suggestion address: the app asks, since this page may ask no site anything. */
    suggest(url: string): Promise<string>;
    /** A window of the browser's own, a private one where asked for. */
    newWindow(options?: { readonly private: boolean }): Promise<void>;
    /** The reader's answer to `asking`; `once` lasts until the tab leaves the site. */
    answer(id: number, reply: `allow` | `once` | `block`): Promise<void>;
    /** What the site in front may use of this computer: each thing it can ask for, as decided. */
    permissions(): Promise<readonly { readonly permission: BrowserPermission; readonly setting: PermissionSetting }[]>;
    permit(permission: BrowserPermission, setting: PermissionSetting): Promise<void>;
    /** Forgets everything the site in front keeps here, its sign-in with it, and loads its page again. */
    clearSite(): Promise<void>;
    /** Whether links from other programs open here. */
    isDefault(): Promise<boolean>;
    /** Asks the system to open links here; Windows asks the reader in its own Settings. */
    makeDefault(): Promise<void>;
}
