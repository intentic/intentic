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
    LocalBrowserState,
    LocalBrowserBlocker,
    LocalBrowserDark,
    LocalBrowserTab,
    LocalBrowserNative,
    LocalBrowserThing,
    LocalBrowserTrouble,
} from "@intentic/web/local-host";
import { articleHtml, articlePicture } from "./devArticle";
import { installDevOs } from "./devOs";
import { type DevWindow, devWindow } from "./devOwnWindow";

/* THE BROWSER STOOD IN FOR ON A DEV SERVER (src-tauri/src/browser.rs): its tabs kept here, and the page in front a frame laid
   over the rectangle the editor leaves, above everything the editor draws, as the app's own webview is. A site that refuses
   to be framed is drawn as its address, and one at `crash.` dies once it has loaded, until it is reloaded. What is dropped
   opens under its name alone, one that starts with a trouble's (`locked.zip`) as if it had it.
   `?tabs` starts with a few open, an app of a sandbox's among them; `?own=tab|app|sandbox` is a window with one thing in it,
   taken out of a strip; `?os` is Intentic OS's screen. Any page but the front of its site is an article, and `?read` starts
   on one read as a document; one at `thin.` has nothing in it to read. */

let next = 1;
let state: { tabs: LocalBrowserTab[]; active: number | null; closed: LocalBrowserTab[] } = { tabs: [], active: null, closed: [] };
// The person's sandboxes' page, once one was opened, and whether it is in front; `?sandbox=<id>` starts on one.
let editor: { readonly page: number; readonly sandbox?: string; readonly front: boolean; readonly path: string } | undefined;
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

// `?boxes=<n>` lists that many of the person's sandboxes, and `?signedOut` nobody's.
const BOXES = [`Bright Harbor`, `Quiet Meadow`, `Tall Cedar`, `Warm Ember`, `Swift River`, `Pale Moon`, `Deep Lake`, `Low Tide`];
const PRESENCES = [`working`, `awake`, `asleep`, `fault`, `asleep`] as const;
const logoOf = (at: number): string =>
    `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="hsl(${at * 67} 55% 52%)"/><circle cx="16" cy="16" r="8" fill="white" fill-opacity=".85"/></svg>`)}`;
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
              ...(at === 1 || at === 6 ? { needsYou: 2 } : {}),
              ...(PRESENCES[at % PRESENCES.length] === `working` ? { working: 3 } : {}),
          })),
});

/* On Intentic OS's screen, a window an app of the sandbox on this computer drew itself: `?os`. */
let natives: readonly LocalBrowserNative[] = query.has(`os`) ? [{ window: 41, sandbox: `box1`, name: `SuperTuxKart`, front: false }] : [];

const frontOf = (): number | null => (editor?.front === true ? editor.page : state.active);
const said = (): LocalBrowserState => ({
    tabs: [...state.tabs],
    active: editor?.front === true ? null : state.active,
    ...(editor?.front === true ? { editor: { page: editor.page, ...(editor.sandbox === undefined ? {} : { sandbox: editor.sandbox }) } } : {}),
    laid,
    closed: [...state.closed],
    private: isPrivate,
    ...(query.has(`own`) ? { own: true } : query.has(`os`) ? { screen: true } : {}),
    away: [...windows.entries()].flatMap(([key, { front }]) => (key.startsWith(`tab `) ? [] : [{ sandbox: key, front }])),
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
const sandboxHtml = (path: string): string =>
    `<body style="margin:0;font:14px system-ui;background:#fff;color:#223;display:grid;grid-template-columns:48px 1fr;height:100vh"><nav style="background:#eef0f4"></nav><main style="padding:48px"><h1>${editor?.sandbox ?? `No sandbox`}</h1><p>${path}</p></main></body>`;
const appHtml = (title: string): string =>
    `<body style="margin:0;font:14px system-ui;background:#23272e;color:#e8eaed;display:grid;place-items:center;height:100vh"><h1>${title}</h1></body>`;
const isArticle = (url: string): boolean => /^https?:/u.test(url) && new URL(url).pathname !== `/`;
const htmlOf = (tab: LocalBrowserTab): string =>
    tab.sandbox === undefined ? (isArticle(tab.url) ? articleHtml(tab.url) : pageHtml(tab.url)) : appHtml(tab.title ?? ``);
let shown = ``;
const draw = (): void => {
    if (editor?.front === true) {
        const key = `editor ${editor.path}`;
        if (key !== shown) {
            frame.srcdoc = sandboxHtml(editor.path);
        }
        shown = key;
        return;
    }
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

const arrive = (id: number, url: string, step = false): void => {
    const own = steps.get(id) ?? { urls: [], at: -1 };
    if (!step) {
        own.urls.splice(own.at + 1);
        own.urls.push(url);
        own.at = own.urls.length - 1;
    }
    steps.set(id, own);
    const name = nameAt(url);
    put(id, { url, loading: true, readable: false, back: own.at > 0, forward: own.at < own.urls.length - 1, ...(name === undefined ? {} : { title: name }) });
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

/* IN WINDOWS OF THEIR OWN: a tab's under `tab <id>`, a sandbox's under its id. */
const windows = new Map<string, { readonly window: DevWindow; front: boolean }>();
const keyOf = (thing: LocalBrowserThing): string => (`tab` in thing ? `tab ${thing.tab}` : thing.sandbox);
let carried: { readonly thing: LocalBrowserThing; readonly grip: readonly [number, number]; over: boolean } | undefined;

const raise = (thing: LocalBrowserThing | undefined): void => {
    const key = thing === undefined ? undefined : keyOf(thing);
    natives = natives.map((native) => ({ ...native, front: false }));
    windows.forEach((one, other) => (one.front = other === key));
    state = {
        ...state,
        tabs: state.tabs.map((tab) => {
            const one = windows.get(`tab ${tab.id}`);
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
    if (neighbour === undefined && editor?.front !== true) {
        open(undefined);
    }
};

const takeOut = (thing: LocalBrowserThing): DevWindow | undefined => {
    const tab = `tab` in thing ? state.tabs.find((candidate) => candidate.id === thing.tab) : undefined;
    if (windows.has(keyOf(thing)) || (`tab` in thing && tab === undefined)) {
        return undefined;
    }
    const box = `sandbox` in thing ? (roster().sandboxes.find((listed) => listed.id === thing.sandbox)?.name ?? ``) : ``;
    const made = devWindow(tab?.title ?? tab?.url ?? box, tab === undefined ? appHtml(box) : htmlOf(tab), () => {
        raise(thing);
        tell();
    });
    if (`tab` in thing) {
        beside(thing.tab);
    } else if (editor?.sandbox === thing.sandbox) {
        editor = undefined;
        if (state.active === null) {
            open(undefined);
        }
    }
    windows.set(keyOf(thing), { window: made, front: false });
    return made;
};

const putBack = (thing: LocalBrowserThing, to?: number): void => {
    windows.get(keyOf(thing))?.window.close();
    windows.delete(keyOf(thing));
    raise(undefined);
    if (`tab` in thing) {
        state = { ...state, active: thing.tab, tabs: state.tabs.filter((tab) => tab.url !== `` || tab.window !== undefined || tab.id === thing.tab) };
        if (to !== undefined) {
            move(thing.tab, to);
        }
        editor = editor === undefined ? undefined : { ...editor, front: false };
    } else {
        goInto(`/?sandbox=${thing.sandbox}`);
    }
};

const carry = (step: LocalBrowserCarry): void => {
    if (step.do === `lift`) {
        const { thing, grip, at } = step;
        const made = takeOut(thing);
        carried = made === undefined ? undefined : { thing, grip, over: false };
        made?.at(at.x - grip[0], at.y - grip[1]);
        raise(undefined);
        return tell();
    }
    if (carried === undefined) {
        return;
    }
    const { thing, grip } = carried;
    if (step.do === `move`) {
        const made = windows.get(keyOf(thing))?.window;
        made?.show(!step.over);
        made?.at(step.at.x - grip[0], step.at.y - grip[1]);
        carried.over = step.over;
        return;
    }
    if (step.do === `cancel` || carried.over) {
        putBack(thing, step.do === `drop` ? step.to : undefined);
    } else {
        raise(thing);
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

// The first of a window has its whole screen to load, `?slow` seconds of it.
const goInto = (path: string): void => {
    const url = new URL(path, location.origin);
    const sandbox = url.searchParams.get(`sandbox`) ?? /^\/s\/([^/]+)/u.exec(url.pathname)?.[1] ?? editor?.sandbox;
    const isFirst = editor === undefined;
    editor = { page: editor?.page ?? next++, ...(sandbox === undefined ? {} : { sandbox }), front: true, path };
    if (isFirst && query.has(`slow`)) {
        laid = null;
        setTimeout(() => {
            laid = frontOf();
            place(placed, placedCuts);
            tell();
        }, Number(query.get(`slow`)) * 1000);
    }
};
const TO_TAB: ReadonlySet<LocalBrowserAct[`do`]> = new Set([`open`, `reopen`, `select`]);

const act = (asked: LocalBrowserAct): void => {
    const away = asked.do === `sandbox` ? new URL(asked.path, location.origin).searchParams.get(`sandbox`) : null;
    if (away !== null && windows.has(away)) {
        raise({ sandbox: away });
        return tell();
    }
    if (editor !== undefined && TO_TAB.has(asked.do) && !(asked.do === `select` && windows.has(`tab ${asked.id}`))) {
        editor = { ...editor, front: false };
    }
    switch (asked.do) {
        case `sandbox`:
            goInto(asked.path);
            break;
        case `open`:
            open(asked.url);
            break;
        case `raiseNative`:
            raise(undefined);
            natives = natives.map((native) => ({ ...native, front: native.window === asked.window }));
            break;
        case `closeNative`:
            natives = natives.filter((native) => native.window !== asked.window);
            break;
        case `navigate`:
            turnToRead(asked.id, false);
            arrive(asked.id, asked.url);
            break;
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
            takeOut(asked.thing);
            raise(asked.thing);
            break;
        case `putBack`:
            if (asked.thing !== undefined) {
                putBack(asked.thing, asked.to);
            }
            break;
        case `select`:
            if (windows.has(`tab ${asked.id}`)) {
                raise({ tab: asked.id });
            } else {
                raise(undefined);
                state = { ...state, active: asked.id };
            }
            break;
        case `close`:
            windows.get(`tab ${asked.id}`)?.window.close();
            windows.delete(`tab ${asked.id}`);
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
    const isLate = editor?.front === true && laid === null && query.has(`slow`);
    frame.style.display = at === null || isLate ? `none` : `block`;
    if (!isLate && laid !== frontOf()) {
        laid = frontOf();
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
        tabs: [...state.tabs, { id, url: `${location.origin}/s/${sandbox}/app`, title, sandbox, loading: false, back: false, forward: false }],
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
        [`https://github.com/`, `https://news.ycombinator.com/`].forEach(open);
        openApp(`Blender`, `box2`);
        open(`https://www.wikipedia.org/`);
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
        const asked = query.get(`sandbox`);
        if (asked !== null && editor === undefined) {
            goInto(`/?sandbox=${asked}`);
        }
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
    mockIPC((command, args) => browserVerb(command, args)?.(), { shouldMockEvents: true });
};
