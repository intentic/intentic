import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { withPrecache, type PrecacheManifest } from "../vite.offline";

// public/sw.js as the browser runs it: the real file, evaluated in a realm of its own with the worker's globals faked
// (Cache Storage, fetch, timers, its event target), driven by the events a browser would dispatch. What it answers,
// what it keeps, and what it never touches are asserted on what comes out, not on its internals.

const ORIGIN = `https://app.intentic.dev`;
const WORKER_SOURCE = readFileSync(resolve(import.meta.dirname, `../public/sw.js`), `utf8`);
const MANIFEST: PrecacheManifest = {
    build: `1793020000000`,
    urls: [`/`, `/assets/js/env.js`, `/assets/index-a1.css`, `/assets/index-b2.js`, `/assets/Shell-c3.js`],
    warm: [`/assets/SandboxOverview-o1.js`, `/assets/SettingsProfile-s1.js`],
};

// A request as the worker reads one: a constructed Request cannot be a navigation, so the fake carries its own mode.
interface AskedFor {
    readonly url: string;
    readonly method: string;
    readonly mode: string;
    readonly headers: Headers;
}
const request = (
    path: string,
    { method = `GET`, mode = `cors`, headers = {} }: { method?: string; mode?: string; headers?: Record<string, string> } = {},
): AskedFor => ({
    url: new URL(path, ORIGIN).href,
    method,
    mode,
    headers: new Headers(headers),
});
const navigation = (path: string): AskedFor => request(path, { mode: `navigate` });
const keyOf = (target: string | AskedFor): string => new URL(typeof target === `string` ? target : target.url, ORIGIN).href;

// A response of this origin, as a worker sees one from its own fetch: `basic`, which a constructed Response is not.
const ours = (
    body: string,
    { status = 200, redirected = false, ...headers }: { status?: number; redirected?: boolean; [header: string]: unknown } = {},
): Response =>
    Object.defineProperties(new Response(body, { status, headers: headers as Record<string, string> }), {
        type: { value: `basic` },
        redirected: { value: redirected },
    });
const page = (body: string, status = 200): Response => ours(body, { status, "content-type": `text/html; charset=utf-8` });

class FakeCache {
    readonly entries = new Map<string, Response>();
    match = async (target: string | AskedFor) => this.entries.get(keyOf(target))?.clone();
    put = async (target: string | AskedFor, response: Response) => void this.entries.set(keyOf(target), response);
    keys = async () => [...this.entries.keys()].map((url) => request(url));
    delete = async (target: string | AskedFor) => this.entries.delete(keyOf(target));
}

class FakeCaches {
    readonly stores = new Map<string, FakeCache>();
    keys = async () => [...this.stores.keys()];
    delete = async (name: string) => this.stores.delete(name);
    async open(name: string): Promise<FakeCache> {
        const store = this.stores.get(name) ?? new FakeCache();
        this.stores.set(name, store);
        return store;
    }
    async match(target: string | AskedFor): Promise<Response | undefined> {
        return [...this.stores.values()].find((store) => store.entries.has(keyOf(target)))?.match(target);
    }
}

type Answer = Response | Promise<Response>;

// One worker, booted from the real file. `network` answers every fetch the worker makes, by path; a missing entry is a
// failed connection. `impatient` lets the navigation's patience run out at once.
const boot = ({
    manifest = MANIFEST,
    network = {},
    impatient = false,
}: { manifest?: PrecacheManifest | null; network?: Record<string, Answer>; impatient?: boolean } = {}) => {
    const caches = new FakeCaches();
    const listeners = new Map<string, (event: unknown) => void>();
    const fetched: string[] = [];
    const shown: Record<string, unknown>[] = [];
    const opened: string[] = [];
    const scope = {
        caches,
        fetch: async (target: string | AskedFor): Promise<Response> => {
            const { pathname } = new URL(keyOf(target));
            fetched.push(pathname);
            const answer = await network[pathname];
            if (answer === undefined) {
                throw new TypeError(`Failed to fetch`);
            }
            // A clone is a plain Response again, so what was pinned on the first delivery is pinned on this one.
            return Object.defineProperties(answer.clone(), { type: { value: answer.type }, redirected: { value: answer.redirected } });
        },
        URL,
        Headers,
        Response,
        console: { warn: () => undefined },
        setTimeout: (callback: () => void) => void (impatient && queueMicrotask(callback)),
        location: new URL(`${ORIGIN}/sw.js`),
        skipWaiting: async () => undefined,
        clients: { claim: async () => undefined, matchAll: async () => [], openWindow: async (url: string) => void opened.push(url) },
        registration: { showNotification: async (title: string, options: object) => void shown.push({ title, ...options }) },
        addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    };
    // The worker's global is `self`: the realm's global object, here the scope itself.
    runInNewContext(manifest === null ? WORKER_SOURCE : withPrecache(WORKER_SOURCE, manifest), Object.assign(scope, { self: scope }));

    const dispatch = (type: string, extra: Record<string, unknown> = {}) => {
        let answer: Promise<Response> | undefined;
        const waits: Promise<unknown>[] = [];
        listeners.get(type)?.({
            ...extra,
            respondWith: (promise: Promise<Response>) => void (answer = promise),
            waitUntil: (promise: Promise<unknown>) => void waits.push(promise),
        });
        // Settles everything the event kept alive, including what it added while answering.
        const settled = async (): Promise<void> => {
            await answer?.catch(() => undefined);
            for (let seen = -1; seen !== waits.length;) {
                seen = waits.length;
                await Promise.all(waits);
            }
        };
        return { answer, settled };
    };
    return {
        caches,
        fetched,
        shown,
        opened,
        dispatch,
        ask: (asked: AskedFor) => dispatch(`fetch`, { request: asked }),
        /** What the page gets for `asked`, once everything the answer set going is done. */
        async served(asked: AskedFor): Promise<string | undefined> {
            const { answer, settled } = dispatch(`fetch`, { request: asked });
            const body = await (await answer)?.text();
            await settled();
            return body;
        },
        keep: async (store: string, path: string, response: Response) => (await caches.open(store)).put(path, response),
        kept: async (store: string, path: string) => (await caches.stores.get(store)?.match(path))?.text(),
    };
};

const SHELL = `intentic-offline-shell`;
const ASSETS = `intentic-offline-assets`;
const PRECACHE = `intentic-offline-precache-${MANIFEST.build}`;
const WARM = { data: { type: `intentic-warm-offline` } };

const withShell = async (options: Parameters<typeof boot>[0] = {}) => {
    const worker = boot(options);
    await worker.keep(SHELL, `/`, page(`kept shell`));
    return worker;
};

it(`answers no request and keeps nothing without a precache list (the dev server, the demo)`, async () => {
    const worker = boot({ manifest: null, network: { "/": page(`live`) } });
    await worker.dispatch(`install`).settled();
    await worker.dispatch(`message`, WARM).settled();
    expect([worker.ask(navigation(`/agents`)).answer, worker.ask(request(`/assets/index-b2.js`)).answer, await worker.caches.keys()]).toEqual([
        undefined,
        undefined,
        [],
    ]);
});

it.each([
    [`another origin (the api, a sandbox daemon)`, request(`https://api.intentic.dev/rpc/sandbox/list`)],
    [`a write`, request(`/assets/index-b2.js`, { method: `POST` })],
    [`a request carrying credentials`, request(`/assets/index-b2.js`, { headers: { authorization: `Bearer x` } })],
    [`a range of a file`, request(`/assets/wallpaper/dawn.mp4`, { headers: { range: `bytes=0-99` } })],
    [`the build stamp`, request(`/build.json`)],
    [`analytics`, request(`/wire/e/`)],
    [`a navigation to the api path`, navigation(`/api/auth/get-session`)],
    [`a navigation to a static file`, navigation(`/manifest.webmanifest`)],
    [`a navigation to an asset`, navigation(`/assets/icon-512.png`)],
    [`a navigation to the worker itself`, navigation(`/sw.js`)],
])(`never touches %s`, (_what, asked) => {
    expect(boot().ask(asked).answer).toBeUndefined();
});

describe(`a navigation`, () => {
    it(`is the network's answer when it is good, and that answer becomes the kept shell`, async () => {
        const worker = await withShell({ network: { "/agents": page(`fresh`) } });
        expect(await worker.served(navigation(`/agents?sandbox=cm1`))).toBe(`fresh`);
        expect(await worker.kept(SHELL, `/`)).toBe(`fresh`);
    });

    it.each([
        [`the connection fails`, undefined],
        ...[500, 502, 504, 520, 530, 599].map((status): [string, Response] => [`the origin answers ${status}`, page(`origin down`, status)]),
    ])(`is the kept shell when %s, which never replaces it`, async (_what, answer) => {
        const worker = await withShell({ network: answer === undefined ? {} : { "/": answer } });
        expect(await worker.served(navigation(`/`))).toBe(`kept shell`);
        expect(await worker.kept(SHELL, `/`)).toBe(`kept shell`);
    });

    it.each([404, 501])(`is the network's answer when it is %i, which is an answer and not an outage`, async (status) => {
        const worker = await withShell({ network: { "/": page(`not here`, status) } });
        expect(await worker.served(navigation(`/`))).toBe(`not here`);
    });

    it(`is what the network said, or its failure, when nothing is kept yet`, async () => {
        const answer = await boot({ network: { "/": page(`Error 1033`, 530) } }).ask(navigation(`/`)).answer;
        expect([answer?.status, await answer?.text()]).toEqual([530, `Error 1033`]);
        await expect(boot().ask(navigation(`/`)).answer).rejects.toThrow(`Failed to fetch`);
    });

    it(`is the kept shell once the network has kept it waiting past its patience, and a late good page still replaces it`, async () => {
        const late = Promise.withResolvers<Response>();
        const worker = await withShell({ impatient: true, network: { "/": late.promise } });
        const { answer, settled } = worker.ask(navigation(`/`));
        expect(await (await answer)?.text()).toBe(`kept shell`);
        late.resolve(page(`late but good`));
        await settled();
        expect(await worker.kept(SHELL, `/`)).toBe(`late but good`);
    });

    it.each([
        [`a redirect`, ours(`moved`, { redirected: true, "content-type": `text/html` })],
        [`a page that is not HTML`, ours(`{}`, { "content-type": `application/json` })],
    ])(`never keeps %s as the shell`, async (_what, response) => {
        const worker = await withShell({ network: { "/": response } });
        await worker.served(navigation(`/`));
        expect(await worker.kept(SHELL, `/`)).toBe(`kept shell`);
    });
});

describe(`a hashed asset`, () => {
    it(`is fetched once and then served from the cache`, async () => {
        const worker = boot({ network: { "/assets/a-1.js": ours(`export default 1`) } });
        const asked = request(`/assets/a-1.js`);
        expect([await worker.served(asked), await worker.served(asked), worker.fetched]).toEqual([
            `export default 1`,
            `export default 1`,
            [`/assets/a-1.js`],
        ]);
    });

    it.each([
        [`marked no-store`, ours(`x`, { "cache-control": `no-store` })],
        [`marked private`, ours(`x`, { "cache-control": `private, max-age=60` })],
        [`a partial answer`, ours(`x`, { status: 206 })],
        [`a missing file`, ours(`x`, { status: 404 })],
    ])(`is not kept when %s`, async (_what, response) => {
        const worker = boot({ network: { "/assets/a-1.js": response } });
        await worker.served(request(`/assets/a-1.js`));
        expect(await worker.kept(ASSETS, `/assets/a-1.js`)).toBeUndefined();
    });
});

it.each([`/assets/js/env.js`, `/ext-shims/vue.js`])(
    `asks for %s every time, and answers an outage with the last visit's copy before the install's`,
    async (path) => {
        const online = boot({ network: { [path]: ours(`live`, { "cache-control": `no-store` }) } });
        expect([await online.served(request(path)), await online.served(request(path)), online.fetched]).toEqual([`live`, `live`, [path, path]]);
        for (const network of [{}, { [path]: ours(`down`, { status: 530 }) }]) {
            const worker = boot({ network });
            await worker.keep(PRECACHE, path, ours(`from the install`));
            expect(await worker.served(request(path))).toBe(`from the install`);
            await worker.keep(ASSETS, path, ours(`from the last visit`));
            expect(await worker.served(request(path))).toBe(`from the last visit`);
        }
    },
);

describe(`what the worker keeps ahead`, () => {
    it(`is this build's shell and critical files, and a file that fails does not fail the install`, async () => {
        const worker = boot({
            network: {
                "/": page(`build shell`),
                "/assets/js/env.js": ours(`window.env = {}`, { "cache-control": `no-store` }),
                "/assets/index-a1.css": ours(`body{}`),
                "/assets/index-b2.js": ours(`entry`),
            },
        });
        await worker.dispatch(`install`).settled();
        expect(await worker.kept(SHELL, `/`)).toBe(`build shell`);
        const kept = (await worker.caches.stores.get(PRECACHE)?.keys())?.map(({ url }) => new URL(url).pathname);
        expect(kept?.toSorted(), `Shell-c3.js failed to fetch and is skipped`).toEqual([
            `/assets/index-a1.css`,
            `/assets/index-b2.js`,
            `/assets/js/env.js`,
        ]);
    });

    it(`is held to this build's precache and the one before it, and the used chunks to their cap, oldest out first`, async () => {
        const worker = boot();
        for (const build of [`1790000000000`, `1792000000000`, `1791000000000`, MANIFEST.build]) {
            await worker.caches.open(`intentic-offline-precache-${build}`);
        }
        for (let index = 0; index < 405; index += 1) {
            await worker.keep(ASSETS, `/assets/chunk-${index}.js`, ours(`${index}`));
        }
        await worker.dispatch(`activate`).settled();
        expect((await worker.caches.keys()).filter((name) => name.includes(`precache`)).toSorted()).toEqual([
            `intentic-offline-precache-1792000000000`,
            PRECACHE,
        ]);
        const left = await worker.caches.stores.get(ASSETS)?.keys();
        expect([left?.length, left?.[0]?.url]).toEqual([400, `${ORIGIN}/assets/chunk-5.js`]);
    });

    it(`is the build's other views too once the page is idle, asking again only for those it could not keep`, async () => {
        const worker = boot({ network: { "/assets/SandboxOverview-o1.js": ours(`overview`) } });
        await worker.dispatch(`message`, WARM).settled();
        expect(await worker.kept(PRECACHE, `/assets/SandboxOverview-o1.js`)).toBe(`overview`);
        await worker.dispatch(`message`, WARM).settled();
        expect(worker.fetched).toEqual([`/assets/SandboxOverview-o1.js`, `/assets/SettingsProfile-s1.js`, `/assets/SettingsProfile-s1.js`]);
    });
});

const push = async (worker: ReturnType<typeof boot>, payload: object): Promise<Record<string, unknown> | undefined> => {
    await worker.dispatch(`push`, { data: { json: () => payload } }).settled();
    return worker.shown.at(-1);
};

// One notification, rewritten as more chats finish: a browser puts a replacement up without a sound unless it is told to.
describe(`the summary of what finished`, () => {
    it(`is rewritten without a sound while it is quiet, and sounds again when it is not`, async () => {
        const worker = boot({ manifest: null });
        const summary = { title: `2 chats finished`, body: `Fix the login`, tag: `finished` };
        const quiet = await push(worker, { ...summary, quiet: true });
        expect(quiet).toMatchObject({ silent: true, tag: `finished` });
        // A browser throws on the two together.
        expect(quiet).not.toHaveProperty(`renotify`);
        expect(await push(worker, summary)).toMatchObject({ silent: false, renotify: true });
        expect(await push(worker, { title: `Turn finished`, body: `Fix the login`, tag: `turn-c1` })).not.toHaveProperty(`renotify`);
    });
});

describe(`somebody calling`, () => {
    const press = async (worker: ReturnType<typeof boot>, action: string, url: string): Promise<string | undefined> => {
        await worker.dispatch(`notificationclick`, { action, notification: { close: () => undefined, data: { url } } }).settled();
        return worker.opened.at(-1);
    };
    const call = (until: number) => ({ title: `Ada`, body: `Voice call from ops`, url: `/messages/ops?call=c1`, tag: `call-c1`, requireInteraction: true, call: { id: `c1`, video: false, until } });

    it(`rings while it can still be answered, and is answered from the notification`, async () => {
        const worker = boot({ manifest: null });
        const told = await push(worker, call(Date.now() + 30_000));
        expect(told).toMatchObject({ title: `Ada`, tag: `call-c1`, requireInteraction: true, silent: false, actions: [{ action: `answer`, title: `Answer` }] });
        expect(told?.[`vibrate`]).not.toHaveLength(0);
        expect(await press(worker, `answer`, `/messages/ops?call=c1`)).toBe(`${ORIGIN}/messages/ops?call=c1&answer=1`);
        // Pressed anywhere else it opens the conversation, where it rings on.
        expect(await press(worker, ``, `/messages/ops?call=c1`)).toBe(`${ORIGIN}/messages/ops?call=c1`);
    });

    it(`is a quiet word once it stopped ringing before it arrived, or was taken back`, async () => {
        const worker = boot({ manifest: null });
        const late = await push(worker, call(Date.now() - 1_000));
        expect(late).toMatchObject({ silent: true, requireInteraction: false });
        expect(late).not.toHaveProperty(`actions`);
        expect(await push(worker, { title: `Ada`, body: `Missed voice call`, tag: `call-c1`, silent: true })).toMatchObject({ silent: true, body: `Missed voice call` });
    });
});
