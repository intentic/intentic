import type { BookmarkNode } from "@intentic/sandbox-contract/schemas/bookmarks";
import type { BrowserPermission, PermissionSetting } from "@intentic/sandbox-contract/schemas/browser-tools";
import type { BrowsingForget, BrowsingHistory } from "@intentic/sandbox-contract/schemas/browsing";
import type { AppMark } from "@intentic/sandbox-contract/schemas/native-apps";
import type { Component } from "vue";
import type { SandboxPresence } from "../../../client/sandbox/wake/sandboxPresence";

/* INTENTIC BROWSER, AS THE APP KEEPS IT (2026-12-22, its src-tauri/src/browser.rs): the tabs
   whose pages run on this computer, each in a webview the app lays over the rectangle this page leaves for it. The page
   draws the strip, the address bar and the new tab (local/browser/LocalBrowser.vue), in This computer and in a window of
   the browser's own alike. */

/** How a page looks now: dark by itself, made dark by the browser, or as it was made (its browser/looks.rs). */
export type LocalBrowserLook = `own` | `ours` | `off`;

/** When a light site is shown in the dark: never, while Intentic is dark, or always. */
export type LocalBrowserDark = `never` | `app` | `always`;

/** Whether adverts and trackers are kept out, as its browser/blocker.rs shows it. */
export interface LocalBrowserBlocker {
    /** On a site nothing was said of. */
    readonly on: boolean;
    /** Whether cookie notices are hidden with them. */
    readonly notices: boolean;
    /** Whether sites are kept from knowing their reader again; none in an app older than that. */
    readonly strict?: boolean;
    /** On the site in front. */
    readonly here: boolean;
    /** Whether what was kept out is counted: not on Linux, whose engine does not say. */
    readonly counts: boolean;
}

/** One thing the page in a tab has on the bar, after its address (its browser/bar.rs): a sandbox's own, or a shortcut the
 *  site's manifest names. What it is, never how it looks. */
export interface LocalBrowserBarItem {
    readonly id: string;
    /** A glyph of the editor's by its name; with none, or one this page does not know, its label is drawn. */
    readonly icon?: string;
    readonly label: string;
    /** How many of it wait for the reader. */
    readonly count?: number;
    /** It is what the page shows now. */
    readonly on?: boolean;
}

/** Why a tab on a file, a folder or an archive of this computer shows nothing (its browser/documents.rs). */
export type LocalBrowserTrouble = `gone` | `denied` | `locked` | `tooLarge` | `failed`;

export interface LocalBrowserTab {
    readonly id: number;
    /** Empty for a new tab, which this page draws itself; `file:` of this computer's own, a folder's ending in `/`. */
    readonly url: string;
    readonly title?: string;
    /** The site's icon, as a `data:` URL. */
    readonly favicon?: string;
    readonly loading: boolean;
    /** Where it set out for, until that address answers, and since when. */
    readonly going?: { readonly url: string; readonly since: number };
    readonly back: boolean;
    readonly forward: boolean;
    /** Not known until its page has come. */
    readonly look?: LocalBrowserLook;
    /** Its page is one to read, an article say, and can be read as a document. */
    readonly readable?: boolean;
    /** It is read as one, which this page draws (its browser/reading.rs): how far, in parts of it, and whether what it is made
     *  of has come. */
    readonly reading?: { readonly at: number; readonly here: boolean };
    /** How much its page asked for and was not let have. */
    readonly blocked?: number;
    /** The Chrome Web Store's page has no button of its own that works in it. */
    readonly bareStore?: boolean;
    /** Its page's process died: nothing is drawn there until it is reloaded. */
    readonly crashed?: boolean;
    /** What it is on is of this computer, and was not opened. */
    readonly trouble?: LocalBrowserTrouble;
    /** An agent opened it. */
    readonly agent?: boolean;
    /** Held at the strip's start, as its icon alone. */
    readonly pinned?: boolean;
    /** The editor draws its page, and no site (its browser/tabs.rs `Drawn`): the `editor` itself, on a sandbox or a page of
     *  the person's own, or one `app` or panel of a sandbox's. */
    readonly drawn?: `editor` | `app`;
    /** The sandbox such a page is of, by the id it has in the roster. */
    readonly sandbox?: string;
    /** What its page has on the bar. */
    readonly bar?: readonly LocalBrowserBarItem[];
    /** It is in a window of its own (its browser/own_window.rs), and stands on the strip as out; `front`: that window has the
     *  keyboard. */
    readonly window?: { readonly front: boolean };
}

/** What a document is made of, as its page or its site gave it: text, of which nothing runs. */
export interface LocalBrowserSource {
    /** Where it was found, which its links are meant from. */
    readonly url: string;
    readonly kind: `html` | `markdown`;
    readonly text: string;
}

/** Where the pointer is, in this page's pixels, of which it is `viewport` wide. */
export interface LocalBrowserPointer {
    readonly x: number;
    readonly y: number;
    readonly viewport: number;
}

/** What a drag of tab `id` off the strip says to the app, whose window for it follows the pointer until it is let go. */
export type LocalBrowserCarry =
    /** `grip`: where in that window the pointer holds it, from its corner. */
    | { readonly do: `lift`; readonly id: number; readonly at: LocalBrowserPointer; readonly grip: readonly [number, number] }
    /** `over`: over the strip again, where it is a tab among the others and no window is seen. */
    | { readonly do: `move`; readonly at: LocalBrowserPointer; readonly over: boolean }
    /** Let go: a window where it is, or, over the strip, back at place `to` of the tabs. */
    | { readonly do: `drop`; readonly to?: number }
    | { readonly do: `cancel` };

/** The window of a tab's own, dragged back by its bar over this strip. */
export interface LocalBrowserDocking {
    /** The tab in it. */
    readonly id: number;
    /** How far along this page the pointer is, of `viewport`. */
    readonly x: number;
    readonly viewport: number;
    /** `over` the strip, `left` it again, or `dropped` there: put it back where it stands now. */
    readonly now: `over` | `left` | `dropped`;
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

/** A script an agent wrote, as its header says of itself. */
export interface LocalBrowserScriptAbout {
    readonly name: string;
    /** Either may be empty. */
    readonly version: string;
    readonly description: string;
    /** The sites it runs on, by their origins. */
    readonly sites: readonly string[];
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
    /** The reverse: that account's sign-in for the site, in the place of the reader's own here. */
    | { readonly kind: `lend`; readonly site: string; readonly account: string }
    /** To install a script, or to change one that is installed. Its code is asked for (`scriptCode`). */
    | { readonly kind: `script`; readonly script: LocalBrowserScriptAbout; readonly update: boolean }
    /** A sandbox that wants its agents let in here. */
    | { readonly kind: `pair` }
);

/** An installed script (its browser/scripts.rs). */
export interface LocalBrowserScript extends LocalBrowserScriptAbout {
    readonly id: string;
    /** The sandbox whose agent wrote it. */
    readonly by: string;
    readonly on: boolean;
    /** Why it does not run now; the site it is about, for the last two. */
    readonly stopped: { readonly why: `person` | `agent` | `paused` | `site` | `readOnly`; readonly site?: string } | null;
    readonly lastError: string | null;
}

/** Which script's text is wanted: the one a question is about, or an installed one. */
export type LocalBrowserScriptRef = { readonly ask: number } | { readonly script: string };

/** One call an agent made here, in parts for this page to say (its browser/activity.rs). */
export interface LocalBrowserDone {
    /** Epoch milliseconds. */
    readonly at: number;
    /** Whose agent: the sandbox, or the harness on this computer. */
    readonly by: string;
    readonly tool: string;
    readonly what?: string;
    /** By its origin. */
    readonly site?: string;
    /** False for one that was refused or failed. */
    readonly ok: boolean;
}

/** What agents may do here for good (its browser/agent_access.rs), whose they are, and what they ask now. */
export interface LocalBrowserAgents {
    /** Everything they do here is refused until they are let go on. */
    readonly paused: boolean;
    /** Each allowed site, by its origin. */
    readonly sites: Readonly<Record<string, `read` | `act`>>;
    readonly sandboxes: readonly LocalBrowserSandbox[];
    readonly asks: readonly LocalBrowserAsk[];
    readonly scripts: readonly LocalBrowserScript[];
    /** Newest first. */
    readonly activity: readonly LocalBrowserDone[];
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
    /** The tab in front. */
    readonly active: number | null;
    /** The tab whose page is on screen in its place; what this page drew there is to be seen until it is. */
    readonly laid?: number | null;
    /** The colour the page in front comes on, where it is to be shown in the dark. */
    readonly ground?: string | null;
    /** Closed tabs, newest first, under the ids they had. */
    readonly closed: readonly LocalBrowserTab[];
    /** A private window: nothing of it is kept, and no agent sees it. */
    readonly private?: boolean;
    readonly dark?: LocalBrowserDark;
    readonly blocker?: LocalBrowserBlocker;
    readonly asking?: LocalBrowserAsking | null;
    /** This window has no strip: it is that of one tab taken out of another's. */
    readonly own?: boolean;
    /** This window is Intentic OS's screen, and its strip the bar of it: it is neither closed nor moved (its browser/screen.rs). */
    readonly screen?: boolean;
    /** The windows of the apps that run on this computer. */
    readonly native?: readonly LocalBrowserNative[];
}

/** A window an app of a sandbox on this computer drew itself (its browser/native.rs): no page is in it. */
export interface LocalBrowserNative {
    readonly window: number;
    /** Its sandbox, where the person's list has it. */
    readonly sandbox?: string;
    readonly name: string;
    /** It has the keyboard. */
    readonly front: boolean;
}

export type LocalBrowserAct =
    | { readonly do: `open`; readonly url?: string }
    | { readonly do: `close` | `select` | `back` | `forward` | `reload` | `stop`; readonly id: number }
    | { readonly do: `navigate`; readonly id: number; readonly url: string }
    | { readonly do: `move`; readonly id: number; readonly to: number }
    | { readonly do: `pin`; readonly id: number; readonly pinned: boolean }
    /** The same of one of the person's sandboxes, open here or not. */
    | { readonly do: `pinSandbox`; readonly sandbox: string; readonly pinned: boolean }
    | { readonly do: `reopen`; readonly id?: number }
    /** Its page read as a document, or seen as it is. */
    | { readonly do: `read`; readonly id: number; readonly on: boolean }
    /** A link of that document: another document in its place, or the page where there is none to read. */
    | { readonly do: `readLink`; readonly id: number; readonly url: string }
    /** How far the document at `url` is read, and what it calls itself. */
    | { readonly do: `readTo`; readonly id: number; readonly url: string; readonly at: number; readonly title?: string }
    /** The tab on `path` of the editor's: a sandbox, which has one tab and is come back to as it was left, or a page of the
     *  person's own. */
    | { readonly do: `sandbox`; readonly path: string }
    /** What tab `id`'s page has on the bar was pressed. */
    | { readonly do: `bar`; readonly id: number; readonly item: string }
    | { readonly do: `takeOut`; readonly id: number }
    /** With no tab said, the one whose window this is; with no place, where it stood. */
    | { readonly do: `putBack`; readonly id?: number; readonly to?: number }
    | { readonly do: `raiseNative` | `closeNative`; readonly window: number }
    /** Kept in Intentic OS's dock, where the pointer let go of it if it was carried there, or taken out of it. */
    | { readonly do: `dock`; readonly sandbox: string; readonly on: boolean }
    /** One carried over the dock, `x` along this page; none where it is over it no more. */
    | { readonly do: `overDock`; readonly sandbox?: string; readonly x: number };

/** One of the person's sandboxes, as a new tab and the strip draw it. */
export interface LocalBrowserListed {
    readonly id: string;
    readonly name: string;
    readonly image?: string;
    /** A word a later app says and this page does not know draws nothing. */
    readonly presence?: SandboxPresence;
    /** How many cards wait for the reader there. */
    readonly needsYou?: number;
    readonly working?: number;
    /** It runs on this computer, so what is opened of it is drawn here and not sent over the network. */
    readonly here?: boolean;
    /** It is in Intentic OS's dock. */
    readonly docked?: boolean;
    /** The person's choice, on every computer they sign in on: its tab leads the strip, and a new tab has its apps. */
    readonly pinned?: boolean;
    readonly apps?: readonly LocalBrowserSandboxApp[];
}

/** A program installed in a pinned sandbox, as a new tab draws and opens it. */
export interface LocalBrowserSandboxApp {
    readonly key: string;
    readonly name: string;
    readonly mark: AppMark;
    readonly running?: boolean;
    /** Which of its sandbox's screens it opens on, where the sandbox is not to pick (AppOpenSchema). */
    readonly where?: `desktop` | `screen`;
}

/** Who is signed in to Intentic on this computer. */
export interface LocalBrowserAccount {
    readonly email: string;
    readonly name?: string;
    readonly image?: string;
}

/** The person's sandboxes, in their own order, which Alt+1–9 counts. */
export interface LocalBrowserRoster {
    readonly signedIn: boolean;
    readonly account?: LocalBrowserAccount;
    readonly sandboxes: readonly LocalBrowserListed[];
    /** How much of the bottom of Intentic OS's screen its dock has, which is none while nothing is in it. On its screen alone. */
    readonly dock?: number;
}

/** The rectangle left for the page in front, in this page's CSS pixels. */
export interface LocalBrowserPlace {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    /** How wide and how high this page is in those pixels, which the app's own may not match. */
    readonly viewport: number;
    readonly tall: number;
}

/** A part of that rectangle something of this page's lies over: the web page is cut out there. */
export interface LocalBrowserCut {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    /** How round its corners are. */
    readonly round: number;
}

/** Something this page draws, asked for by a key pressed while a web page had the keyboard. */
export type LocalBrowserWanted = `address` | `history` | `star` | `bookmarksBar`;

export interface LocalBrowserMenuWords {
    readonly openTab: string;
    readonly openWindow: string;
    readonly openPrivate: string;
    readonly openImage: string;
    /** With `{text}` where what is searched for stands, and the same with nothing to name. */
    readonly search: string;
    readonly searchSelection: string;
    /** The search engine's address, up to what is searched for. */
    readonly searchAt: string;
}

export interface LocalBrowserHost {
    /** This page lies on the web page wherever something of it hangs there, and is seen through where it draws nothing:
     *  under a dialog the page itself is seen, and not its picture. */
    readonly seesThrough?: boolean;
    /** What opens under a sign of the system's bar on Intentic OS's screen (shell/os/OsSigns.vue): handed the sign's `panel`
     *  and the machine's `status`, it says `close` once it is done with. Who hosts this page has the way to the settings. */
    readonly systemPanel?: Component;
    state(): Promise<LocalBrowserState>;
    onState(listener: (state: LocalBrowserState) => void): () => void;
    onWanted(listener: (what: LocalBrowserWanted) => void): () => void;
    act(act: LocalBrowserAct): Promise<void>;
    /** A tab dragged off the strip, each step of it as it comes. */
    carry(step: LocalBrowserCarry): Promise<void>;
    onDocking(listener: (docking: LocalBrowserDocking) => void): () => void;
    /** Opens each of what was just let go on this page in a tab: files, folders, archives. Said in the drop's own event. */
    drop(files: FileList): void;
    /** Files are over this page, or no longer, where its own events do not say so and the app opens them by itself. */
    onFilesOver(listener: (over: boolean) => void): () => void;
    /** The person and their sandboxes; none in a window that has none (a private one). */
    roster(): Promise<LocalBrowserRoster | undefined>;
    /** The tabs of the browser's other windows. Selected, one is brought to the front there. */
    elsewhere(): Promise<readonly LocalBrowserTab[]>;
    onRoster(listener: (roster: LocalBrowserRoster) => void): () => void;
    /** Where the page in front is laid, less the parts something of this page's lies over; nowhere while this page draws
     *  there itself. `tab` is the one this page had in front as it said so. */
    place(place: LocalBrowserPlace | undefined, cuts: readonly LocalBrowserCut[], tab: number | undefined): Promise<void>;
    /** The page in front as it looks now, drawn in its place under a dialog that takes the whole window. */
    picture(): Promise<Blob | undefined>;
    /** The keyboard to the page in front. */
    focusPage(): Promise<void>;
    /** What the document tab `id` reads is made of, once that has come. */
    readingSource(id: number): Promise<LocalBrowserSource | undefined>;
    /** A picture of that document as an address to draw, had from its site with no cookie; none where there is none. */
    readingPicture(id: number, url: string): Promise<string | undefined>;
    history(since: string | undefined): Promise<BrowsingHistory>;
    forget(what: BrowsingForget): Promise<number>;
    /** What a page's right-click menu says of what it can do with a link, a picture or a selection. */
    menuWords(words: LocalBrowserMenuWords): Promise<void>;
    /** Each site's icon as an address to draw, by its host without `www.`, for the sites in the history. */
    icons(): Promise<ReadonlyMap<string, string>>;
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
    /** A script's text: of one being asked about, with the one it would replace, or of an installed one. */
    scriptCode(of: LocalBrowserScriptRef): Promise<{ readonly source: string; readonly previous?: string }>;
    turnScript(id: string, on: boolean): Promise<void>;
    removeScript(id: string): Promise<void>;
    clearAgentActivity(): Promise<void>;
    disconnectSandbox(url: string): Promise<void>;
    /** The workspace, where a sandbox is connected to this browser. */
    connectSandbox(): Promise<void>;
    /** Opens a tab's page in a sandbox's own browser, and the workspace on it; with the reader's sign-in for its site
     *  where they said yes to that just now. */
    sendTab(id: number, sandbox: string, signIn: boolean): Promise<void>;
    /** The extensions added here; none at all where this computer's engine runs no store's. */
    extensions(): Promise<readonly LocalBrowserExtension[] | undefined>;
    onExtensions(listener: (list: readonly LocalBrowserExtension[] | undefined) => void): () => void;
    /** The button a store's own page has for an extension was pressed in the tab in front. */
    onExtensionWanted(listener: (wanted: { readonly store: LocalBrowserExtensionStore; readonly id: string }) => void): () => void;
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
    /** When light sites are shown in the dark, for every one nothing was said of. */
    dark(when: LocalBrowserDark): Promise<void>;
    /** Shows the site in front in the dark, or as it was made; with neither, the other of what it is. */
    darkSite(on?: boolean): Promise<void>;
    /** Keeps adverts and trackers out of every site nothing was said of, or of none; cookie notices with them; and is
     *  `strict` with what a site learns. */
    blocker(on: boolean, notices: boolean, strict: boolean | undefined): Promise<void>;
    /** Keeps them out of the site in front, or lets it have them, and loads its page again. */
    blockerSite(on: boolean): Promise<void>;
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
