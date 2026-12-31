import type { BrowserPermission, PermissionSetting } from "@intentic/sandbox-contract/schemas/browser-tools";
import type { BrowsingForget, BrowsingHistory } from "@intentic/sandbox-contract/schemas/browsing";
import type { AppMark } from "@intentic/sandbox-contract/schemas/native-apps";
import type { Component } from "vue";
import type { SandboxPresence } from "../../../client/sandbox/wake/sandboxPresence";
import type { LocalPrinting, LocalPrints } from "./localPrinting";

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
    /** Whether a site that asks about cookies is told no, and its notice hidden. */
    readonly notices: boolean;
    /** Not in an app that only hides them. */
    readonly refuses?: boolean;
    /** Whether sites are kept from knowing their reader again; none in an app older than that. */
    readonly strict?: boolean;
    /** On the site in front. */
    readonly here: boolean;
    /** Whether what was kept out is counted: not on Linux, whose engine does not say. */
    readonly counts: boolean;
}

/** One thing the page in a tab has on the bar, beside its address (its browser/bar.rs): a sandbox's own, or a shortcut the
 *  site's manifest names. What it is, never how it looks. */
export interface LocalBrowserBarItem {
    readonly id: string;
    /** A glyph of the editor's by its name; with none, or one this page does not know, its label is drawn. */
    readonly icon?: string;
    readonly label: string;
    /** What it does, on a hover, where its label does not say. */
    readonly title?: string;
    /** Its label stands beside its glyph, where there is room. */
    readonly named?: boolean;
    /** How many of it wait for the reader. */
    readonly count?: number;
    /** It is what the page shows now. */
    readonly on?: boolean;
    /** In the middle of the bar, which the address makes room for; the rest stands after the address. */
    readonly centre?: boolean;
    /** It cannot be pressed now. */
    readonly off?: boolean;
    /** How it stands, where that is worth a colour. */
    readonly tone?: `good` | `warn` | `bad`;
    /** It is written in, or read, or chosen from; pressed, with none of them. */
    readonly field?: LocalBrowserBarField;
    readonly gauges?: readonly LocalBrowserBarGauge[];
    readonly choices?: readonly LocalBrowserBarChoice[];
}

/** What is written in: the words in it are the reader's while they write (local/browser/bar/heldText.ts). */
export interface LocalBrowserBarField {
    readonly text: string;
    /** The last of what was written that the page has read. */
    readonly heard: number;
    readonly hint?: string;
    /** How many were found, or which of them this is. */
    readonly tally?: string;
    readonly busy?: boolean;
    /** What it finds is a list in the page, which the arrow down goes into with the keyboard. */
    readonly into?: boolean;
    readonly toggles?: readonly LocalBrowserBarChoice[];
}

export interface LocalBrowserBarGauge {
    readonly icon?: string;
    readonly label: string;
    readonly value: string;
    /** How full, of a hundred. */
    readonly full: number;
}

export interface LocalBrowserBarChoice {
    readonly id: string;
    readonly icon?: string;
    readonly label: string;
    readonly title?: string;
    readonly on?: boolean;
}

/** What was done with one of them, where it is more than a press. */
export type LocalBrowserBarSaid =
    | { readonly is: `text`; readonly text: string; readonly nth: number }
    | { readonly is: `key`; readonly key: `enter` | `up` | `down`; readonly back?: boolean }
    | { readonly is: `choice`; readonly choice: string }
    /** Its field has the keyboard, which the page asked for. */
    | { readonly is: `keys` };

/** Where what was pressed stands over the page, as parts of the page's width: what it opens is drawn there, by the page. */
export interface LocalBrowserBarUnder {
    readonly from: number;
    readonly to: number;
}

/** Another account of the person's (its browser/accounts.rs): their sites are signed in to again there, beside the account they
 *  usually have. */
export interface LocalBrowserOtherAccount {
    readonly id: number;
    readonly name: string;
    /** Which of this page's colours is its (local/browser/accounts/accountMark.ts), counted from 0. */
    readonly colour: number;
}

/** The number of the one they usually have, which is in no list. */
export const USUAL_ACCOUNT = 0;

/** Why a tab on a file, a folder or an archive of this computer shows nothing (its browser/documents.rs). */
export type LocalBrowserTrouble = `gone` | `denied` | `locked` | `tooLarge` | `failed`;

/** The words looked for in a tab (its browser/find.rs), kept with it once the field for them is `open` no longer. */
export interface LocalBrowserFind {
    readonly text: string;
    readonly open: boolean;
    /** How many places they stand at; none until that is known. */
    readonly count?: number;
    /** Which of those is shown, from 1; 0 while that is not known, and in an engine that never says. */
    readonly at: number;
}

export interface LocalBrowserTab {
    readonly id: number;
    /** The id the strip has it by where it came in the place of another: still that one there, with something else in it. */
    readonly key?: number;
    /** Empty for a new tab, which this page draws itself; `file:` of this computer's own, a folder's ending in `/`. */
    readonly url: string;
    readonly title?: string;
    /** The site's icon, as a `data:` URL. */
    readonly favicon?: string;
    readonly loading: boolean;
    /** Its site took a press for itself, and what that leads to is not there yet; nothing loads meanwhile. */
    readonly moving?: boolean;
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
    /** The words looked for in it. */
    readonly find?: LocalBrowserFind;
    /** How much its page asked for and was not let have. */
    readonly blocked?: number;
    /** Its site asked about cookies and was told no. */
    readonly refused?: boolean;
    /** The Chrome Web Store's page has no button of its own that works in it. */
    readonly bareStore?: boolean;
    /** Its connection proves nothing, whatever the address says: its site's certificate is bad, or part of it came in the clear. */
    readonly unproven?: boolean;
    /** Its site is known to do harm, whether its page is here or the warning in its place. */
    readonly dangerous?: boolean;
    /** Its page's process died: nothing is drawn there until it is reloaded. */
    readonly crashed?: boolean;
    /** What it is on is of this computer, and was not opened. */
    readonly trouble?: LocalBrowserTrouble;
    /** An agent opened it. */
    readonly agent?: boolean;
    /** The account it is signed in with, by its number; none for the usual one. */
    readonly account?: number;
    /** Held at the strip's start, as its icon alone. */
    readonly pinned?: boolean;
    /** The address it was pinned at. */
    readonly home?: string;
    /** Its page has nothing before it, and Back closes it for the tab it was opened from. */
    readonly returns?: boolean;
    /** How large its page is, in hundredths of what it was made; not said where it is as it was made. */
    readonly zoom?: number;
    /** The editor draws its page, and no site (its browser/tabs.rs `Drawn`): the `editor` itself, on a sandbox or a page of
     *  the person's own, or one `app` or panel of a sandbox's. */
    readonly drawn?: `editor` | `app`;
    /** The sandbox such a page is of, by the id it has in the roster. */
    readonly sandbox?: string;
    /** What its page has on the bar. */
    readonly bar?: readonly LocalBrowserBarItem[];
    /** Tabs with the same number stand side by side: two or three of them, next to each other on the strip, left to right. */
    readonly split?: number;
    /** Its part of the width against theirs; 1 when not said. */
    readonly share?: number;
    /** It has no page: what fills its place is a window the screen of Intentic OS puts there (its shell/programs.rs), an `app`
     *  of a sandbox on this computer, the app's `own` main window, or a `folder`'s. Its address names nothing to go to. */
    readonly program?: `app` | `own` | `folder`;
    /** Which page of the app's stands in its `own` tab, by the first word of its route (localHost.ts `LocalTabHost`). */
    readonly page?: string;
    /** A window of its app is on its way, and stands in it once it is there: a program's tab has none until then. */
    readonly awaits?: boolean;
}

/** What a document is made of, as its page or its site gave it: text, of which nothing runs. */
export interface LocalBrowserSource {
    /** Where it was found, which its links are meant from. */
    readonly url: string;
    readonly kind: `html` | `markdown`;
    readonly text: string;
}

/** What plays in a tab, as its site names it (its browser/playing.rs). Of a private tab no more than that something does. */
export interface LocalBrowserPlaying {
    /** The tab, which may be another window's. */
    readonly id: number;
    readonly going: boolean;
    /** The tab's own title where its site names no track. */
    readonly title?: string;
    readonly artist?: string;
    /** Its picture, as a `data:` URL. */
    readonly art?: string;
    /** The site it is on; none for a page that is no site's. */
    readonly site?: string;
    /** How far it was, in seconds, as the clock said `since`. */
    readonly at: number;
    readonly since: number;
    /** None where it has no end, as a broadcast has none. */
    readonly length?: number;
    readonly rate: number;
    readonly muted: boolean;
    /** What it can be asked beside playing and stopping. */
    readonly can: readonly (`previous` | `next` | `seek`)[];
    /** It stopped in the middle, and nobody asked it to: `at` is where. */
    readonly broke?: boolean;
    readonly private?: boolean;
}

export type LocalBrowserPlay =
    | { readonly do: `play` | `pause` | `next` | `previous` }
    | { readonly do: `seek`; readonly to: number }
    | { readonly do: `mute`; readonly on: boolean };

/** Where the pointer is, in this page's pixels, of which it is `viewport` wide: outside of it too, while a button held keeps
 *  the pointer this page's. */
export interface LocalBrowserPointer {
    readonly x: number;
    readonly y: number;
    readonly viewport: number;
}

/** Another strip a tab can go to: a window's of this browser's, or, on Intentic OS, the one on another monitor. */
export interface LocalBrowserStripElsewhere {
    readonly id: string;
    /** What is in front there, or the monitor. */
    readonly name: string;
    readonly monitor?: boolean;
}

/** What the page in front asks to use of this computer, until the reader answers. */
/** A page asks for the screen each time, so it is nothing a site is set to. */
export type LocalBrowserPermission = BrowserPermission | `screen`;

export interface LocalBrowserAsking {
    readonly id: number;
    /** The site, by its origin. */
    readonly site: string;
    readonly permissions: readonly LocalBrowserPermission[];
}

/** A page that sees the screen, of a tab here or in another window. */
export interface LocalBrowserSharing {
    readonly tab: number;
    readonly site: string;
}

/** A name and a password that what is on the way to the page in front wants (the app's browser/logins.rs). */
export interface LocalBrowserLogin {
    readonly id: number;
    /** A site by its origin, or a proxy by its host. */
    readonly site: string;
    readonly proxy: boolean;
    /** What is typed is not encrypted on its way there. */
    readonly open: boolean;
    /** The last ones given did not do. */
    readonly again: boolean;
}

/** A sandbox this browser is paired with (its browser/sandboxes.rs): its agents ask to work here, and a tab goes to it. */
export interface LocalBrowserSandbox {
    /** Its address, which names it in what is asked of the app. */
    readonly url: string;
    /** What it is among the reader's own (`LocalBrowserListed`), where the app knows. */
    readonly id?: string;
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
    /** As those that are allowed are called. */
    readonly site?: string;
    /** False for one that was refused or failed. */
    readonly ok: boolean;
}

/** What agents may do here for good (its browser/agent_access.rs), whose they are, and what they ask now. */
export interface LocalBrowserAgents {
    /** Everything they do here is refused until they are let go on. */
    readonly paused: boolean;
    /** Each allowed site, by its origin, and by an account where it is signed in to with another one: `https://github.com #3
     *  Work`, which is no address (local/browser/agents/agentSites.ts). */
    readonly sites: Readonly<Record<string, `read` | `act`>>;
    /** On Intentic OS, where this computer's own agents work on every site but those in `off`, by the same names. */
    readonly device?: boolean;
    readonly off?: readonly string[];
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

/** A tab nobody looks at that keeps the computer at work (its browser/busy.rs). */
export interface LocalBrowserBusy {
    readonly tab: number;
    /** It can be put to sleep, and is as it was when it is looked at again. */
    readonly rests: boolean;
}

/** What the person took out of the pages of the site in front by hand (its browser/hidden.rs). */
export interface LocalBrowserHides {
    /** How many things are out of them. */
    readonly count: number;
    /** While they point at them: how many went since they began. */
    readonly picking?: number;
}

/** H.264 video, played by Cisco's decoder, which each computer fetches from Cisco (its browser/engine/openh264.rs). */
export interface LocalBrowserH264 {
    readonly on: boolean;
    /** The decoder is on its way. */
    readonly comes: boolean;
    /** It is as chosen once this browser started again. */
    readonly restart: boolean;
}

/** What to do with the pages in a language the reader does not read. */
export type LocalBrowserTranslating = `offer` | `always` | `never`;

/** Pages put into the reader's language on this computer (its browser/translate.rs). Languages go by their tags. */
export interface LocalBrowserTranslation {
    /** The page in front, where it is a website's. */
    readonly page: {
        /** What it is written in; not known of one that says too little. */
        readonly from: string | null;
        /** The reader reads that. */
        readonly read: boolean;
        readonly on: boolean;
        /** It is in a language the reader does not read, and they said nothing against. */
        readonly offered: boolean;
        /** There is what it takes to put this language into that one. */
        readonly can: boolean;
        /** What has yet to be fetched for that, in bytes, and how much of it came where it is on its way. */
        readonly fetch: number;
        readonly came: number | null;
        /** Why it is not done: what it takes did not come, could not do it, or the page is longer than one yes is good for. */
        readonly failed: `network` | `engine` | `long` | null;
    } | null;
    /** What pages are put into. */
    readonly to: string;
    /** The languages something was said of. */
    readonly choices: Readonly<Record<string, Exclude<LocalBrowserTranslating, `offer`>>>;
    /** What was fetched and is kept for it, in bytes. */
    readonly kept: number;
}

export type LocalBrowserTranslate =
    /** Puts tab `id`'s page into the reader's language, fetching what that takes, or shows it as it was. */
    | { readonly does: `on` | `off`; readonly id: number }
    /** It is in this language, or pages are to be put into that one. */
    | { readonly does: `from` | `to`; readonly id: number; readonly language: string }
    | { readonly does: `choose`; readonly language: string; readonly choice: LocalBrowserTranslating }
    /** Takes what was fetched off this computer. */
    | { readonly does: `forget` };

/** What translates `from` one language `to` another, by the names of its files (`translationPart`). */
export interface LocalBrowserTranslator {
    readonly script: string;
    readonly wasm: string;
    /** One, or two of which the second goes on from what the first made. */
    readonly models: readonly {
        readonly from: string;
        readonly to: string;
        readonly model: string;
        readonly lex: string;
        readonly vocabs: readonly string[];
    }[];
}

/** Words of a page for this page to translate. */
export interface LocalBrowserTranslationJob {
    readonly job: number;
    readonly with: LocalBrowserTranslator;
    /** `marked` ones have marks among their words, written as HTML is, which go where those words go. */
    readonly texts: readonly { readonly text: string; readonly marked: boolean }[];
}

export interface LocalBrowserState {
    readonly tabs: readonly LocalBrowserTab[];
    /** The tab in front: of those side by side, the one the address bar is about and the keyboard is in. */
    readonly active: number | null;
    /** The tabs whose pages are on screen in their places; what this page drew there is to be seen until they are. Never one of
     *  a `program`. */
    readonly laid: readonly number[];
    /** Whether the bar is away, folded into the tab in front (its browser/fold.rs); none where it cannot be, nor in an app
     *  older than that (2026-12-29). */
    readonly fold?: boolean;
    /** It is there because it was asked for on that tab, whose arrow has it away again. */
    readonly foldArrow?: boolean;
    /** The colour the page in front comes on, where it is to be shown in the dark. */
    readonly ground?: string | null;
    /** Closed tabs, newest first, under the ids they had. */
    readonly closed: readonly LocalBrowserTab[];
    /** A private window: nothing of it is kept, and no agent sees it. */
    readonly private?: boolean;
    readonly dark?: LocalBrowserDark;
    readonly blocker?: LocalBrowserBlocker;
    /** Only while a site's page is in front, and not in an app older than that. */
    readonly hides?: LocalBrowserHides;
    readonly busy?: LocalBrowserBusy;
    /** Whether a film goes on in a small window as its tab is left; none where it cannot (its browser/small.rs). */
    readonly small?: boolean;
    /** Not where this browser cannot translate. */
    readonly translation?: LocalBrowserTranslation;
    readonly asking?: LocalBrowserAsking | null;
    readonly login?: LocalBrowserLogin | null;
    readonly printing?: LocalPrinting;
    /** A page can be printed so here; elsewhere its engine has a dialog of its own, by the keys for it. */
    readonly prints?: boolean;
    /** The site in front has a video, protected or H.264, and what plays such a one came only after this browser started
     *  (its browser/engine/protected.rs). */
    readonly restartPlays?: boolean;
    /** Not where the engine plays H.264 by itself. */
    readonly h264?: LocalBrowserH264;
    readonly sharing?: readonly LocalBrowserSharing[];
    /** This window is Intentic OS's screen, and its strip the bar of it: it is neither closed nor moved (its browser/screen.rs). */
    readonly screen?: boolean;
    /** The other strips a tab can go to. */
    readonly windows?: readonly LocalBrowserStripElsewhere[];
    /** A tab of one of those, dragged over this window: let go it comes to the end of this strip. */
    readonly arriving?: LocalBrowserTab;
    /** On Intentic OS, how many private tabs there are; with none, nothing private is open. */
    readonly privateTabs?: number;
    /** The person's other accounts, and whether a page can be opened with one here: not in a private window, nor in an engine
     *  that keeps no two apart. */
    readonly accounts?: readonly LocalBrowserOtherAccount[];
    readonly takesAccounts?: boolean;
    /** Where the person talks to their assistant, on Intentic OS; not said while there is nobody to talk to there. */
    readonly room?: LocalBrowserRoom;
}

/** The page the assistant is in, which is no tab's (the app's browser/room.rs). */
export interface LocalBrowserRoom {
    /** `failed`: nothing came of it, and it is tried again by itself. */
    readonly is: `coming` | `there` | `failed`;
    /** It is on screen. */
    readonly laid: boolean;
    /** What is being written there, while that could be the name of something. */
    readonly typed?: string;
}

/** Where this page has room for it: on the desktop, or `over` whatever is in front. */
export interface LocalBrowserRoomPlace {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly over: boolean;
}

export type LocalBrowserAct =
    /** By itself, or at a side of another tab, in its split. Signed in as the tab in front is, where no `account` is said. */
    | { readonly do: `open`; readonly url?: string; readonly beside?: LocalBrowserBeside; readonly account?: number }
    /** Tab `id`'s page, or the `url` of a link on it, in a tab beside it that is signed in with `account`; a new tab is itself
     *  that account's from then on. */
    | { readonly do: `as`; readonly id: number; readonly account: number; readonly url?: string }
    | { readonly do: `close` | `select` | `back` | `forward` | `reload` | `stop`; readonly id: number }
    /** To the front as one selected is, with nothing of the system's over it. */
    | { readonly do: `lookAt`; readonly id: number }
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
    /** Words to look for in it; or, with none said, the field for them, with what is selected in its page in it. */
    | { readonly do: `find`; readonly id: number; readonly text?: string }
    | { readonly do: `findStep`; readonly id: number; readonly back: boolean }
    /** The field goes, and the page has the keyboard. */
    | { readonly do: `findEnd`; readonly id: number }
    /** Its page as large as it was made. */
    | { readonly do: `resetZoom`; readonly id: number }
    /** Its page is to be printed (`LocalBrowserState.printing`). */
    | { readonly do: `print`; readonly id: number }
    | { readonly do: `small`; readonly on: boolean }
    /** Of a tab that keeps the computer at work: put it to sleep, or say no more of it. */
    | { readonly do: `busy`; readonly id: number; readonly rests: boolean }
    /** Things on its page go by hand: `on` lets the person point at them, `wider` takes what is around the last one with it, `undo`
     *  brings that back, `all` everything of this site's. */
    | { readonly do: `hide`; readonly id: number; readonly how: `on` | `wider` | `undo` | `done` | `all` }
    /** Of a document, which this page looks through itself: how many places the words stand at, and which is shown. */
    | { readonly do: `found`; readonly id: number; readonly count: number; readonly at: number }
    /** The bar is to be away over the site or the app in tab `id`, or to be there, from now on. */
    | { readonly do: `fold`; readonly id: number; readonly on: boolean }
    /** The keyboard came to what is drawn here round tab `id`'s page, and stays there: the bar is about that tab. */
    | { readonly do: `pane`; readonly id: number }
    /** The tab on `path` of the editor's: a sandbox, which has one tab and is come back to as it was left, or a page of the
     *  person's own. At a side of another tab where it says so, that one tab brought there if it is open. */
    | { readonly do: `sandbox`; readonly path: string; readonly beside?: LocalBrowserBeside }
    /** What tab `id`'s page has on the bar was pressed, or something else was `said` with it. */
    | {
          readonly do: `bar`;
          readonly id: number;
          readonly item: string;
          readonly said?: LocalBrowserBarSaid;
          readonly under?: LocalBrowserBarUnder;
      }
    /** Tab `id` to that side of tab `by`, or of the one in front; within one split, to another place in it. */
    | { readonly do: `beside`; readonly id: number; readonly by?: number; readonly side: LocalBrowserSide }
    /** Out of its split: after `to` of the strip's other tabs, or right beside the ones it leaves. It comes to the front, or stays
     *  `behind` those. */
    | { readonly do: `part`; readonly id: number; readonly to?: number; readonly behind?: true }
    /** The split of tab `id` is none any more, or only the `seam` between it and the tab at its left is undone. Each tab stays
     *  where it is, and the same one in front. */
    | { readonly do: `separate`; readonly id: number; readonly seam?: true }
    /** How the width is shared between the tabs of a split, each by its part. */
    | { readonly do: `share`; readonly shares: readonly (readonly [id: number, share: number])[] }
    /** To the strip `window`; to whichever is under the pointer `at`, or a new window there; or, with neither, a new window. */
    | { readonly do: `toWindow`; readonly id: number; readonly window?: string; readonly at?: LocalBrowserPointer }
    /** It is held past this window's edge, `at` this place, for the strip there to show it; or no longer. */
    | { readonly do: `carry`; readonly id: number; readonly at?: LocalBrowserPointer }
    /** On Intentic OS, to the private tabs, or back from them. */
    | { readonly do: `private` }
    /** There, to the desktop, from the private tabs too; or back from it to what it came over. */
    | { readonly do: `desktop` }
    /** Of the page the assistant is in: it has the keyboard; or has it if the person is at this strip, now that it `comes`; it is
     *  loaded again; or what was written there was the name of something, which was opened. */
    | { readonly do: `room`; readonly does: `keys` | `comes` | `again` | `took` };

export type LocalBrowserSide = `left` | `right`;

/** Side by side with tab `by`, for as long as there is room for one more there; without, by itself. */
export interface LocalBrowserBeside {
    readonly by: number;
    readonly side: LocalBrowserSide;
}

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
    /** The person's choice, on every computer they sign in on: its tab leads the strip, and a new tab has its apps. */
    readonly pinned?: boolean;
    /** The one Intentic OS came with on this PC. It stands among the pinned ones here, whatever the person pinned. */
    readonly own?: boolean;
    /** It is being made on this computer now, and cannot be opened yet. */
    readonly making?: LocalBrowserSandboxMaking;
    readonly apps?: readonly LocalBrowserSandboxApp[];
    /** Of the one this PC came with: the folders in it, those to be offered first in front. None until a page of it has said
     *  them. */
    readonly folders?: readonly LocalBrowserFolder[];
}

export interface LocalBrowserFolder {
    /** From the root of its files down. */
    readonly path: string;
    readonly pinned?: boolean;
    /** The person opens files out of it again and again. */
    readonly often?: boolean;
}

/** How far a sandbox being made on this computer is. */
export interface LocalBrowserSandboxMaking {
    /** 0 to 1, once it can be told. */
    readonly share?: number;
    /** Why it stopped, in words; opening it tries again. */
    readonly failed?: string;
}

/** A program installed in a pinned sandbox, as a new tab draws and opens it. */
export interface LocalBrowserSandboxApp {
    readonly key: string;
    readonly name: string;
    readonly mark: AppMark;
    readonly running?: boolean;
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
    /** The address of this computer's Downloads: on Intentic OS alone, which has no other program to open it in. */
    readonly downloads?: string;
}

/** The rectangle left for what is in front, however many tabs that is, in this page's CSS pixels. */
export interface LocalBrowserPlace {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    /** How wide and how high this page is in those pixels, which the app's own may not match. */
    readonly viewport: number;
    readonly tall: number;
    /** How high the bar over it is, and whether that is away: the app lays a page that comes up by which it is about to be.
     *  No height is said of one that is out for now, whose room it has already. */
    readonly bar?: number;
    readonly folded?: boolean;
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

/** What this page keeps over tab `id`'s page, `high` of its pixels. */
export type LocalBrowserRow = readonly [id: number, high: number];

/** What a site gave the reader to keep (the app's browser/downloads.rs). */
export interface LocalBrowserDownload {
    readonly id: number;
    readonly name: string;
    /** The site it is from, by its host. */
    readonly from?: string;
    /** When it began: epoch milliseconds. */
    readonly at: number;
    readonly received: number;
    readonly total?: number;
    readonly state: `going` | `done` | `failed` | `stopped`;
    /** It was whole, and its file is not there any more. */
    readonly gone: boolean;
    /** Where it went instead, in the workspace of the sandbox this computer came with, which files what arrives. */
    readonly filed?: string;
    /** The folder there that it seems to belong in. */
    readonly suggested?: string;
    /** Opening it installs an app: its press says so. */
    readonly installs: boolean;
    /** Begun since the app was. */
    readonly isNew: boolean;
    /** Its way to a sandbox, the last one asked for. */
    readonly sent?: {
        readonly name: string;
        readonly sent: number;
        readonly state: `going` | `done` | `failed`;
        /** Where in that sandbox's workspace it is. */
        readonly path?: string;
        readonly why?: string;
    };
}

/** Something this page draws, asked for by a key pressed while a web page had the keyboard. Of the assistant: to have it over what
 *  is in front, or put away again (`room`); the keyboard on what stands under it (`row`); and Escape was pressed there (`roomAway`). */
export type LocalBrowserWanted = `newTab` | `address` | `history` | `find` | `downloads` | `field` | `room` | `row` | `roomAway`;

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
    /** With `{account}` where the name of the one stands that a link is opened with; with the usual one; with one to be named,
     *  or chosen among several, where the usual one is `usual`. */
    readonly openAs: string;
    readonly openUsual: string;
    readonly openOther: string;
    readonly usual: string;
    /** What was pressed on is to go from this site's pages. */
    readonly hide: string;
}

/** A page that is to open with an account the person has yet to name. */
export interface LocalBrowserUnnamed {
    readonly tab: number;
    /** That of a link on its page, or the page's own. */
    readonly url?: string;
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
    /** Opens each of what was just let go on this page in a tab: files, folders, archives. Said in the drop's own event. */
    drop(files: FileList): void;
    /** Files are over this page, or no longer, where its own events do not say so and the app opens them by itself. */
    onFilesOver(listener: (over: boolean) => void): () => void;
    /** The person and their sandboxes; none in a window that has none (a private one). */
    roster(): Promise<LocalBrowserRoster | undefined>;
    /** The tabs of the browser's other windows. Selected, one is brought to the front there. */
    elsewhere(): Promise<readonly LocalBrowserTab[]>;
    onRoster(listener: (roster: LocalBrowserRoster) => void): () => void;
    /** Where what is in front is laid, less the parts something of this page's lies over; nowhere once this page goes. `tabs` are
     *  the ones side by side there as this page had them, each in its part of it (split/splitLayout.ts), and `own` those of them
     *  this page draws itself, or has drawn a picture of. `rows` are how much of its part this page keeps over the page of some,
     *  from the top, and `hanging` is what lies over a program's window this page has a picture of. In `room` it has the person's
     *  assistant. */
    place(
        place: LocalBrowserPlace | undefined,
        cuts: readonly LocalBrowserCut[],
        tabs: readonly number[],
        own: readonly number[],
        rows: readonly LocalBrowserRow[],
        hanging: readonly LocalBrowserCut[],
        room?: LocalBrowserRoomPlace,
    ): Promise<void>;
    /** What tab `id` shows as it looks now, drawn in its place under what hangs over it where that would be behind it. */
    picture(id: number): Promise<Blob | undefined>;
    /** The dialogs over programs' windows that this page is to draw while it has a picture of the ones in the tabs `own` and this
     *  is `hanging` over them, as they look now: one picture as large as this page, seen through everywhere else. None where
     *  there are none. One that reaches onto another monitor stays there itself, or is for the page of that to draw too. */
    dialogs(own: readonly number[], hanging: readonly LocalBrowserCut[]): Promise<Blob | undefined>;
    /** They are others now, or there are none. */
    onDialogs(listener: () => void): () => void;
    /** What plays in every window of the browser's, the one begun last first and what is heard before what was stopped. */
    playing(): Promise<readonly LocalBrowserPlaying[]>;
    onPlaying(listener: (playing: readonly LocalBrowserPlaying[]) => void): () => void;
    play(id: number, does: LocalBrowserPlay): Promise<void>;
    /** The keyboard to the page in front. */
    focusPage(): Promise<void>;
    /** What the document tab `id` reads is made of, once that has come. */
    readingSource(id: number): Promise<LocalBrowserSource | undefined>;
    /** A picture of that document as an address to draw, had from its site with no cookie; none where there is none. */
    readingPicture(id: number, url: string): Promise<string | undefined>;
    /** Each page with the `times` it was gone to besides, where they are more than its last (local/browser/history/). */
    history(since: string | undefined): Promise<BrowsingHistory>;
    forget(what: BrowsingForget): Promise<number>;
    /** What a page's right-click menu says of what it can do with a link, a picture or a selection. */
    menuWords(words: LocalBrowserMenuWords): Promise<void>;
    /** Another account by the name the person gives it: its number. Refused, in words for them, where one has that name. */
    addAccount(name: string): Promise<number>;
    renameAccount(id: number, name: string): Promise<void>;
    /** With its tabs, open and closed, all its sites kept on this computer, and what they were allowed. */
    removeAccount(id: number): Promise<void>;
    /** Chosen in a page's own menu: a name is wanted for the account a link opens with. */
    onNameAccount(listener: (wanted: LocalBrowserUnnamed) => void): () => void;
    /** Each site's icon as an address to draw, by its host without `www.`, for the sites in the history. */
    icons(): Promise<ReadonlyMap<string, string>>;
    agents(): Promise<LocalBrowserAgents>;
    onAgents(listener: (agents: LocalBrowserAgents) => void): () => void;
    /** What agents may do on a site, called as `LocalBrowserAgents` has it, from now on; nothing, with no mode. */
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
    /** This window's downloads, newest first; none at all where the system's engine says nothing of them. */
    downloads(): Promise<readonly LocalBrowserDownload[] | undefined>;
    onDownloads(listener: (list: readonly LocalBrowserDownload[]) => void): () => void;
    /** `open` and `folder` in a tab; `forget` takes it off the list and leaves its file. */
    actOnDownload(id: number, does: `stop` | `open` | `folder` | `forget`): Promise<void>;
    /** Takes all off the list but what is on its way. */
    clearDownloads(): Promise<void>;
    /** Puts a copy of it in a sandbox's workspace: one of the reader's by its id, or one connected here by its address. The
     *  list says how far it is. */
    sendDownload(id: number, sandbox: string): Promise<void>;
    /** Puts it in a folder of the workspace of the sandbox this computer came with, or `downloads`, back here. The list says once
     *  it is there. */
    fileDownload(id: number, folder: string): Promise<void>;
    /** Whether that sandbox files what is downloaded here; `offer` while it does not and there is enough to try it on. None
     *  where there is no such sandbox, or it is one from before. */
    filing(): Promise<`on` | `off` | `offer` | undefined>;
    /** Its page where that is tried, turned on and told what the folders are for. */
    openFiling(): Promise<void>;
    /** Passwords, which keeps this browser's sign-ins, or its bringing in of another browser's. */
    openPasswords(at: `kept` | `import`): Promise<void>;
    /** What a search engine answered at its suggestion address: the app asks, since this page may ask no site anything. */
    suggest(url: string): Promise<string>;
    /** A window of the browser's own, a private one where asked for. */
    newWindow(options?: { readonly private: boolean }): Promise<void>;
    /** The reader's answer to `asking`; `once` lasts until the tab leaves the site, and for the screen this once. */
    answer(id: number, reply: `allow` | `once` | `block`): Promise<void>;
    /** Tab `id`'s page is to see the screen no more. */
    stopSharing(id: number): Promise<void>;
    /** The name and the password `login` wants; with neither, the site says itself what it does without them. */
    logIn(id: number, given?: { readonly name: string; readonly password: string }): Promise<void>;
    /** What `LocalBrowserState.printing` is answered with. */
    readonly prints: LocalPrints;
    /** The answer to `restartPlays`: this browser starts again with its windows and their tabs, `now` or when it next does. */
    restart(now: boolean): Promise<void>;
    /** Plays H.264, or not, from the browser's next start on. */
    h264(on: boolean): Promise<void>;
    /** What Cisco wants said with its decoder, its licence among it. */
    h264Licence(): Promise<string>;
    /** When light sites are shown in the dark, for every one nothing was said of. */
    dark(when: LocalBrowserDark): Promise<void>;
    /** Shows the site in front in the dark, or as it was made; with neither, the other of what it is. */
    darkSite(on?: boolean): Promise<void>;
    /** The languages pages can be in and be put into, to a reader of this app in `language`. */
    translation(language: string): Promise<{ readonly from: readonly string[]; readonly to: readonly string[] }>;
    translate(act: LocalBrowserTranslate): Promise<void>;
    /** Hears what this page is to translate, which it answers with `translated`: as many texts, or none where it could not. */
    onTranslate(listener: (job: LocalBrowserTranslationJob) => void): () => void;
    translated(job: number, texts: readonly string[] | undefined): Promise<void>;
    translationPart(name: string): Promise<ArrayBuffer>;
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
}
