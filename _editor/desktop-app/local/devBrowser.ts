import type { InvokeArgs } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type {
    LocalBrowserAct,
    LocalBrowserAgents,
    LocalBrowserAsk,
    LocalBrowserAsking,
    LocalBrowserExtension,
    LocalBrowserPlace,
    LocalBrowserState,
    LocalBrowserTab,
} from "@intentic/web/local-host";

/* THE BROWSER STOOD IN FOR ON A DEV SERVER (src-tauri/src/browser.rs): its tabs kept here, and the page in front a frame laid
   over the rectangle the editor leaves, above everything the editor draws, as the app's own webview is. A site that refuses
   to be framed is drawn as its address, and one at `crash.` dies once it has loaded, until it is reloaded. */

let next = 1;
let state: { tabs: LocalBrowserTab[]; active: number | null; closed: LocalBrowserTab[] } = { tabs: [], active: null, closed: [] };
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
// `?asks=site|deed|signIn|pair` (several, comma-separated) has a sandbox's agent asking as the page comes up; `?sandboxes=0`
// has none paired.
const query = new URLSearchParams(window.location.search);
const FROM = { name: `Bright Harbor`, host: `sandbox-3f2a9c1d7e4b.sbx.intentic.dev` } as const;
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
    signIn: { ...FROM, id: 3, kind: `signIn`, site: `https://github.com`, account: `github` },
    pair: { name: `Quiet Meadow`, host: `sandbox-91b0c2d4e6f8.sbx.intentic.dev`, id: 4, kind: `pair` },
};
let agents: LocalBrowserAgents = {
    paused: false,
    sites: { "https://github.com": `act`, "http://localhost:5173": `read` },
    sandboxes: query.get(`sandboxes`) === `0` ? [] : [{ ...FROM, url: `https://${FROM.host}`, state: `open` }],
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

const said = (): LocalBrowserState => ({ tabs: [...state.tabs], active: state.active, closed: [...state.closed], private: isPrivate, asking });

const pageHtml = (url: string): string =>
    `<body style="margin:0;font:16px system-ui;background:linear-gradient(160deg,#eef,#fff 60%);color:#223"><div style="padding:64px"><h1>${new URL(url).host}</h1><p>${url}</p>${`<p>A page of the web, stood in for on a dev server.</p>`.repeat(12)}</div></body>`;

let shown = ``;
const draw = (): void => {
    const tab = state.tabs.find((candidate) => candidate.id === state.active);
    const key = tab === undefined ? `` : `${tab.id} ${tab.url}`;
    if (tab !== undefined && tab.url !== `` && key !== shown) {
        frame.srcdoc = pageHtml(tab.url);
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

const arrive = (id: number, url: string, step = false): void => {
    const own = steps.get(id) ?? { urls: [], at: -1 };
    if (!step) {
        own.urls.splice(own.at + 1);
        own.urls.push(url);
        own.at = own.urls.length - 1;
    }
    steps.set(id, own);
    put(id, { url, loading: true, back: own.at > 0, forward: own.at < own.urls.length - 1 });
    setTimeout(() => {
        put(id, { loading: false, title: `${new URL(url).host.replace(/^www\./, ``)}: a page`, crashed: new URL(url).host.startsWith(`crash.`) });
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

const close = (id: number): void => {
    const at = state.tabs.findIndex((tab) => tab.id === id);
    const tabs = state.tabs.filter((tab) => tab.id !== id);
    const gone = state.tabs[at];
    const closed = gone === undefined || gone.url === `` ? state.closed : [gone, ...state.closed];
    state = { tabs, closed, active: state.active === id ? (tabs[Math.min(at, tabs.length - 1)]?.id ?? null) : state.active };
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
        arrive(id, url, true);
    }
};

const load = (id: number, loading: boolean): void => {
    put(id, { loading, crashed: false });
    setTimeout(() => {
        put(id, { loading: false });
        tell();
    }, 400);
};

const act = (asked: LocalBrowserAct): void => {
    switch (asked.do) {
        case `open`:
            open(asked.url);
            break;
        case `navigate`:
            arrive(asked.id, asked.url);
            break;
        case `select`:
            state = { ...state, active: asked.id };
            break;
        case `close`:
            close(asked.id);
            break;
        case `reopen`:
            reopen(asked.id);
            break;
        case `move`:
            move(asked.id, asked.to);
            break;
        case `pin`: {
            put(asked.id, { pinned: asked.pinned });
            state = { ...state, tabs: [...state.tabs.filter((tab) => tab.pinned === true), ...state.tabs.filter((tab) => tab.pinned !== true)] };
            break;
        }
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

const place = (at: LocalBrowserPlace | null): void => {
    frame.style.display = at === null ? `none` : `block`;
    if (at !== null) {
        Object.assign(frame.style, { left: `${at.x}px`, top: `${at.y}px`, width: `${at.width}px`, height: `${at.height}px` });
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

/** The answer to one of the browser's commands; undefined for any other command. */
export const browserVerb = (command: string, args: InvokeArgs | undefined): (() => unknown) | undefined => {
    // SAFETY: the dev server's own calls, each made by src/browser/browserHost.ts with exactly these fields.
    const given = (args ?? {}) as {
        readonly act: LocalBrowserAct;
        readonly place: LocalBrowserPlace | null;
        readonly nodes: unknown;
        readonly url: string;
        readonly site: string;
        readonly mode: `read` | `act` | null;
        readonly paused: boolean;
        readonly private: boolean;
        readonly id: string;
        readonly on: boolean;
        readonly reply: `allow` | `once` | `block`;
        readonly permission: string;
        readonly setting: `allow` | `block` | null;
        readonly answer: string;
    };
    const verbs: Readonly<Record<string, () => unknown>> = {
        browser_state: () => {
            document.documentElement.append(frame);
            return said();
        },
        browser_act: () => act(given.act),
        browser_place: () => place(given.place),
        browser_picture: picture,
        browser_focus_page: () => undefined,
        browser_history: history,
        browser_forget: () => 0,
        browser_bookmarks: () => bookmarks,
        browser_keep_bookmarks: () => {
            bookmarks = given.nodes;
            void emit(`browser://bookmarks`);
        },
        browser_suggest: () => JSON.stringify([``, [`weather today`, `weather tomorrow`]]),
        browser_window: () => void window.open(`${import.meta.env.BASE_URL}browser${given.private ? `?private` : ``}`),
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
        browser_extensions: () => extensions,
        browser_extension_offer: () => new Promise((resolve) => setTimeout(() => resolve(offered(given.id)), 700)),
        browser_extension_add: () => tellExtensions([...extensions.filter((one) => one.id !== given.id), offered(given.id)]),
        browser_extension_turn: () => tellExtensions(extensions.map((one) => (one.id === given.id ? { ...one, on: given.on } : one))),
        browser_extension_remove: () => tellExtensions(extensions.filter((one) => one.id !== given.id)),
        browser_extension_open: () => undefined,
        browser_passwords: () => undefined,
        browser_agents: () => agents,
        browser_allow_agents: () => {
            const others = Object.entries(agents.sites).filter(([site]) => site !== given.site);
            tellAgents({ sites: Object.fromEntries(given.mode === null ? others : [...others, [given.site, given.mode]]) });
        },
        browser_pause_agents: () => tellAgents({ paused: given.paused }),
        browser_watch_agents: () => undefined,
        browser_answer_agents: () => answered(Number(given.id), given.answer),
        browser_disconnect_sandbox: () => tellAgents({ sandboxes: agents.sandboxes.filter((sandbox) => sandbox.url !== given.url) }),
        browser_connect_sandbox: () => console.warn(`dev: the workspace would come forward on its Connections`),
        browser_send: () => console.warn(`dev: the workspace would come forward on the page`, args),
        browser_default: () => isDefault,
        browser_make_default: () => {
            isDefault = true;
        },
    };
    return verbs[command];
};

/** The browser's own window on a dev server, with nothing else of the app's behind it. */
export const installDevBrowser = (): void => {
    isPrivate = new URLSearchParams(location.search).has(`private`);
    mockWindows(`browser-1`);
    mockIPC((command, args) => browserVerb(command, args)?.(), { shouldMockEvents: true });
};
