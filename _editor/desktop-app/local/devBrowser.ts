import type { InvokeArgs } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type {
    LocalBrowserAct,
    LocalBrowserAgents,
    LocalBrowserAsk,
    LocalBrowserAsking,
    LocalBrowserCarry,
    LocalBrowserCut,
    LocalBrowserExtension,
    LocalBrowserPlace,
    LocalBrowserRoster,
    LocalBrowserSandboxApp,
    LocalBrowserState,
    LocalBrowserBlocker,
    LocalBrowserDark,
    LocalBrowserTab,
    LocalBrowserNative,
    LocalBrowserTrouble,
} from "@intentic/web/local-host";
import { articleHtml, articlePicture } from "./devArticle";
import { installDevOs, osVerb } from "./devOs";
import { type DevWindow, devWindow } from "./devOwnWindow";

/* THE BROWSER STOOD IN FOR ON A DEV SERVER (src-tauri/src/browser.rs): its tabs kept here, and the page in front a frame laid
   over the rectangle the editor leaves, above everything the editor draws, as the app's own webview is. A site that refuses
   to be framed is drawn as its address, and one at `crash.` dies once it has loaded, until it is reloaded. What is dropped
   opens under its name alone, one that starts with a trouble's (`locked.zip`) as if it had it.
   `?tabs` starts with a few open, a sandbox and an app of one among them; `?sandbox=<id>` on one, `?slow=<s>` to load;
   `?own=tab|app|sandbox` is a window with one of them in it, taken out of a strip; `?os` is Intentic OS's screen (devOs.ts), and
   `?dock=<id>,<id>` what is in its dock, which is a page of its own (devDock.ts). Any page but the front of its site is an article, and `?read` starts
   on one read as a document; one at `thin.` has nothing in it to read. */

let next = 1;
let state: { tabs: LocalBrowserTab[]; active: number | null; closed: LocalBrowserTab[] } = { tabs: [], active: null, closed: [] };
let laid: number | null = null;
let bookmarks: unknown = [];
let isDefault = false;
let isPrivate = false;
let asking: LocalBrowserAsking | null = null;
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

const frame = document.createElement(`iframe`);
frame.style.cssText = `position:fixed;border:0;z-index:2147483647;display:none;background:white`;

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
let docked: readonly string[] = (query.get(`dock`) ?? ``).split(`,`).filter((id) => id !== ``);
const roster = (): LocalBrowserRoster => ({
    signedIn: !query.has(`signedOut`),
    ...(query.has(`signedOut`) ? {} : { account: { email: `mia@brightharbor.example`, name: `Mia Harbor` } }),
    sandboxes: query.has(`signedOut`)
        ? []
        : Array.from({ length: Number(query.get(`boxes`) ?? 5) }, (_, at) => ({
              id: `box${at + 1}`,
              name: BOXES[at] ?? `Sandbox ${at + 1}`,
              ...(at % 4 === 2 ? {} : { image: logoOf(at) }),
              presence: PRESENCES[at % PRESENCES.length] ?? `asleep`,
              ...(at === 0 ? { here: true } : {}),
              ...(docked.includes(`box${at + 1}`) ? { docked: true } : {}),
              ...(at === 1 || at === 6 ? { needsYou: 2 } : {}),
              ...(PRESENCES[at % PRESENCES.length] === `working` ? { working: 3 } : {}),
              ...(pins.includes(`box${at + 1}`) ? { pinned: true, apps: APPS.slice(0, Number(query.get(`apps`) ?? 5)) } : {}),
          })),
    ...(query.has(`os`) ? { dock: docked.length === 0 ? 0 : 84 } : {}),
});

/* On Intentic OS's screen, a window an app of the sandbox on this computer drew itself: `?os`. */
let natives: readonly LocalBrowserNative[] = query.has(`os`) ? [{ window: 41, sandbox: `box1`, name: `SuperTuxKart`, front: false }] : [];

const said = (): LocalBrowserState => ({
    tabs: [...state.tabs],
    active: state.active,
    laid,
    closed: [...state.closed],
    private: isPrivate,
    ...(query.has(`own`) ? { own: true } : query.has(`os`) ? { screen: true } : {}),
    native: natives,
    dark,
    blocker,
    asking,
});

const TROUBLES: readonly LocalBrowserTrouble[] = [`gone`, `denied`, `locked`, `tooLarge`, `failed`];
const troubleOf = (name: string): LocalBrowserTrouble | undefined => TROUBLES.find((trouble) => name.startsWith(`${trouble}.`));
const nameAt = (url: string): string | undefined => (url.startsWith(`file:`) ? decodeURIComponent(url.split(`/`).findLast((part) => part !== ``) ?? ``) : undefined);

const pageHtml = (url: string): string =>
    `<body style="margin:0;font:16px system-ui;background:linear-gradient(160deg,#eef,#fff 60%);color:#223"><div style="padding:64px"><h1>${nameAt(url) ?? new URL(url).host}</h1><p>${url}</p>${`<p>A page of the web, stood in for on a dev server.</p>`.repeat(12)}</div></body>`;

let dark: LocalBrowserDark = `never`;
let blocker: LocalBrowserBlocker = { on: true, notices: false, strict: true, here: true, counts: true };
// A sandbox's page stood in for, as the hosted editor is drawn there: its rail, and what it was asked for.
const nameOf = (sandbox: string | undefined): string | undefined => roster().sandboxes.find((listed) => listed.id === sandbox)?.name;
const sandboxHtml = ({ sandbox, url, title }: LocalBrowserTab): string =>
    `<body style="margin:0;font:14px system-ui;background:#fff;color:#223;display:grid;grid-template-columns:48px 1fr;height:100vh"><nav style="background:#eef0f4"></nav><main style="padding:48px"><h1>${nameOf(sandbox) ?? `Intentic`}</h1><p>${title ?? ``}</p><p>${url}</p></main></body>`;
const appHtml = (title: string): string =>
    `<body style="margin:0;font:14px system-ui;background:#23272e;color:#e8eaed;display:grid;place-items:center;height:100vh"><h1>${title}</h1></body>`;
const isArticle = (url: string): boolean => /^https?:/u.test(url) && new URL(url).pathname !== `/`;
const siteHtml = (url: string): string => (isArticle(url) ? articleHtml(url) : pageHtml(url));
const htmlOf = (tab: LocalBrowserTab): string => (tab.drawn === `editor` ? sandboxHtml(tab) : tab.drawn === `app` ? appHtml(tab.title ?? ``) : siteHtml(tab.url));
let shown = ``;
const draw = (): void => {
    const tab = state.tabs.find((candidate) => candidate.id === state.active);
    const key = tab === undefined ? `` : `${tab.id} ${tab.url}`;
    if (tab !== undefined && tab.url !== `` && key !== shown) {
        frame.srcdoc = htmlOf(tab);
    }
    shown = key;
};

const put = (id: number, change: Partial<LocalBrowserTab>): void => {
    state = { ...state, tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, ...change } : tab)) };
};

const tell = (): void => {
    draw();
    void emit(`browser://state`, said());
};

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
        put(id, { url, title: EDITOR_PAGES[new URL(url).pathname.split(`/`)[3] ?? ``] ?? `Agents`, back: own.at > 0, forward: own.at < own.urls.length - 1 });
        return;
    }
    // One at `social.` names shortcuts in its manifest.
    const bar = new URL(url).host.startsWith(`social.`) ? SHORTCUTS.map((label, at) => ({ id: `shortcut-${at}`, label })) : [];
    put(id, { url, bar, loading: true, readable: false, back: own.at > 0, forward: own.at < own.urls.length - 1, ...(name === undefined ? {} : { title: name }) });
    setTimeout(() => {
        const trouble = name === undefined ? undefined : troubleOf(name);
        put(id, {
            loading: false,
            title: name ?? `${new URL(url).host.replace(/^www\./, ``)}: a page`,
            readable: isArticle(url),
            crashed: new URL(url).host.startsWith(`crash.`),
            ...(trouble === undefined ? {} : { trouble }),
        });
        // One at `meet.` asks for what a call does.
        asking = new URL(url).host.startsWith(`meet.`) ? { id: next++, site: new URL(url).origin, permissions: [`camera`, `microphone`] } : null;
        tell();
    }, 600);
};

const open = (url: string | undefined): void => {
    const id = next++;
    state = { ...state, tabs: [...state.tabs, { id, url: ``, loading: false, back: false, forward: false }], active: id };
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
    const tabs = state.tabs.filter((tab) => tab.id !== id);
    const gone = state.tabs[at];
    const closed = gone === undefined || gone.url === `` ? state.closed : [gone, ...state.closed];
    state = { tabs, closed, active: state.active === id ? (tabs[Math.min(at, tabs.length - 1)]?.id ?? null) : state.active };
};

/* TABS IN WINDOWS OF THEIR OWN, by the tab. */
const windows = new Map<number, { readonly window: DevWindow; front: boolean }>();
let carried: { readonly id: number; readonly grip: readonly [number, number]; over: boolean } | undefined;

const raise = (id: number | undefined): void => {
    natives = natives.map((native) => ({ ...native, front: false }));
    windows.forEach((one, other) => (one.front = other === id));
    state = {
        ...state,
        tabs: state.tabs.map((tab) => {
            const one = windows.get(tab.id);
            const { window: _was, ...rest } = tab;
            return one === undefined ? rest : { ...rest, window: { front: one.front } };
        }),
    };
};

// The tab beside the one that leaves is in front, or a new one.
const beside = (id: number): void => {
    const here = state.tabs.filter((tab) => tab.window === undefined || tab.id === id);
    const at = here.findIndex((tab) => tab.id === id);
    const neighbour = here[at + 1] ?? here[at - 1];
    if (state.active === id) {
        state = { ...state, active: neighbour?.id ?? null };
    }
    if (neighbour === undefined) {
        open(undefined);
    }
};

const takeOut = (id: number): DevWindow | undefined => {
    const tab = state.tabs.find((candidate) => candidate.id === id);
    if (windows.has(id) || tab === undefined) {
        return undefined;
    }
    const made = devWindow((tab.drawn === `editor` ? nameOf(tab.sandbox) : tab.title) ?? tab.url, htmlOf(tab), () => {
        raise(id);
        tell();
    });
    beside(id);
    windows.set(id, { window: made, front: false });
    return made;
};

const putBack = (id: number, to?: number): void => {
    windows.get(id)?.window.close();
    windows.delete(id);
    raise(undefined);
    state = { ...state, active: id, tabs: state.tabs.filter((tab) => tab.url !== `` || tab.window !== undefined || tab.id === id) };
    if (to !== undefined) {
        move(id, to);
    }
};

const carry = (step: LocalBrowserCarry): void => {
    if (step.do === `lift`) {
        const { id, grip, at } = step;
        const made = takeOut(id);
        carried = made === undefined ? undefined : { id, grip, over: false };
        made?.at(at.x - grip[0], at.y - grip[1]);
        raise(undefined);
        return tell();
    }
    if (carried === undefined) {
        return;
    }
    const { id, grip } = carried;
    if (step.do === `move`) {
        const made = windows.get(id)?.window;
        made?.show(!step.over);
        made?.at(step.at.x - grip[0], step.at.y - grip[1]);
        carried.over = step.over;
        return;
    }
    if (step.do === `cancel` || carried.over) {
        putBack(id, step.do === `drop` ? step.to : undefined);
    } else {
        raise(id);
    }
    carried = undefined;
    tell();
};

const reopen = (id: number | undefined): void => {
    const back = state.closed.find((tab) => id === undefined || tab.id === id);
    state = { ...state, closed: state.closed.filter((tab) => tab !== back) };
    open(back?.url);
};

const move = (id: number, to: number): void => {
    const tabs = state.tabs.filter((tab) => tab.id !== id);
    tabs.splice(to, 0, ...state.tabs.filter((tab) => tab.id === id));
    state = { ...state, tabs };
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
        state = { ...state, tabs: state.tabs.map(({ reading: was, ...tab }) => (tab.id === id || was === undefined ? tab : { ...tab, reading: was })) };
    }
};
const readTo = ({ id, url, at, title }: Extract<LocalBrowserAct, { do: `readTo` }>): void => {
    read.set(`${id} ${url}`, at);
    put(id, title === undefined ? {} : { title });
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
const goInto = (path: string): void => {
    const url = new URL(path, EDITOR);
    const sandbox = url.searchParams.get(`sandbox`) ?? /^\/s\/([^/]+)/u.exec(url.pathname)?.[1];
    const app = url.searchParams.get(`app`);
    const there = state.tabs.find((tab) => tab.sandbox === sandbox && (app === null ? tab.drawn === `editor` : tab.url === url.href));
    if (there !== undefined && windows.has(there.id)) {
        raise(there.id);
        return;
    }
    const isNew = state.tabs.some((tab) => tab.id === state.active && tab.url === ``);
    if (there === undefined && !isNew) {
        open(undefined);
    }
    const id = there?.id ?? state.active;
    if (id === null) {
        return;
    }
    raise(undefined);
    state = { ...state, active: id };
    if (app !== null) {
        put(id, { drawn: `app`, sandbox, url: url.href, title: url.searchParams.get(`name`) ?? app });
        return;
    }
    if (there === undefined) {
        put(id, { drawn: `editor`, ...(sandbox === undefined ? {} : { sandbox }), bar: sandbox === undefined ? [] : SANDBOX_BAR });
        if (query.has(`slow`)) {
            slow.add(id);
            setTimeout(() => {
                slow.delete(id);
                place(placed, placedCuts);
                tell();
            }, Number(query.get(`slow`)) * 1000);
        }
    }
    if (there === undefined || !url.searchParams.has(`sandbox`)) {
        arrive(id, `${EDITOR}${sandbox === undefined ? path : url.pathname === `/` ? `/s/${sandbox}/agents` : url.pathname}`);
    }
};
const SANDBOX_BAR = [
    { id: `find`, icon: `search`, label: `Anything…` },
    { id: `settings`, icon: `sliders-h`, label: `Settings` },
];
const pressBar = (id: number, item: string): void => {
    const tab = state.tabs.find((candidate) => candidate.id === id);
    if (tab?.drawn === undefined) {
        arrive(id, new URL(`/${item}`, tab?.url).href);
    } else if (item === `settings`) {
        arrive(id, `${EDITOR}/s/${tab.sandbox}/settings`);
    }
};

const pinTab = (id: number, pinned: boolean): void => {
    put(id, { pinned });
    state = { ...state, tabs: [...state.tabs.filter((tab) => tab.pinned === true), ...state.tabs.filter((tab) => tab.pinned !== true)] };
};
// A sandbox is pinned with or without a tab, and pinned it has one, behind what is in front.
const pinSandbox = (sandbox: string, pinned: boolean): void => {
    pins = [...pins.filter((id) => id !== sandbox), ...(pinned ? [sandbox] : [])];
    const there = state.tabs.find((tab) => tab.drawn === `editor` && tab.sandbox === sandbox);
    const id = there?.id ?? next++;
    if (there === undefined && pinned) {
        const url = `${EDITOR}/s/${sandbox}/agents`;
        state = { ...state, tabs: [...state.tabs, { id, url, title: `Agents`, drawn: `editor`, sandbox, bar: SANDBOX_BAR, loading: false, back: false, forward: false }] };
    }
    pinTab(id, pinned);
    void emit(`browser://roster`, roster());
};

const act = (asked: LocalBrowserAct): void => {
    switch (asked.do) {
        case `sandbox`:
            goInto(asked.path);
            break;
        case `bar`:
            pressBar(asked.id, asked.item);
            break;
        case `open`:
            open(asked.url);
            break;
        case `raiseNative`:
            raise(undefined);
            natives = natives.map((native) => ({ ...native, front: native.window === asked.window }));
            break;
        case `dock`:
            docked = [...docked.filter((id) => id !== asked.sandbox), ...(asked.on ? [asked.sandbox] : [])];
            void emit(`browser://roster`, roster());
            break;
        case `closeNative`:
            natives = natives.filter((native) => native.window !== asked.window);
            break;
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
        case `takeOut`:
            takeOut(asked.id);
            raise(asked.id);
            break;
        case `putBack`:
            if (asked.id !== undefined) {
                putBack(asked.id, asked.to);
            }
            break;
        case `select`:
            if (windows.has(asked.id)) {
                raise(asked.id);
            } else {
                raise(undefined);
                state = { ...state, active: asked.id };
            }
            break;
        case `close`:
            windows.get(asked.id)?.window.close();
            windows.delete(asked.id);
            close(asked.id);
            break;
        case `reopen`:
            reopen(asked.id);
            break;
        case `move`:
            move(asked.id, asked.to);
            break;
        case `pin`: {
            const { drawn, sandbox } = state.tabs.find((tab) => tab.id === asked.id) ?? {};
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
        case `reload`:
        case `stop`:
            load(asked.id, asked.do === `reload`);
            break;
    }
    tell();
};

// The frame less its cuts, as the app cuts a webview: each an outline of its own that the even-odd rule leaves out.
const outlineOf = (at: LocalBrowserPlace, cuts: readonly LocalBrowserCut[]): string => {
    const holes = cuts.map(({ x, y, width, height, round }) => {
        const r = Math.min(round, width / 2, height / 2);
        const corner = (dx: number, dy: number): string => `a${r} ${r} 0 0 1 ${dx} ${dy}`;
        return `M${x - at.x + r} ${y - at.y}h${width - 2 * r}${corner(r, r)}v${height - 2 * r}${corner(-r, r)}h${2 * r - width}${corner(-r, -r)}v${2 * r - height}${corner(r, -r)}z`;
    });
    return `path(evenodd, "M0 0h${at.width}v${at.height}h${-at.width}z${holes.join(``)}")`;
};

let placed: LocalBrowserPlace | null = null;
let placedCuts: readonly LocalBrowserCut[] = [];
const place = (at: LocalBrowserPlace | null, cuts: readonly LocalBrowserCut[]): void => {
    [placed, placedCuts] = [at, cuts];
    const isLate = state.active !== null && slow.has(state.active);
    frame.style.display = at === null || isLate ? `none` : `block`;
    if (!isLate && laid !== state.active) {
        laid = state.active;
        tell();
    }
    if (at !== null) {
        const box = { left: `${at.x}px`, top: `${at.y}px`, width: `${at.width}px`, height: `${at.height}px` };
        Object.assign(frame.style, { ...box, clipPath: cuts.length === 0 ? `` : outlineOf(at, cuts) });
    }
};

// What the page looks like, drawn flat: enough to see that a menu over it leaves something in its place.
const picture = async (): Promise<ArrayBuffer> => {
    const canvas = new OffscreenCanvas(Math.max(1, frame.offsetWidth), Math.max(1, frame.offsetHeight));
    const pen = canvas.getContext(`2d`);
    const tab = state.tabs.find((candidate) => candidate.id === state.active);
    if (pen !== null) {
        pen.fillStyle = `#eef`;
        pen.fillRect(0, 0, canvas.width, canvas.height);
        pen.fillStyle = `#223`;
        pen.font = `bold 32px system-ui`;
        pen.fillText(tab === undefined || tab.url === `` ? `` : new URL(tab.url).host, 64, 116);
    }
    return (await canvas.convertToBlob({ type: `image/jpeg` })).arrayBuffer();
};

const ICON = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#5b5bd6"/></svg>`)}`;

const DAY = 86_400_000;
const history = () => ({
    profile: `_own`,
    cursor: `1`,
    full: true,
    entries: [
        `https://news.ycombinator.com/`,
        `https://github.com/`,
        `https://www.wikipedia.org/`,
        `https://developer.mozilla.org/en-US/`,
        `https://www.youtube.com/`,
    ].map((url, at) => ({
        url,
        title: new URL(url).host,
        visits: 9 - at,
        typed: 3,
        last: Date.now() - at * DAY,
        frecency: 100 - at,
    })),
    removed: [],
    terms: [],
    profiles: [`_own`],
});

/** What a command may be given. A type and no interface: only that is held to be one of Tauri's own arguments. */
type Given = {
    readonly act: LocalBrowserAct;
    readonly step: LocalBrowserCarry;
    readonly place: LocalBrowserPlace | null;
    readonly cuts: readonly LocalBrowserCut[];
    readonly nodes: unknown;
    readonly url: string;
    readonly site: string;
    readonly mode: `read` | `act` | null;
    readonly paused: boolean;
    readonly private: boolean;
    readonly id: string;
    readonly reply: `allow` | `once` | `block`;
    readonly permission: string;
    readonly setting: `allow` | `block` | null;
    readonly answer: string;
    readonly when: LocalBrowserDark;
    readonly on: boolean | null;
    readonly notices: boolean;
    readonly strict: boolean | undefined;
    readonly ask: number | undefined;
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
            frame.style.filter = on ? `invert(.88) hue-rotate(180deg)` : ``;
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
        asking?.permissions.forEach((permission) => given.reply !== `once` && permitted.set(permission, given.reply));
        asking = null;
        tell();
    },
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
        tabs: [...state.tabs, { id, url: `${location.origin}/s/${sandbox}/app`, title, drawn: `app`, sandbox, loading: false, back: false, forward: false }],
        active: id,
    };
};
const startWith = (): void => {
    const only = query.get(`own`);
    if (only === `tab`) {
        open(`https://news.ycombinator.com/`);
    } else if (only === `app`) {
        openApp(`Blender`, `box2`);
    } else if (only === `sandbox`) {
        goInto(`/?sandbox=box1`);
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
        pins.forEach((id) => pinSandbox(id, true));
    }
};

// What another window of the browser's would have open.
const ELSEWHERE: readonly LocalBrowserTab[] = [
    { id: 9001, url: `https://docs.rs/tauri/latest/tauri/`, title: `tauri - Rust`, loading: false, back: false, forward: false },
    { id: 9002, url: `https://github.com/intentic/intentic/pulls`, title: `Pull requests · intentic`, favicon: ICON, loading: false, back: false, forward: false },
];

/** The tabs, the page in front and what is kept of the pages seen. */
const pageVerbs = (given: Given, args: InvokeArgs | undefined): Verbs => ({
    browser_roster: () => (isPrivate ? null : roster()),
    browser_state: () => {
        document.documentElement.append(frame);
        if (state.tabs.length === 0) {
            startWith();
        }
        return said();
    },
    browser_act: () => act(given.act),
    browser_carry: () => carry(given.step),
    browser_place: () => place(given.place, given.cuts),
    browser_picture: picture,
    browser_focus_page: () => undefined,
    browser_history: history,
    browser_elsewhere: () => (isPrivate ? [] : ELSEWHERE),
    browser_reading: () => {
        const tab = state.tabs.find((candidate) => candidate.id === Number(given.id));
        const text = tab === undefined || tab.url.includes(`//thin.`) ? `<p>Nothing.</p>` : articleHtml(tab.url);
        return tab === undefined ? null : { url: tab.url, kind: `html`, text };
    },
    browser_reading_picture: () => articlePicture,
    browser_forget: () => 0,
    browser_menu_words: () => undefined,
    browser_icons: () => ({ "github.com": ICON }),
    browser_bookmarks: () => bookmarks,
    browser_keep_bookmarks: () => {
        bookmarks = given.nodes;
        void emit(`browser://bookmarks`);
    },
    browser_suggest: () => JSON.stringify([``, [`weather today`, `weather tomorrow`]]),
    browser_window: () => void window.open(`${import.meta.env.BASE_URL}browser${given.private ? `?private` : ``}`),
    browser_passwords: () => undefined,
    browser_send: () => console.warn(`dev: the workspace would come forward on the page`, args),
    browser_default: () => isDefault,
    browser_make_default: () => {
        isDefault = true;
    },
});

/** The answer to one of the browser's commands; undefined for any other command. */
export const browserVerb = (command: string, args: InvokeArgs | undefined): (() => unknown) | undefined => {
    // SAFETY: the dev server's own calls, each made by src/browser/browserHost.ts with exactly these fields.
    const given = (args ?? {}) as Given;
    const verbs: Verbs = { ...pageVerbs(given, args), ...lookVerbs(given), ...siteVerbs(given), ...extensionVerbs(given), ...agentVerbs(given) };
    return verbs[command];
};

/** The browser's own window on a dev server, with nothing else of the app's behind it. */
export const installDevBrowser = (): void => {
    isPrivate = new URLSearchParams(location.search).has(`private`);
    if (query.has(`os`)) {
        installDevOs();
    }
    mockWindows(`browser-1`);
    mockIPC((command, args) => (browserVerb(command, args) ?? osVerb(command, args))?.(), { shouldMockEvents: true });
};
