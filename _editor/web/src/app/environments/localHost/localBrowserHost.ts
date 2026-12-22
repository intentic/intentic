import type { BookmarkNode } from "@intentic/sandbox-contract/schemas/bookmarks";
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
}

/** What agents on this computer may do here for good (its browser/agents.rs): each allowed site by its origin. */
export interface LocalBrowserAgents {
    /** Everything they do here is refused until they are let go on. */
    readonly paused: boolean;
    readonly sites: Readonly<Record<string, `read` | `act`>>;
}

export interface LocalBrowserState {
    readonly tabs: readonly LocalBrowserTab[];
    readonly active: number | null;
    /** Closed tabs, newest first, under the ids they had. */
    readonly closed: readonly LocalBrowserTab[];
}

export type LocalBrowserAct =
    | { readonly do: `open`; readonly url?: string }
    | { readonly do: `close` | `select` | `back` | `forward` | `reload` | `stop`; readonly id: number }
    | { readonly do: `navigate`; readonly id: number; readonly url: string }
    | { readonly do: `move`; readonly id: number; readonly to: number }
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
    /** What a search engine answered at its suggestion address: the app asks, since this page may ask no site anything. */
    suggest(url: string): Promise<string>;
    /** A window of the browser's own. */
    newWindow(): Promise<void>;
    /** Whether links from other programs open here. */
    isDefault(): Promise<boolean>;
    /** Asks the system to open links here; Windows asks the reader in its own Settings. */
    makeDefault(): Promise<void>;
}
