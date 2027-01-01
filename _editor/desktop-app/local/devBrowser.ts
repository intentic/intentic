import type { InvokeArgs } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type {
    LocalBrowserAct,
    LocalBrowserAgents,
    LocalBrowserAsk,
    LocalBrowserAsking,
    LocalBrowserBeside,
    LocalBrowserCut,
    LocalBrowserExtension,
    LocalBrowserFolder,
    LocalBrowserListed,
    LocalBrowserLogin,
    LocalBrowserSharing,
    LocalBrowserPlace,
    LocalBrowserRoomPlace,
    LocalBrowserRoster,
    LocalBrowserRow,
    LocalBrowserSandboxApp,
    LocalBrowserState,
    LocalBrowserBlocker,
    LocalBrowserH264,
    LocalBrowserDark,
    LocalBrowserTab,
    LocalBrowserTrouble,
} from "@intentic/web/local-host";
import { accountOf, accountsSaid, accountVerbs } from "./devAccounts";
import { answerBar, barOf } from "./devBar";
import { articleHtml, articlePicture } from "./devArticle";
import { downloadVerbs } from "./devDownloads";
import { deskLeft, onDesk, underDesk } from "./devDesk";
import { dialogsPicture, layDialogs } from "./devDialog";
import { looked } from "./devFind";
import { foldSaid, placeWith, turnFold, unsayFold } from "./devFold";
import { historyIcons, historyVerbs, wentTo } from "./devHistory";
import { installDevOs, osVerb } from "./devOs";
import { beginPlaying, playingVerbs } from "./devPlaying";
import { beginPrint, printingSaid, printsAtOnce, printVerbs } from "./devPrint";
import { devRoom } from "./devRoom";
import { broughtBeside, gone, led, moved, parted, separated, splitOf } from "./devSplit";
import { translatedHtml, translateVerbs, translationOf } from "./devTranslate";

/* THE BROWSER STOOD IN FOR ON A DEV SERVER (src-tauri/src/browser.rs): its tabs kept here, and each page in front a frame laid
   over its part of the rectangle the editor leaves, above everything the editor draws, as the app's own webviews are. A site that refuses
   to be framed is drawn as its address, and one at `crash.` dies once it has loaded, until it is reloaded. What is dropped
   opens under its name alone, one that starts with a trouble's (`locked.zip`) as if it had it.
   `?tabs` starts with a few open, a sandbox and an app of one among them; `?sandbox=<id>` on one, `?slow=<s>` to load;
   `?split=2|3` starts with that many side by side, and `?windows` has other strips to send a tab to. `?os` is Intentic OS's
   screen (devOs.ts), with a program's window of one size in a tab, which nothing can be cut out of, and `?privateTabs=<n>` there;
   `?accounts` has others to open a page with (devAccounts.ts), and with `?tabs` a site open as one of them beside the usual one;
   `?playing` has something play in the first site's tab (devPlaying.ts), `?moves` takes the page in front on without loading,
   again and again, and `?dialog` a dialog over a program's window
   (devDialog.ts);
   `?print` has the sheet up of a page that is printed (devPrint.ts);
   an app opened there has an updater's window in its tab first, then its own. Any page but the front of its site is an article,
   and `?read` starts on one read as a document; one at `thin.` has nothing in it to read. With `?translate` they are in German
   (devTranslate.ts). */

let next = 1;
let state: { tabs: LocalBrowserTab[]; active: number | null; closed: LocalBrowserTab[] } = { tabs: [], active: null, closed: [] };
// Intentic OS's private tabs, while the others are in front, or the others while those are.
let apart: typeof state = { tabs: [], active: null, closed: [] };
let isPrivate = false;
let asking: LocalBrowserAsking | null = null;
let login: LocalBrowserLogin | null = null;
let restartPlays = false;
let printsNow = true;
let h264: LocalBrowserH264 = { on: true, comes: false, restart: false };
let sharing: readonly LocalBrowserSharing[] = [];
let extensions: LocalBrowserExtension[] = [];
const offered = (id: string): LocalBrowserExtension => ({
    id,
    store: `chrome`,
    name: `Quiet Pages`,
    version: `1.2`,
    icon: null,
    reach: { everySite: true, sites: [], uses: [`tabs`] },
    on: true,
    popup: true,
    options: true,
    waiting: false,
});
const tellExtensions = (now: LocalBrowserExtension[]): void => {
    extensions = now;
    void emit(`browser://extensions`, extensions);
};
const permitted = new Map<string, `allow` | `block`>();
// `?asks=site|deed|upload|try|signIn|lend|script|update|pair` (several, comma-separated) has a sandbox's agent asking as the
// page comes up; `?sandboxes=0` has none paired, and nothing an agent did or left here.
const query = new URLSearchParams(window.location.search);
const FROM = { name: `Bright Harbor`, host: `sandbox-3f2a9c1d7e4b.sbx.intentic.dev` } as const;
const SOURCE =
    `// ==UserScript==
// @name         PR sizes
// @version      1.2
// @description  Shows how many lines each pull request changes in the list.
// @match        https://github.com/*/pulls
// @connect      api.github.com
// ==/UserScript==

const rows = document.querySelectorAll("[id^=issue_]");
for (const row of rows) {
    const size = await intentic.storage.get(row.id);
    row.querySelector("a")?.append(` +
    '` (${size ?? "?"})`' +
    `);
}
`;
const SCRIPT = {
    name: `PR sizes`,
    version: `1.2`,
    description: `Shows how many lines each pull request changes in the list.`,
    sites: [`https://github.com`],
};
const ASKS: Readonly<Record<string, LocalBrowserAsk>> = {
    site: {
        ...FROM,
        id: 1,
        kind: `site`,
        site: `https://news.ycombinator.com`,
        why: `To read today's front page and pick the three stories you asked for.`,
    },
    deed: {
        ...FROM,
        id: 2,
        kind: `deed`,
        site: `https://shop.example`,
        about: `https://shop.example/cart`,
        deed: { kind: `click`, what: `Pay €49.00` },
    },
    upload: {
        ...FROM,
        id: 5,
        kind: `deed`,
        site: `https://shop.example`,
        about: `https://shop.example/returns`,
        deed: { kind: `upload`, what: `receipt.pdf`, text: `1.2 MB` },
    },
    try: {
        ...FROM,
        id: 6,
        kind: `deed`,
        site: `https://github.com`,
        about: `https://github.com/acme/web/pulls`,
        deed: { kind: `try`, text: `15` },
    },
    lend: { ...FROM, id: 7, kind: `lend`, site: `https://github.com`, account: `bright-harbor-bot` },
    script: { ...FROM, id: 8, kind: `script`, script: SCRIPT, update: false },
    update: { ...FROM, id: 9, kind: `script`, script: { ...SCRIPT, version: `1.3` }, update: true },
    signIn: { ...FROM, id: 3, kind: `signIn`, site: `https://github.com`, account: `github` },
    pair: { name: `Quiet Meadow`, host: `sandbox-91b0c2d4e6f8.sbx.intentic.dev`, id: 4, kind: `pair` },
};
const MINUTE = 60_000;
const SHOP = `https://shop.example`;
const did = (minutes: number, tool: string, parts: { readonly what?: string; readonly site?: string; readonly ok?: boolean } = {}) => ({
    at: Date.now() - minutes * MINUTE,
    by: FROM.name,
    tool,
    ok: true,
    ...parts,
});
const alone = query.get(`sandboxes`) === `0`;
let agents: LocalBrowserAgents = {
    paused: false,
    sites: { "https://github.com": `act`, "http://localhost:5173": `read` },
    sandboxes: alone ? [] : [{ ...FROM, url: `https://${FROM.host}`, state: `open` }],
    scripts: alone
        ? []
        : [
              { ...SCRIPT, id: `s1`, by: FROM.name, on: true, stopped: null, lastError: null },
              {
                  ...SCRIPT,
                  id: `s2`,
                  name: `Cheaper elsewhere`,
                  sites: [SHOP],
                  by: FROM.name,
                  on: true,
                  stopped: { why: `site`, site: SHOP },
                  lastError: null,
              },
          ],
    activity: alone
        ? []
        : [
              did(1, `script_install`, { what: `PR sizes` }),
              did(4, `click`, { what: `Pay €49.00`, site: SHOP, ok: false }),
              did(5, `fill`, { what: `Discount code`, site: SHOP }),
              did(6, `read`, { site: SHOP }),
              did(6, `open`, { what: `shop.example/cart`, site: SHOP }),
              did(180, `save_media`, { what: `receipt.pdf`, site: `https://github.com` }),
          ],
    asks: (query.get(`asks`) ?? ``).split(`,`).flatMap((kind) => ASKS[kind] ?? []),
};
const tellAgents = (change: Partial<LocalBrowserAgents>): void => {
    agents = { ...agents, ...change };
    void emit(`browser://agents`, agents);
};
const answered = (id: number, answer: string): void => {
    const ask = agents.asks.find((candidate) => candidate.id === id);
    tellAgents({ asks: agents.asks.filter((candidate) => candidate.id !== id) });
    if (ask?.kind === `site` && (answer === `read` || answer === `act`)) {
        tellAgents({ sites: { ...agents.sites, [ask.site]: answer } });
    }
    if (ask?.kind === `pair` && answer === `yes`) {
        const joined = { name: ask.name, host: ask.host, url: `https://${ask.host}` };
        const others = agents.sandboxes;
        tellAgents({ sandboxes: [...others, { ...joined, state: `joining` }] });
        setTimeout(() => tellAgents({ sandboxes: [...others, { ...joined, state: `open` }] }), 1500);
    }
};
const steps = new Map<number, { readonly urls: string[]; at: number }>();

const frames = new Map<number, HTMLIFrameElement>();

// `?boxes=<n>` lists that many of the person's sandboxes, and `?signedOut` nobody's. The first is pinned (`?pins=box2,box3`
// others, or none), and has `?apps=<n>` of these in it, as any other has once it is pinned.
const APPS: readonly LocalBrowserSandboxApp[] = [
    { key: `debian:gimp`, name: `GIMP`, mark: { slug: `gimp`, color: `#5c5543` } },
    { key: `debian:libreoffice`, name: `LibreOffice`, mark: { slug: `libreoffice`, color: `#18a303` }, running: true },
    { key: `debian:discord`, name: `Discord`, mark: { slug: `discord`, color: `#5865f2` }, running: true },
    { key: `intentic.windows-apps:notepad-plus-plus`, name: `Notepad++`, mark: { slug: `notepadplusplus`, color: `#90e59a`, dark: true } },
    { key: `debian:inkscape`, name: `Inkscape`, mark: { slug: `inkscape`, color: `#2b2b2b` } },
    { key: `debian:audacity`, name: `Audacity`, mark: { slug: `audacity`, color: `#0000cc` } },
    { key: `debian:vlc`, name: `VLC media player`, mark: { slug: `vlcmediaplayer`, color: `#ff8800` } },
    { key: `debian:supertuxkart`, name: `SuperTuxKart`, mark: { color: `#d64545` } },
];
let pins: readonly string[] = query.get(`pins`)?.split(`,`) ?? [`box1`];
const BOXES = [`Bright Harbor`, `Quiet Meadow`, `Tall Cedar`, `Warm Ember`, `Swift River`, `Pale Moon`, `Deep Lake`, `Low Tide`];
const PRESENCES = [`working`, `awake`, `asleep`, `fault`, `asleep`] as const;
const logoOf = (at: number): string =>
    `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="hsl(${at * 67} 55% 52%)"/><circle cx="16" cy="16" r="8" fill="white" fill-opacity=".85"/></svg>`)}`;
// `?own=there|making|failed` has the sandbox an Intentic OS PC came with after them, with `?ownApps=<n>` of the apps in it and
// these folders (`?ownFolders=none` before a page of it said any).
const FOLDERS: readonly LocalBrowserFolder[] = [
    { path: `Invoices/2026`, pinned: true },
    { path: `Holiday photos`, pinned: true },
    { path: `projects/website/content`, often: true },
    ...[`Invoices`, `Invoices/2025`, `projects`, `projects/website`, `projects/garden`, `Recipes`, `Notes`].map((path) => ({ path })),
];
const OWN_AS: Readonly<Record<string, Pick<LocalBrowserListed, `making`>>> = {
    there: {},
    making: { making: { share: 0.4 } },
    failed: { making: { failed: `The disk is full.` } },
};
const ownSandbox = (): readonly LocalBrowserListed[] => {
    const as = OWN_AS[query.get(`own`) ?? ``];
    const apps = APPS.slice(0, Number(query.get(`ownApps`) ?? 0));
    const folders = query.get(`ownFolders`) === `none` ? {} : { folders: FOLDERS };
    return as === undefined ? [] : [{ id: `own1`, name: `ThinkPad T14s`, own: true, here: true, presence: `awake`, apps, ...folders, ...as }];
};
const listed = (): readonly LocalBrowserListed[] => [
    ...Array.from({ length: Number(query.get(`boxes`) ?? 5) }, (_, at) => ({
        id: `box${at + 1}`,
        name: BOXES[at] ?? `Sandbox ${at + 1}`,
        ...(at % 4 === 2 ? {} : { image: logoOf(at) }),
        presence: PRESENCES[at % PRESENCES.length] ?? `asleep`,
        ...(at === 0 ? { here: true } : {}),
        ...(at === 1 || at === 6 ? { needsYou: 2 } : {}),
        ...(PRESENCES[at % PRESENCES.length] === `working` ? { working: 3 } : {}),
        ...(pins.includes(`box${at + 1}`) ? { pinned: true, apps: APPS.slice(0, Number(query.get(`apps`) ?? 5)) } : {}),
    })),
    ...ownSandbox(),
];
const roster = (): LocalBrowserRoster => ({
    signedIn: !query.has(`signedOut`),
    ...(query.has(`signedOut`) ? {} : { account: { email: `mia@brightharbor.example`, name: `Mia Harbor` } }),
    sandboxes: query.has(`signedOut`) ? [] : listed(),
    ...(query.has(`os`) ? { downloads: `file:///var/home/intentic/Downloads/` } : {}),
});

const WINDOWS = query.has(`os`)
    ? [{ id: `DP-2`, name: `Dell U2720Q`, monitor: true }]
    : [
          { id: `browser-7`, name: `docs.rs` },
          { id: `browser-9`, name: `Quarterly plan` },
      ];
let privateTabs = Number(query.get(`privateTabs`) ?? 0);

const translated = (): Pick<LocalBrowserState, `translation`> => {
    const front = state.tabs.find((tab) => tab.id === state.active);
    const translation = translationOf(state.active, front !== undefined && front.drawn === undefined && /^https?:/u.test(front.url));
    return translation === undefined ? {} : { translation };
};

const said = (): LocalBrowserState => ({
    tabs: [...state.tabs],
    active: state.active,
    laid: laid(),
    ...foldSaid(inFront(), state.active),
    closed: [...state.closed],
    private: isPrivate,
    ...(query.has(`os`) ? { screen: true, privateTabs } : {}),
    ...(query.has(`windows`) ? { windows: WINDOWS } : {}),
    dark,
    blocker,
    asking,
    login,
    restartPlays,
    h264,
    sharing,
    ...accountsSaid(isPrivate),
    ...printingSaid(),
    ...translated(),
    ...(isPrivate ? {} : room.said()),
});

const TROUBLES: readonly LocalBrowserTrouble[] = [`gone`, `denied`, `locked`, `tooLarge`, `failed`];
const troubleOf = (name: string): LocalBrowserTrouble | undefined => TROUBLES.find((trouble) => name.startsWith(`${trouble}.`));
const nameAt = (url: string): string | undefined =>
    url.startsWith(`file:`) ? decodeURIComponent(url.split(`/`).findLast((part) => part !== ``) ?? ``) : undefined;

const pageHtml = (url: string): string =>
    `<body style="margin:0;font:16px system-ui;background:linear-gradient(160deg,#eef,#fff 60%);color:#223"><div style="padding:64px"><h1>${nameAt(url) ?? new URL(url).host}</h1><p>${url}</p>${`<p>A page of the web, stood in for on a dev server.</p>`.repeat(12)}</div></body>`;

let dark: LocalBrowserDark = `never`;
let blocker: LocalBrowserBlocker = { on: true, notices: true, refuses: true, strict: true, here: true, counts: true };
// A sandbox's page stood in for, as the hosted editor is drawn there: its rail, and what it was asked for.
const nameOf = (sandbox: string | undefined): string | undefined => roster().sandboxes.find((one) => one.id === sandbox)?.name;
const sandboxHtml = ({ sandbox, url, title }: LocalBrowserTab): string =>
    `<body style="margin:0;font:14px system-ui;background:#fff;color:#223;display:grid;grid-template-columns:48px 1fr;height:100vh"><nav style="background:#eef0f4"></nav><main style="padding:48px"><h1>${nameOf(sandbox) ?? `Intentic`}</h1><p>${title ?? ``}</p><p>${url}</p></main></body>`;
const appHtml = (title: string): string =>
    `<body style="margin:0;font:14px system-ui;background:#23272e;color:#e8eaed;display:grid;place-items:center;height:100vh"><h1>${title}</h1></body>`;
const isArticle = (url: string): boolean => /^https?:/u.test(url) && new URL(url).pathname !== `/`;
const siteHtml = (url: string): string => (isArticle(url) ? articleHtml(url) : pageHtml(url));
const htmlOf = (tab: LocalBrowserTab): string => {
    if (tab.drawn === `editor`) {
        return sandboxHtml(tab);
    }
    return tab.drawn === `app` || tab.program !== undefined ? appHtml(tab.title ?? ``) : (translatedHtml(tab.id) ?? siteHtml(tab.url));
};
const inFront = () => splitOf(state.tabs, state.active);
// One for each tab, made as it is first in front and kept until the tab goes, as its page is.
const frameOf = (tab: LocalBrowserTab): HTMLIFrameElement => {
    const made = frames.get(tab.id) ?? document.createElement(`iframe`);
    if (!frames.has(tab.id)) {
        made.style.cssText = `position:fixed;border:0;z-index:${tab.program === undefined ? 2147483646 : 2147483647};display:none;background:white`;
        document.documentElement.append(made);
        frames.set(tab.id, made);
    }
    if (made.dataset[`at`] !== tab.url) {
        made.dataset[`at`] = tab.url;
        made.srcdoc = htmlOf(tab);
    }
    return made;
};

const put = (id: number, change: Partial<LocalBrowserTab>): void => {
    state = { ...state, tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, ...change } : tab)) };
};

const tell = (): void => {
    lay();
    void emit(`browser://state`, said());
};

// Somebody to talk to: whoever is signed in, once the sandbox this PC came with is made.
const room = devRoom(
    () => query.has(`os`) && listed().length > 0 && !query.has(`signedOut`) && !listed().some((one) => one.making !== undefined),
    () => void emit(`browser://state`, said()),
    (what) => void emit(`browser://ask`, what),
);
// Super+Space, which a browser on a computer of anybody's has no key for: Ctrl+Space.
window.addEventListener(`keydown`, (event) => {
    if (query.has(`os`) && event.ctrlKey && event.code === `Space`) {
        event.preventDefault();
        void emit(`browser://ask`, `room`);
    }
});

const EDITOR_PAGES: Readonly<Record<string, string>> = { settings: `Settings`, workspace: `Workspace`, agents: `Agents` };
const SHORTCUTS = [`New post`, `Notifications`, `Messages`];
const arrive = (id: number, url: string, step = false): void => {
    const own = steps.get(id) ?? { urls: [], at: -1 };
    if (!step) {
        own.urls.splice(own.at + 1);
        own.urls.push(url);
        own.at = own.urls.length - 1;
    }
    steps.set(id, own);
    const name = nameAt(url);
    if (state.tabs.find((tab) => tab.id === id)?.drawn !== undefined) {
        put(id, {
            url,
            title: EDITOR_PAGES[new URL(url).pathname.split(`/`)[3] ?? ``] ?? `Agents`,
            bar: barOf(url),
            back: own.at > 0,
            forward: own.at < own.urls.length - 1,
        });
        return;
    }
    // One at `social.` names shortcuts in its manifest.
    const bar = new URL(url).host.startsWith(`social.`) ? SHORTCUTS.map((label, at) => ({ id: `shortcut-${at}`, label })) : [];
    put(id, {
        url,
        bar,
        loading: true,
        readable: false,
        back: own.at > 0,
        forward: own.at < own.urls.length - 1,
        ...(name === undefined ? {} : { title: name }),
    });
    setTimeout(() => {
        const trouble = name === undefined ? undefined : troubleOf(name);
        put(id, {
            loading: false,
            title: name ?? `${new URL(url).host.replace(/^www\./, ``)}: a page`,
            readable: isArticle(url),
            crashed: new URL(url).host.startsWith(`crash.`),
            // One at `large.` is read larger than it was made.
            zoom: new URL(url).host.startsWith(`large.`) ? 125 : undefined,
            ...(trouble === undefined ? {} : { trouble }),
        });
        // One at `meet.` asks for what a call does.
        asking = new URL(url).host.startsWith(`meet.`) ? { id: next++, site: new URL(url).origin, permissions: [`camera`, `microphone`] } : null;
        // One at `screen.` wants to see it, one at `expired.` cannot prove what it is, and one at `danger.` does harm.
        if (new URL(url).host.startsWith(`screen.`)) {
            asking = { id: next++, site: new URL(url).origin, permissions: [`screen`] };
        }
        if (!isPrivate) {
            wentTo(url, name ?? `${new URL(url).host}: a page`);
        }
        put(id, { unproven: new URL(url).host.startsWith(`expired.`), dangerous: new URL(url).host.startsWith(`danger.`) });
        // One at `films.` has a protected video that misses its decoder.
        restartPlays = new URL(url).host.startsWith(`films.`);
        // One at `login.` wants a name and a password itself.
        login = new URL(url).host.startsWith(`login.`)
            ? { id: next++, site: new URL(url).origin, proxy: false, open: url.startsWith(`http:`), again: false }
            : null;
        tell();
    }, 600);
};

const inFrontAs = (): number | undefined => state.tabs.find((tab) => tab.id === state.active)?.account;
const open = (url: string | undefined, beside?: LocalBrowserBeside, as: number | undefined = inFrontAs()): void => {
    const id = next++;
    const account = accountOf(as);
    const own = { id, url: ``, loading: false, back: false, forward: false, ...(account === undefined ? {} : { account }) };
    const tabs = [...state.tabs, own];
    state = { ...state, tabs: [...(beside === undefined ? tabs : broughtBeside(tabs, id, beside.by, beside.side, () => next++))], active: id };
    if (url !== undefined) {
        arrive(id, url);
    }
};

// The app is told what was dropped by the system; here the page's own event says it, once the page has taken it.
window.addEventListener(`drop`, ({ defaultPrevented, dataTransfer }) => {
    if (!defaultPrevented) {
        return;
    }
    for (const item of dataTransfer?.items ?? []) {
        const isFolder = item.webkitGetAsEntry()?.isDirectory === true;
        act({ do: `open`, url: `file:///home/me/${encodeURIComponent(item.getAsFile()?.name ?? ``)}${isFolder ? `/` : ``}` });
    }
});

const close = (id: number): void => {
    const at = state.tabs.findIndex((tab) => tab.id === id);
    const beside = splitOf(state.tabs, id).find((tab) => tab.id !== id);
    const tabs = [...led(gone(state.tabs, id))];
    const was = state.tabs[at];
    const closed = was === undefined || was.url === `` ? state.closed : [was, ...state.closed];
    frames.get(id)?.remove();
    frames.delete(id);
    state = { tabs, closed, active: state.active === id ? (beside?.id ?? tabs[Math.min(at, tabs.length - 1)]?.id ?? null) : state.active };
};

const reopen = (id: number | undefined): void => {
    const back = state.closed.find((tab) => id === undefined || tab.id === id);
    state = { ...state, closed: state.closed.filter((tab) => tab !== back) };
    open(back?.url, undefined, back?.account ?? 0);
};

const setTabs = (tabs: readonly LocalBrowserTab[]): void => {
    state = { ...state, tabs: [...led(tabs)] };
};

const step = (id: number, by: number): void => {
    const own = steps.get(id);
    const url = own?.urls[own.at + by];
    if (own !== undefined && url !== undefined) {
        own.at += by;
        turnToRead(id, false);
        arrive(id, url, true);
        if (read.has(`${id} ${url}`)) {
            reading(id, url, true);
        }
    }
};

/* READ AS A DOCUMENT: which addresses are, in each tab, and how far. */
const read = new Map<string, number>();
const reading = (id: number, url: string, here: boolean): void => put(id, { reading: { at: read.get(`${id} ${url}`) ?? 0, here } });
const readOn = (id: number, url: string): void => {
    read.set(`${id} ${url}`, 0);
    arrive(id, url);
    reading(id, url, false);
    setTimeout(() => {
        reading(id, url, true);
        tell();
    }, 700);
};
const turnToRead = (id: number, on: boolean): void => {
    const url = state.tabs.find((tab) => tab.id === id)?.url ?? ``;
    if (on) {
        read.set(`${id} ${url}`, 0);
        reading(id, url, true);
    } else {
        read.delete(`${id} ${url}`);
        state = {
            ...state,
            tabs: state.tabs.map(({ reading: was, ...tab }) => (tab.id === id || was === undefined ? tab : { ...tab, reading: was })),
        };
    }
};
const readTo = ({ id, url, at, title }: Extract<LocalBrowserAct, { do: `readTo` }>): void => {
    read.set(`${id} ${url}`, at);
    put(id, title === undefined ? {} : { title });
};

// Its site takes a press for itself, and has what that leads to a while later.
let isMoving = false;
const beginMoving = (): void => {
    if (!query.has(`moves`) || isMoving) {
        return;
    }
    isMoving = true;
    let on = false;
    setInterval(() => {
        const page = state.active;
        if (page !== null) {
            on = !on;
            put(page, { moving: on });
            tell();
        }
    }, 1500);
};

const load = (id: number, loading: boolean): void => {
    put(id, { loading, crashed: false });
    setTimeout(() => {
        put(id, { loading: false });
        tell();
    }, 400);
};

// A sandbox has one tab, come back to as it was left; made, it takes the new tab it was asked for on, and has its whole
// screen to load, `?slow` seconds of it.
const EDITOR = `https://app.intentic.dev`;
const slow = new Set<number>();
// Its window stands in the tab its page was in, and once that updater is gone, the next one does (src-tauri/src/browser/programs.rs).
const comesUp = (page: number, title: string): void => {
    const id = next++;
    const stages: readonly [after: number, change: Partial<LocalBrowserTab>][] = [
        [1500, { id, key: page, url: `intentic-window:${id}`, title: `${title} Updater`, program: `app`, drawn: undefined }],
        [3000, { awaits: true }],
        [4000, { awaits: false, title, url: `intentic-window:${next++}` }],
    ];
    for (const [after, change] of stages) {
        setTimeout(() => {
            const at = change.id === undefined ? id : page;
            put(at, change);
            if (state.active === page && at === page) {
                state = { ...state, active: id };
            }
            tell();
        }, after);
    }
};
const PLACE_TAB = /\/floating\/(files|contacts)(?:\/|$)/u;
const placeIn = (url: string): string | undefined => PLACE_TAB.exec(url)?.[1];
const goInto = (path: string, beside?: LocalBrowserBeside): void => {
    const url = new URL(path, EDITOR);
    const sandbox = url.searchParams.get(`sandbox`) ?? /^\/s\/([^/]+)/u.exec(url.pathname)?.[1];
    const app = url.searchParams.get(`app`);
    // A sandbox's files have the one tab, whichever folder it is on, and so have its contacts.
    const place = placeIn(url.pathname);
    const isThere = (tab: LocalBrowserTab): boolean =>
        place !== undefined ? placeIn(tab.url) === place : app === null ? tab.drawn === `editor` : tab.url === url.href;
    const there = state.tabs.find((tab) => tab.sandbox === sandbox && isThere(tab));
    const isNew = state.tabs.some((tab) => tab.id === state.active && tab.url === ``);
    if (there === undefined && !isNew) {
        open(undefined, beside);
    }
    const id = there?.id ?? state.active;
    if (id === null) {
        return;
    }
    if (there !== undefined && beside !== undefined) {
        setTabs(broughtBeside(state.tabs, id, beside.by, beside.side, () => next++));
    }
    state = { ...state, active: id };
    if (place !== undefined) {
        const folder = place === `files` ? decodeURIComponent(url.pathname.split(`/floating/files/`)[1] ?? ``) : ``;
        put(id, { drawn: `app`, sandbox, url: url.href, title: folder.split(`/`).at(-1) || (place === `files` ? `Files` : `Contacts`) });
        return;
    }
    if (app !== null) {
        const title = url.searchParams.get(`name`) ?? app;
        put(id, { drawn: `app`, sandbox, url: url.href, title });
        if (query.has(`os`)) {
            comesUp(id, title);
        }
        return;
    }
    if (there === undefined) {
        put(id, { drawn: `editor`, ...(sandbox === undefined ? {} : { sandbox }), bar: sandbox === undefined ? [] : barOf(url.href) });
        if (query.has(`slow`)) {
            slow.add(id);
            setTimeout(
                () => {
                    slow.delete(id);
                    tell();
                },
                Number(query.get(`slow`)) * 1000,
            );
        }
    }
    if (there === undefined || !url.searchParams.has(`sandbox`)) {
        arrive(id, `${EDITOR}${sandbox === undefined ? path : url.pathname === `/` ? `/s/${sandbox}/agents` : url.pathname}`);
    }
};
const pressBar = ({ id, item, said: done }: Extract<LocalBrowserAct, { readonly do: `bar` }>): void => {
    const tabNow = (): LocalBrowserTab | undefined => state.tabs.find((candidate) => candidate.id === id);
    const tab = tabNow();
    if (tab?.drawn === undefined) {
        arrive(id, new URL(`/${item}`, tab?.url).href);
    } else if (item === `settings`) {
        arrive(id, `${EDITOR}/s/${tab.sandbox}/settings`);
    } else {
        answerBar(
            item,
            done,
            () => tabNow()?.bar ?? [],
            (bar) => {
                put(id, { bar });
                tell();
            },
        );
    }
};

const pinTab = (id: number, pinned: boolean): void => {
    put(id, { pinned, home: pinned ? state.tabs.find((tab) => tab.id === id)?.url : undefined });
    setTabs(state.tabs);
};
// A sandbox is pinned with or without a tab, and pinned it has one, behind what is in front.
const pinSandbox = (sandbox: string, pinned: boolean): void => {
    // The computer's own is nobody's choice.
    if (sandbox !== `own1`) {
        pins = [...pins.filter((id) => id !== sandbox), ...(pinned ? [sandbox] : [])];
    }
    const there = state.tabs.find((tab) => tab.drawn === `editor` && tab.sandbox === sandbox);
    const id = there?.id ?? next++;
    if (there === undefined && pinned) {
        const url = `${EDITOR}/s/${sandbox}/agents`;
        state = {
            ...state,
            tabs: [
                ...state.tabs,
                { id, url, title: `Agents`, drawn: `editor`, sandbox, bar: barOf(url), loading: false, back: false, forward: false },
            ],
        };
    }
    pinTab(id, pinned);
    void emit(`browser://roster`, roster());
};

const toPrivate = (): void => {
    isPrivate = !isPrivate;
    [state, apart] = [apart, state];
    if (state.tabs.length === 0) {
        Array.from({ length: Math.max(1, privateTabs) }).forEach(() => open(undefined));
        privateTabs = state.tabs.length;
    }
};

const toDesk = (): void => {
    if (isPrivate) {
        toPrivate();
    } else if (onDesk(state)) {
        state = { ...state, active: underDesk(state) ?? state.active };
        return;
    }
    if (!onDesk(state)) {
        open(undefined, undefined, 0);
    }
};

const act = (asked: LocalBrowserAct): void => {
    const was = state;
    switch (asked.do) {
        case `sandbox`:
            goInto(asked.path, asked.beside);
            break;
        case `bar`:
            pressBar(asked);
            break;
        case `open`:
            open(asked.url, asked.beside, asked.account);
            break;
        case `as`: {
            const { url } = state.tabs.find((tab) => tab.id === asked.id) ?? {};
            if ((asked.url ?? url) === ``) {
                put(asked.id, { account: accountOf(asked.account) });
            } else {
                open(asked.url ?? url, undefined, asked.account);
                setTabs(moved(state.tabs, state.active ?? 0, state.tabs.findIndex((tab) => tab.id === asked.id) + 1));
            }
            break;
        }
        case `navigate`: {
            const to = URL.parse(asked.url);
            // An address of the sandboxes' is one, and a website is opened beside one, never in its place.
            if (to?.origin === EDITOR) {
                goInto(`${to.pathname}${to.search}${to.hash}`);
            } else if (state.tabs.find((tab) => tab.id === asked.id)?.drawn !== undefined) {
                open(asked.url);
            } else {
                turnToRead(asked.id, false);
                arrive(asked.id, asked.url);
            }
            break;
        }
        case `read`:
            turnToRead(asked.id, asked.on);
            break;
        case `readLink`:
            readOn(asked.id, asked.url);
            break;
        case `readTo`:
            readTo(asked);
            break;
        case `beside`:
            setTabs(broughtBeside(state.tabs, asked.id, asked.by ?? state.active ?? asked.id, asked.side, () => next++));
            state = { ...state, active: asked.id };
            break;
        case `part`: {
            const left = splitOf(state.tabs, asked.id).find((tab) => tab.id !== asked.id);
            setTabs(parted(state.tabs, asked.id, asked.to));
            const active = asked.behind !== true ? asked.id : state.active === asked.id ? (left?.id ?? asked.id) : state.active;
            state = { ...state, active };
            break;
        }
        case `separate`:
            setTabs(separated(state.tabs, asked.id, asked.seam === true ? next++ : undefined));
            break;
        case `share`: {
            const shares = new Map(asked.shares);
            setTabs(state.tabs.map((tab) => (shares.has(tab.id) ? { ...tab, share: shares.get(tab.id) ?? 1 } : tab)));
            break;
        }
        case `toWindow`:
            console.warn(
                `dev: tab ${asked.id} would be in ${asked.window ?? (asked.at === undefined ? `a new window` : `whatever is under the pointer`)}`,
            );
            close(asked.id);
            break;
        case `private`:
            toPrivate();
            break;
        case `desktop`:
            toDesk();
            break;
        case `room`:
            room.act(asked.does);
            break;
        case `select`:
            state = { ...state, active: state.tabs.some((tab) => tab.id === asked.id) ? asked.id : state.active };
            break;
        case `close`:
            close(asked.id);
            break;
        case `reopen`:
            reopen(asked.id);
            break;
        case `move`:
            setTabs(moved(state.tabs, asked.id, asked.to));
            break;
        case `pin`: {
            const pressed = state.tabs.find((tab) => tab.id === asked.id);
            unsayFold(pressed);
            const { drawn, sandbox } = pressed ?? {};
            if (drawn === `editor` && sandbox !== undefined) {
                pinSandbox(sandbox, asked.pinned);
            } else {
                pinTab(asked.id, asked.pinned);
            }
            break;
        }
        case `pinSandbox`:
            pinSandbox(asked.sandbox, asked.pinned);
            break;
        case `back`:
        case `forward`:
            step(asked.id, asked.do === `back` ? -1 : 1);
            break;
        case `find`:
        case `findStep`:
        case `findEnd`:
        case `found`: {
            const tab = state.tabs.find((candidate) => candidate.id === asked.id);
            const frame = tab?.reading === undefined ? frames.get(asked.id) : undefined;
            put(asked.id, { find: looked(tab?.find, asked, frame) });
            tell();
            if (asked.do === `find` && asked.text === undefined) {
                void emit(`browser://ask`, `find`);
            }
            return;
        }
        case `print`:
            beginPrint(tell);
            return;
        case `resetZoom`:
            put(asked.id, { zoom: undefined });
            break;
        case `fold`:
            turnFold(
                state.tabs.find((tab) => tab.id === asked.id),
                asked.on,
            );
            break;
        case `pane`:
            state = { ...state, active: asked.id };
            break;
        case `reload`:
        case `stop`:
            load(asked.id, asked.do === `reload`);
            break;
    }
    if (query.has(`os`) && !isPrivate) {
        state = deskLeft(was, state);
    }
    tell();
};

// The frame less its cuts, as the app cuts a webview. The even-odd rule leaves an outline out, and would have back in what two
// of them share: that is an outline again, and out.
const sharedBy = (one: LocalBrowserCut, other: LocalBrowserCut): LocalBrowserCut => {
    const [x, y] = [Math.max(one.x, other.x), Math.max(one.y, other.y)];
    const [right, bottom] = [Math.min(one.x + one.width, other.x + other.width), Math.min(one.y + one.height, other.y + other.height)];
    const [width, height] = [right - x, bottom - y];
    return { x, y, width, height, round: [one, other].find((cut) => cut.width === width && cut.y + cut.height === bottom)?.round ?? 0 };
};
const outlineOf = (at: LocalBrowserPlace, cuts: readonly LocalBrowserCut[]): string => {
    const all: LocalBrowserCut[] = [];
    for (const cut of cuts) {
        all.push(cut, ...all.map((one) => sharedBy(one, cut)).filter(({ width, height }) => width > 0 && height > 0));
    }
    const holes = all.map(({ x, y, width, height, round }) => {
        const r = Math.min(round, width / 2, height / 2);
        // One that hangs in from above has no corners there.
        const head = y > at.y ? r : 0;
        const corner = (by: number, dx: number, dy: number): string => `a${by} ${by} 0 0 1 ${dx * by} ${dy * by}`;
        const [across, down] = [width - 2 * r, height - r - head];
        return `M${x - at.x + head} ${y - at.y}h${width - 2 * head}${corner(head, 1, 1)}v${down}${corner(r, -1, 1)}h${-across}${corner(r, -1, -1)}v${-down}${corner(head, 1, -1)}z`;
    });
    return `path(evenodd, "M0 0h${at.width}v${at.height}h${-at.width}z${holes.join(``)}")`;
};

let placed: {
    readonly at: LocalBrowserPlace;
    readonly cuts: readonly LocalBrowserCut[];
    readonly own: readonly number[];
    readonly rows: ReadonlyMap<number, number>;
} | null = null;
const isUp = (tab: LocalBrowserTab): boolean =>
    placed !== null && !placed.own.includes(tab.id) && !slow.has(tab.id) && tab.awaits !== true && tab.url !== ``;
const laid = (): number[] => inFront().flatMap((tab) => (isUp(tab) && tab.program === undefined ? [tab.id] : []));
const GAP = 8;
// In the middle of its tab and no larger than that, as the shell puts one that does not fill it (shell/programs.rs).
const PROGRAM = { width: 960, height: 600 };
const middleOf = (at: LocalBrowserPlace): LocalBrowserPlace => {
    const [width, height] = [Math.min(PROGRAM.width, at.width), Math.min(PROGRAM.height, at.height)];
    return { ...at, x: at.x + Math.floor((at.width - width) / 2), y: at.y + Math.floor((at.height - height) / 2), width, height };
};
const lay = (): void => {
    const front = inFront();
    const whole = front.reduce((sum, { share = 1 }) => sum + share, 0);
    const place = placed === null ? null : placeWith(placed.at, foldSaid(front, state.active).fold === true);
    const wide = (place?.width ?? 0) - GAP * (front.length - 1);
    let left = place?.x ?? 0;
    const seen = new Set<HTMLIFrameElement>();
    const programs: { id: number; at: LocalBrowserPlace; isUp: boolean }[] = [];
    for (const tab of front) {
        const width = (wide * (tab.share ?? 1)) / whole;
        const row = placed?.rows.get(tab.id) ?? 0;
        const room = place === null ? undefined : { ...place, x: left, y: place.y + row, width, height: place.height - row };
        if (room !== undefined && tab.program === `app`) {
            programs.push({ id: tab.id, at: middleOf(room), isUp: isUp(tab) });
        }
        if (placed !== null && room !== undefined && isUp(tab)) {
            const at = tab.program === `app` ? middleOf(room) : room;
            const frame = frameOf(tab);
            seen.add(frame);
            const page = translatedHtml(tab.id);
            if (page !== undefined && tab.program === undefined && tab.drawn === undefined && frame.srcdoc !== page) {
                frame.srcdoc = page;
            }
            // A program's window is the system's: nothing of the page's is over it.
            const cuts = tab.program === undefined ? placed.cuts : [];
            const box = { left: `${at.x}px`, top: `${at.y}px`, width: `${at.width}px`, height: `${at.height}px` };
            Object.assign(frame.style, { ...box, display: `block`, clipPath: cuts.length === 0 ? `` : outlineOf(at, cuts) });
            frame.style.filter = tab.look === `ours` ? `invert(.88) hue-rotate(180deg)` : ``;
        }
        left += width + GAP;
    }
    [...frames.values()].filter((frame) => !seen.has(frame)).forEach((frame) => (frame.style.display = `none`));
    layDialogs(programs);
};
const place = ({ place: at, cuts, own, rows, room: roomAt }: Pick<Given, `place` | `cuts` | `own` | `rows` | `room`>): void => {
    const before = laid().join(` `);
    placed = at === null ? null : { at, cuts, own, rows: new Map(rows) };
    lay();
    if (laid().join(` `) !== before) {
        void emit(`browser://state`, said());
    }
    room.place(roomAt, (there) => (at === null || cuts.length === 0 ? `` : outlineOf({ ...at, ...there }, cuts)));
};

// What the page looks like, drawn flat: enough to see that a menu over it leaves something in its place.
const picture = async (id: number): Promise<ArrayBuffer> => {
    const frame = frames.get(id);
    const canvas = new OffscreenCanvas(Math.max(1, frame?.offsetWidth ?? 1), Math.max(1, frame?.offsetHeight ?? 1));
    const pen = canvas.getContext(`2d`);
    const tab = state.tabs.find((candidate) => candidate.id === id);
    if (pen !== null) {
        pen.fillStyle = tab?.program === undefined ? `#eef` : `#23272e`;
        pen.fillRect(0, 0, canvas.width, canvas.height);
        pen.fillStyle = tab?.program === undefined ? `#223` : `#e8eaed`;
        pen.font = `bold 32px system-ui`;
        pen.textAlign = tab?.program === undefined ? `left` : `center`;
        const [x, y] = tab?.program === undefined ? [64, 116] : [canvas.width / 2, canvas.height / 2 + 12];
        pen.fillText(tab === undefined || tab.url === `` ? `` : tab.program === undefined ? new URL(tab.url).host : (tab.title ?? ``), x, y);
    }
    return (await canvas.convertToBlob({ type: `image/jpeg` })).arrayBuffer();
};

const ICON = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#5b5bd6"/></svg>`)}`;

/** What a command may be given. A type and no interface: only that is held to be one of Tauri's own arguments. */
type Given = {
    readonly act: LocalBrowserAct;
    readonly place: LocalBrowserPlace | null;
    readonly cuts: readonly LocalBrowserCut[];
    readonly own: readonly number[];
    readonly rows: readonly LocalBrowserRow[];
    readonly room: LocalBrowserRoomPlace | null;
    readonly url: string;
    readonly site: string;
    readonly mode: `read` | `act` | null;
    readonly paused: boolean;
    readonly private: boolean;
    readonly id: string;
    readonly folder: string;
    readonly reply: `allow` | `once` | `block`;
    readonly given: { readonly password: string } | null;
    readonly permission: string;
    readonly setting: `allow` | `block` | null;
    readonly answer: string;
    readonly when: LocalBrowserDark;
    readonly on: boolean | null;
    readonly notices: boolean;
    readonly strict: boolean | undefined;
    readonly ask: number | undefined;
    readonly does: string;
    readonly sandbox: string;
};

type Verbs = Readonly<Record<string, () => unknown>>;

/** Dark pages and the blocker. */
const lookVerbs = (given: Given): Verbs => ({
    browser_dark: () => {
        dark = given.when;
        tell();
    },
    browser_dark_site: () => {
        const tab = state.tabs.find((candidate) => candidate.id === state.active);
        if (tab !== undefined) {
            const on = given.on ?? tab.look !== `ours`;
            put(tab.id, { look: on ? `ours` : `off` });
            tell();
        }
    },
    browser_blocker: () => {
        blocker = { ...blocker, on: given.on === true, notices: given.notices, strict: given.strict, here: given.on === true };
        tell();
    },
    browser_blocker_site: () => {
        blocker = { ...blocker, here: given.on === true };
        tell();
    },
});

/** What a site may do. */
const siteVerbs = (given: Given): Verbs => ({
    browser_answer: () => {
        if (asking?.permissions.includes(`screen`) === true && given.reply !== `block`) {
            sharing = [{ tab: state.active ?? 0, site: asking.site }];
        }
        asking?.permissions.forEach((permission) => given.reply !== `once` && permitted.set(permission, given.reply));
        asking = null;
        tell();
    },
    // `secret` is the one that does.
    browser_log_in: () => {
        login = login === null || given.given === null || given.given.password === `secret` ? null : { ...login, id: next++, again: true };
        tell();
    },
    browser_stop_sharing: () => {
        sharing = sharing.filter(({ tab }) => tab !== Number(given.id));
        tell();
    },
    browser_restart: () => {
        restartPlays = false;
        h264 = { ...h264, restart: false };
        tell();
    },
    browser_h264: () => {
        h264 = { ...h264, on: given.on === true, restart: !h264.restart };
        tell();
    },
    browser_h264_licence: () => `Cisco's terms`,
    browser_permissions: () =>
        [`notifications`, `geolocation`, `camera`, `microphone`].map((permission) => ({
            permission,
            setting: permitted.get(permission) ?? null,
        })),
    browser_permit: () => {
        if (given.setting === null) {
            permitted.delete(given.permission);
        } else {
            permitted.set(given.permission, given.setting);
        }
    },
    browser_clear_site: () => permitted.clear(),
});

/** Extensions. */
const extensionVerbs = (given: Given): Verbs => ({
    browser_extensions: () => extensions,
    browser_extension_offer: () => new Promise((resolve) => setTimeout(() => resolve(offered(given.id)), 700)),
    browser_extension_add: () => tellExtensions([...extensions.filter((one) => one.id !== given.id), offered(given.id)]),
    browser_extension_turn: () => tellExtensions(extensions.map((one) => (one.id === given.id ? { ...one, on: given.on === true } : one))),
    browser_extension_remove: () => tellExtensions(extensions.filter((one) => one.id !== given.id)),
    browser_extension_open: () => undefined,
});

/** Sandboxes, and what their agents do and leave here. */
const agentVerbs = (given: Given): Verbs => ({
    browser_agents: () => agents,
    browser_allow_agents: () => {
        const others = Object.entries(agents.sites).filter(([site]) => site !== given.site);
        tellAgents({ sites: Object.fromEntries(given.mode === null ? others : [...others, [given.site, given.mode]]) });
    },
    browser_pause_agents: () => tellAgents({ paused: given.paused }),
    browser_watch_agents: () => undefined,
    browser_answer_agents: () => answered(Number(given.id), given.answer),
    browser_script_code: () =>
        given.ask === 9 ? { source: SOURCE.replace(`1.2`, `1.3`).replace(`?? "?"`, `?? 0`), previous: SOURCE } : { source: SOURCE, previous: null },
    browser_script_turn: () =>
        tellAgents({
            scripts: agents.scripts.map((one) =>
                one.id === given.id ? { ...one, on: given.on === true, stopped: given.on ? null : { why: `person` } } : one,
            ),
        }),
    browser_script_remove: () => tellAgents({ scripts: agents.scripts.filter((one) => one.id !== given.id) }),
    browser_clear_agent_activity: () => tellAgents({ activity: [] }),
    browser_disconnect_sandbox: () => tellAgents({ sandboxes: agents.sandboxes.filter((sandbox) => sandbox.url !== given.url) }),
    browser_connect_sandbox: () => console.warn(`dev: the workspace would come forward on its Connections`),
});

const openApp = (title: string, sandbox: string): void => {
    const id = next++;
    state = {
        ...state,
        tabs: [
            ...state.tabs,
            { id, url: `${location.origin}/s/${sandbox}/app`, title, drawn: `app`, sandbox, loading: false, back: false, forward: false },
        ],
        active: id,
    };
};
const startWith = (): void => {
    const count = Number(query.get(`split`) ?? 0);
    if (count > 1) {
        open(`https://news.ycombinator.com/`);
        goInto(`/?sandbox=box1`);
        open(`https://github.com/`);
        const by = state.active ?? 0;
        goInto(`/?sandbox=box2`);
        act({ do: `beside`, id: state.active ?? 0, by, side: `right` });
        if (count > 2) {
            open(`https://social.example/`);
            act({ do: `beside`, id: state.active ?? 0, by, side: `left` });
        }
        open(`https://docs.example/`);
        act({ do: `select`, id: by });
    } else if (query.has(`read`)) {
        open(`https://review.example/harbour`);
        const [tab] = state.tabs;
        setTimeout(() => tab !== undefined && act({ do: `read`, id: tab.id, on: true }), 900);
    } else if (query.has(`tabs`)) {
        open(`https://github.com/`);
        goInto(`/?sandbox=box1`);
        goInto(`/?sandbox=box2`);
        openApp(`Blender`, `box2`);
        open(`https://social.example/`);
        if (accountOf(1) !== undefined) {
            open(`https://github.com/`, undefined, 1);
            open(`https://social.example/inbox`, undefined, 2);
            act({ do: `select`, id: state.tabs.find((tab) => tab.account === 1)?.id ?? 0 });
        }
    }
    const asked = query.get(`sandbox`);
    if (asked !== null) {
        goInto(`/?sandbox=${asked}`);
    }
    // On Intentic OS's screen a pinned one has its tab from the start.
    if (query.has(`os`)) {
        if (state.tabs.length === 0) {
            open(undefined);
        }
        roster()
            .sandboxes.filter((box) => box.making === undefined && (box.own === true || box.pinned === true))
            .forEach((box) => pinSandbox(box.id, true));
        if (query.get(`boxes`) === `0`) {
            return;
        }
        const program = { id: next++, url: `intentic-window:41`, title: `SuperTuxKart`, sandbox: `box1`, program: `app` } as const;
        setTabs([...state.tabs, { ...program, loading: false, back: false, forward: false }]);
    }
};
// On Intentic OS a page of the app's own is a tab, made as it is first asked for.
const openOwnPage = (page: string, title: string): void => {
    const there = state.tabs.find((tab) => tab.program === `own`);
    const id = there?.id ?? next++;
    if (there === undefined) {
        const own = { id, url: `intentic-window:7`, title, page, program: `own` } as const;
        setTabs([...state.tabs, { ...own, loading: false, back: false, forward: false }]);
    }
    act({ do: `select`, id });
};

// What another window of the browser's would have open.
const ELSEWHERE: readonly LocalBrowserTab[] = [
    { id: 9001, url: `https://docs.rs/tauri/latest/tauri/`, title: `tauri - Rust`, loading: false, back: false, forward: false },
    {
        id: 9002,
        url: `https://github.com/intentic/intentic/pulls`,
        title: `Pull requests · intentic`,
        favicon: ICON,
        loading: false,
        back: false,
        forward: false,
    },
];

/** The tabs, the page in front and what is kept of the pages seen. */
const pageVerbs = (given: Given, args: InvokeArgs | undefined): Verbs => ({
    browser_roster: () => (isPrivate ? null : roster()),
    browser_state: () => {
        if (state.tabs.length === 0) {
            startWith();
        }
        beginMoving();
        beginPlaying((state.tabs.find((tab) => tab.sandbox === undefined && tab.program === undefined) ?? state.tabs[0])?.id ?? 1);
        if (printsAtOnce && printsNow) {
            printsNow = false;
            setTimeout(() => beginPrint(tell), 900);
        }
        return said();
    },
    browser_act: () => act(given.act),
    browser_place: () => place(given),
    browser_picture: () => picture(Number(given.id)),
    browser_dialogs: () => dialogsPicture(given.own),
    browser_focus_page: () => undefined,
    browser_elsewhere: () => (isPrivate ? [] : ELSEWHERE),
    browser_reading: () => {
        const tab = state.tabs.find((candidate) => candidate.id === Number(given.id));
        const text = tab === undefined || tab.url.includes(`//thin.`) ? `<p>Nothing.</p>` : articleHtml(tab.url);
        return tab === undefined ? null : { url: tab.url, kind: `html`, text };
    },
    browser_reading_picture: () => articlePicture,
    browser_menu_words: () => undefined,
    browser_icons: () => historyIcons,
    browser_suggest: () => JSON.stringify([``, [`weather today`, `weather tomorrow`]]),
    browser_window: () => void window.open(`${import.meta.env.BASE_URL}browser${given.private ? `?private` : ``}`),
    browser_passwords: () => (query.has(`os`) ? openOwnPage(`passwords`, `Passwords`) : undefined),
    browser_send: () => console.warn(`dev: the workspace would come forward on the page`, args),
});

/** The answer to one of the browser's commands; undefined for any other command. */
export const browserVerb = (command: string, args: InvokeArgs | undefined): (() => unknown) | undefined => {
    // SAFETY: the dev server's own calls, each made by src/browser/browserHost.ts with exactly these fields.
    const given = (args ?? {}) as Given;
    const verbs: Verbs = {
        ...pageVerbs(given, args),
        ...historyVerbs(args),
        ...lookVerbs(given),
        ...playingVerbs(args),
        ...printVerbs(args, tell),
        ...translateVerbs(args, state.active, tell),
        ...downloadVerbs(
            given,
            (url) => act({ do: `open`, url }),
            (at) => nameOf(at) ?? agents.sandboxes.find((one) => one.url === at)?.name,
        ),
        ...accountVerbs(
            given,
            (account) => {
                state.tabs.filter((tab) => tab.account === account).forEach((tab) => close(tab.id));
                state = { ...state, closed: state.closed.filter((tab) => tab.account !== account) };
            },
            tell,
        ),
        ...siteVerbs(given),
        ...extensionVerbs(given),
        ...agentVerbs(given),
    };
    return verbs[command];
};

/** The browser's own window on a dev server, with nothing else of the app's behind it. */
export const installDevBrowser = (): void => {
    isPrivate = new URLSearchParams(location.search).has(`private`);
    if (query.has(`os`)) {
        installDevOs(true);
    }
    mockWindows(`browser-1`);
    mockIPC((command, args) => (browserVerb(command, args) ?? osVerb(command, args))?.(), { shouldMockEvents: true });
};
