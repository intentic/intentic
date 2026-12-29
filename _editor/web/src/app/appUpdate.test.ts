// DOM: the desktop app's update event, the visibility-change re-ask, and the `window` marker it injects at load are
// all meaningless in a bare node context.
import "@intentic/testing/dom";
import { advanceTimersByTimeAsync, freshImport, stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { takeReloadReason } from "@intentic/ui/reload-reason";
import { effectScope, nextTick, ref } from "vue";
import type { UpdatePace } from "./preferences/updatePace";

// Two failure modes: never appearing defeats the point (a stale workspace nobody reloads); appearing wrongly is
// worse, since the button it draws reloads the page. Every "no banner" case below is one a naive implementation
// gets wrong (a dev id, a missing build.json, an unexpected body, an offline origin).

const OLDER = `1720000000000`;
const NEWER = `1730000000000`;

const pace = ref<UpdatePace>(`asap`);

/** A fresh module graph per test: the offer is module state (there is one app, so there is one offer). */
const load = async (options: {
    readonly running: string;
    readonly deployed?: unknown;
    readonly ok?: boolean;
    readonly desktopUpdate?: string | null;
    // A local window: the desktop app's window on a folder of the user's own disk (app/environments/local.ts).
    readonly local?: boolean;
    // What this person chose; asked at once unless a test is about waiting for them to be away.
    readonly pace?: UpdatePace;
    // The release this page is of, as release.yml stamps it.
    readonly release?: string;
}) => {
    stubGlobal(`fetch`, () =>
        Promise.resolve({
            ok: options.ok ?? true,
            json: () => Promise.resolve(options.deployed),
        }),
    );
    // Assigned on the real `window`, not stubbed over: replacing the object would also drop bun.setup.ts's
    // `window.env`, which every module in the import graph reads at load.
    window.__INTENTIC_DESKTOP__ =
        options.desktopUpdate === undefined ? undefined : { version: `1.0.0`, installId: `id`, update: options.desktopUpdate };
    window.__INTENTIC_LOCAL__ =
        options.local === true ? { daemonUrl: `http://127.0.0.1:4100`, token: `t`, id: `f`, name: `notes`, path: `/home/me/notes` } : undefined;
    pace.value = options.pace ?? `asap`;
    if (options.release === undefined) {
        Reflect.deleteProperty(import.meta.env, `RELEASE`);
    } else {
        Object.assign(import.meta.env, { RELEASE: options.release });
    }
    jest.doMock(`./preferences/updatePace`, () => ({ updatePace: pace, updatePaceTold: ref(false) }));
    jest.doMock(`./buildEpoch`, () => ({ buildId: () => options.running, dropOutdatedMirrors: () => undefined }));
    return await freshImport<typeof import("./appUpdate")>("./appUpdate", import.meta.url);
};

/** The poll is fired from `useAppUpdate`; give the fetch and its two awaits a turn to settle. */
const settled = async (): Promise<void> => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await nextTick();
};

beforeEach(() => {
    window.__INTENTIC_LOCAL__ = undefined;
    sessionStorage.clear();
    unstubAllGlobals();
    jest.restoreAllMocks();
});

// Ids are build stamps: "different" is the comparison, since a rollback is exactly as stale as a newer build. A dev server
// reports `dev` for every session, and no answer (offline, mid-deploy, a build from before the stamp) is not evidence.
it.each([
    [NEWER, NEWER, false],
    [OLDER, NEWER, true],
    [NEWER, OLDER, true],
    [`dev`, NEWER, false],
    [NEWER, `dev`, false],
    [NEWER, undefined, false],
])(`a page running %s with %s deployed is stale: %s`, async (running, deployed, stale) => {
    expect((await import(`./appUpdate`)).isStaleBuild(running, deployed)).toBe(stale);
});

/** The window with its offer read, what `then` does to it, and what the page offers after. */
const offered = async (options: Parameters<typeof load>[0], ...then: (`app` | `newer app` | `incomplete` | `dismiss`)[]) => {
    const { useAppUpdate, reportIncompleteBundle } = await load(options);
    const { offer, dismiss } = useAppUpdate();
    await settled();
    const downloaded = (version: string) => window.dispatchEvent(new CustomEvent(`intentic-desktop-update`, { detail: { version } }));
    const steps = { app: () => downloaded(APP.version), "newer app": () => downloaded(`1.215.0`), incomplete: reportIncompleteBundle, dismiss };
    for (const step of then) {
        steps[step]();
        await nextTick();
    }
    return offer.value;
};
const APP = { kind: `app`, version: `1.214.0` } as const;
const CURRENT = { running: NEWER, deployed: { buildId: NEWER } };
const STALE = { running: OLDER, deployed: { buildId: NEWER } };

it(`offers a reload when the deploy has moved, and nothing on an answer that is missing or not a build's`, async () => {
    expect(await offered(STALE)).toEqual({ kind: `web` });
    expect(await offered(CURRENT)).toBeUndefined();
    expect(await offered({ running: OLDER, ok: false })).toBeUndefined();
    // An index.html served by the SPA fallback, say.
    expect(await offered({ running: OLDER, deployed: { nothing: true } })).toBeUndefined();
});

// Restarting the app also reloads this page, so a stale page and a stale app are one offer. The app injects a download
// finished before the page loaded as a marker, and says a later one by event.
it(`offers the desktop app's downloaded update, before a page's own`, async () => {
    expect(await offered({ ...STALE, desktopUpdate: APP.version })).toEqual(APP);
    expect(await offered({ ...CURRENT, desktopUpdate: null }, `app`)).toEqual(APP);
});

// A grammar or a viewer that failed to fetch stays failed for the life of the document: only a reload repairs it.
it(`offers the repair of an incomplete bundle, unless an update asks for the same click`, async () => {
    expect(await offered(CURRENT, `incomplete`)).toEqual({ kind: `incomplete` });
    expect(await offered(STALE, `incomplete`)).toEqual({ kind: `web` });
});

it(`forgets a dismissal as soon as something else is on the table`, async () => {
    expect(await offered({ ...CURRENT, desktopUpdate: null }, `app`, `dismiss`)).toBeUndefined();
    expect(await offered({ ...CURRENT, desktopUpdate: null }, `app`, `dismiss`, `newer app`)).toEqual({ kind: `app`, version: `1.215.0` });
    expect(await offered(CURRENT, `incomplete`, `dismiss`, `app`)).toEqual(APP);
});

// A local window runs the bundle the app ships with, and the app refuses a restart asked from it.
it(`offers a local window neither a newer deploy nor a downloaded app, but still the repair of its own bundle`, async () => {
    expect(await offered({ ...STALE, desktopUpdate: APP.version, local: true }, `newer app`)).toBeUndefined();
    expect(await offered({ ...STALE, local: true }, `incomplete`)).toEqual({ kind: `incomplete` });
});

it(`leaves a note that the reload it takes was an update's`, async () => {
    const reload = jest.fn();
    stubGlobal(`location`, { reload });
    const update = (await load(STALE)).useAppUpdate();
    await settled();
    update.take();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(takeReloadReason()).toBe(`update`);
});

// Asking every fifteen minutes is the page's business only while something reads the offer, and only until there is one.
describe(`the clock`, () => {
    const QUARTER_HOUR = 15 * 60 * 1000;
    const reading = async (options: Parameters<typeof load>[0]) => {
        const { useAppUpdate } = await load(options);
        let asked = 0;
        stubGlobal(`fetch`, async () => {
            asked += 1;
            return { ok: true, json: async () => options.deployed };
        });
        jest.useFakeTimers();
        const scopes = [effectScope(), effectScope()];
        for (const scope of scopes) {
            scope.run(() => useAppUpdate());
        }
        await settled();
        const askedAfter = async (ms: number): Promise<number> => {
            await advanceTimersByTimeAsync(ms);
            return asked;
        };
        return { scopes, askedAfter };
    };
    afterEach(() => {
        jest.useRealTimers();
    });

    it(`stops asking once the last scope reading the offer is gone`, async () => {
        const { scopes, askedAfter } = await reading(CURRENT);
        expect(await askedAfter(QUARTER_HOUR)).toBe(2);
        scopes[0]?.stop();
        expect(await askedAfter(QUARTER_HOUR)).toBe(3);
        scopes[1]?.stop();
        expect(await askedAfter(2 * QUARTER_HOUR)).toBe(3);
    });

    it(`stops asking once a deploy has moved, since a later one is the same reload`, async () => {
        const { scopes, askedAfter } = await reading(STALE);
        expect(await askedAfter(2 * QUARTER_HOUR)).toBe(1);
        scopes.forEach((scope) => scope.stop());
    });
});

// Whoever did not choose to be asked at once is asked for nothing until it cannot wait.
describe(`while updates wait for the reader to be away`, () => {
    const QUIET = { ...STALE, pace: `away` } as const;

    it(`offers no newer deploy, and says one waits`, async () => {
        const { useAppUpdate, waitingQuietly } = await load(QUIET);
        const { offer } = useAppUpdate();
        await settled();
        expect(offer.value).toBeUndefined();
        expect(waitingQuietly.value).toBe(true);
        pace.value = `asap`;
        expect([offer.value, waitingQuietly.value]).toEqual([{ kind: `web` }, false]);
    });

    it(`still offers the repair of a page missing a piece, which no waiting mends`, async () => {
        expect(await offered(QUIET, `incomplete`)).toEqual({ kind: `incomplete` });
    });

    it(`takes back the app's offer when the app does`, async () => {
        const { useAppUpdate } = await load({ ...CURRENT, pace: `away`, desktopUpdate: APP.version });
        const { offer } = useAppUpdate();
        expect(offer.value).toEqual(APP);
        window.dispatchEvent(new CustomEvent(`intentic-desktop-update`, { detail: { version: `` } }));
        expect(offer.value).toBeUndefined();
    });

    // `leave` is the last release to be left at once: that one and those before it, and none after.
    it.each<[string | undefined, string, { readonly kind: `web` } | undefined]>([
        [`1.213.0`, `1.214.0`, { kind: `web` }],
        [`1.214.0`, `1.214.0`, { kind: `web` }],
        [`1.215.0`, `1.214.0`, undefined],
        [`1.214.0`, `0.0.0`, undefined],
        [`1.214.0`, `soon`, undefined],
        [undefined, `1.214.0`, undefined],
    ])(`a page of release %s, told to leave %s, is offered %j`, async (release, leave, offer) => {
        expect(await offered({ ...QUIET, ...(release === undefined ? {} : { release }), deployed: { buildId: NEWER, leave } })).toEqual(offer);
    });

    it(`offers it after all once it has waited a week, having gone on asking meanwhile`, async () => {
        const { useAppUpdate, OFFERED_AFTER_MS } = await load(QUIET);
        jest.useFakeTimers();
        const { offer } = useAppUpdate();
        await settled();
        await advanceTimersByTimeAsync(OFFERED_AFTER_MS - 60 * 60 * 1000);
        expect(offer.value).toBeUndefined();
        await advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
        expect(offer.value).toEqual({ kind: `web` });
        jest.useRealTimers();
    });

    const reloading = async (options: Parameters<typeof load>[0]) => {
        const reload = jest.fn();
        const update = await load(options);
        stubGlobal(`location`, { reload });
        update.useAppUpdate();
        await settled();
        return { ...update, reload };
    };

    it(`reloads for a build once in a tab, and says the reload was its own`, async () => {
        const { takeQuietly, reload } = await reloading(QUIET);
        expect(await takeQuietly(() => true)).toBe(true);
        expect(takeReloadReason()).toBe(`quiet-update`);
        // The page that comes back is still on the old build: a proxy serves it, and another reload would bring the same.
        const again = await reloading(QUIET);
        expect(await again.takeQuietly(() => true)).toBe(false);
        expect(again.updatedQuietly()).toBe(false);
        expect(reload).toHaveBeenCalledTimes(1);
        expect(again.reload).not.toHaveBeenCalled();
        // A later build is another matter, and a page that arrives on the one it left for knows how it came.
        expect(await (await reloading({ ...QUIET, deployed: { buildId: `1740000000000` } })).takeQuietly(() => true)).toBe(true);
        expect((await load({ ...CURRENT, running: `1740000000000` })).updatedQuietly()).toBe(true);
    });

    it(`stays where it is when the host does not answer, the build came back, or the reader did`, async () => {
        const offline = await reloading(QUIET);
        stubGlobal(`fetch`, () => Promise.reject(new TypeError(`offline`)));
        expect(await offline.takeQuietly(() => true)).toBe(false);
        expect(offline.waitingQuietly.value).toBe(true);

        const rolledBack = await reloading(QUIET);
        stubGlobal(`fetch`, async () => ({ ok: true, json: async () => ({ buildId: OLDER }) }));
        expect(await rolledBack.takeQuietly(() => true)).toBe(false);
        expect(rolledBack.waitingQuietly.value).toBe(false);

        const back = await reloading(QUIET);
        expect(await back.takeQuietly(() => false)).toBe(false);
        expect([offline.reload, rolledBack.reload, back.reload].flatMap((reload) => reload.mock.calls)).toEqual([]);
    });
});
