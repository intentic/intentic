// Pins the page's URL as its state: every move's next address (in the frame and sandbox it was made from) and whether it
// is a history stop, what survives leaving a tile, and what the page reads off the URL (the open tile, the connection
// being edited, the slice, the walk), including the bounce off a tile slug nothing answers to.
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { CAPABILITY_CATALOG, type CapabilityCatalogEntry } from "@intentic/capability-catalog";
import { homePath, insidePath, type LinkQuery, page as pages } from "@intentic/sandbox-contract/app-routes";
import { type EffectScope, effectScope, nextTick, reactive, ref } from "vue";
import { ADDING, type PageMove, type PageRoute, type PageStep, pageStep, SETUP, useCapabilityRoute } from "./capabilityRoute";

const BOX = `a1b2c3d4e5f6`;
// The page's address inside the sandbox, a tile open or none.
const at = (entry: string | undefined, query: LinkQuery): string => insidePath(BOX, pages.capabilities(entry, { query }));
// Mid-edit on the GitHub tile, filtered, inside the walk: every part of the query a move may carry or drop.
const FROM: PageRoute = {
    meta: { frame: `inside`, page: `capabilities` },
    params: { sandbox: BOX, entry: `github` },
    query: { category: `code`, q: `git`, edit: `github-ada`, setup: SETUP },
};
const KEPT = { category: `code`, q: `git`, edit: undefined, setup: SETUP };

describe(`a move from the URL as it stands`, () => {
    const cases: [PageMove, PageStep][] = [
        [
            { kind: `tile`, entry: `gitlab` },
            { how: `push`, to: at(`gitlab`, KEPT) },
        ],
        [{ kind: `back` }, { how: `push`, to: at(undefined, KEPT) }],
        [
            { kind: `edit`, id: `github` },
            { how: `replace`, to: at(`github`, { ...KEPT, edit: `github` }) },
        ],
        [
            { kind: `edit`, id: `` },
            { how: `replace`, to: at(`github`, KEPT) },
        ],
        [{ kind: `add` }, { how: `replace`, to: at(`github`, { ...KEPT, new: ADDING }) }],
        [
            { kind: `connection`, entry: `vpn`, connection: `office` },
            { how: `push`, to: at(`vpn`, { ...KEPT, edit: `office` }) },
        ],
        [
            { kind: `connection`, entry: `linux`, connection: `device:radarsu-rog` },
            { how: `push`, to: at(`linux`, { ...KEPT, device: `radarsu-rog` }) },
        ],
        [
            { kind: `filter`, key: `category`, value: `data` },
            { how: `replace`, to: at(undefined, { ...KEPT, category: `data` }) },
        ],
        [
            { kind: `filter`, key: `q`, value: `` },
            { how: `replace`, to: at(undefined, { ...KEPT, q: undefined }) },
        ],
        [
            { kind: `walk`, entry: `gitlab` },
            { how: `push`, to: at(`gitlab`, KEPT) },
        ],
        [{ kind: `finish` }, { how: `push`, to: at(undefined, { ...KEPT, setup: undefined }) }],
        [{ kind: `unknown` }, { how: `replace`, to: at(undefined, KEPT) }],
    ];
    for (const [move, step] of cases) {
        it(`${move.kind} ${JSON.stringify(move)}`, () => {
            expect(pageStep(FROM, move)).toStrictEqual(step);
        });
    }

    it(`starts the walk with its mark, from a URL that had none`, () => {
        expect(pageStep({ ...FROM, params: { sandbox: BOX }, query: { q: `git` } }, { kind: `walk`, entry: `gitlab` })).toStrictEqual({
            how: `push`,
            to: at(`gitlab`, { q: `git`, setup: SETUP }),
        });
    });

    it(`stays in Home's frame when the page is shown there`, () => {
        expect(pageStep({ ...FROM, meta: { frame: `home`, page: `capabilities` } }, { kind: `tile`, entry: `gitlab` })).toStrictEqual({
            how: `push`,
            to: homePath(BOX, pages.capabilities(`gitlab`, { query: KEPT })),
        });
    });
});

const catalogEntry = (id: string): CapabilityCatalogEntry => CAPABILITY_CATALOG.find((entry) => entry.id === id)!;
const instance = (id: string, kind: CapabilitySummary[`kind`], config: Record<string, string> = {}): CapabilitySummary => ({
    id,
    kind,
    status: { state: `active` },
    config,
    secrets: [],
});

const scopes: EffectScope[] = [];
afterEach(() => {
    for (const scope of scopes.splice(0)) {
        scope.stop();
    }
});

// The page over a live, reactive URL; `settled` is whether /extensions has answered.
const pageAt = (entry: string, query: Record<string, string> = {}, settled = true) => {
    const route = reactive<PageRoute>({ meta: FROM.meta, params: { sandbox: BOX, entry }, query });
    const router = { push: jest.fn(), replace: jest.fn() };
    const state = {
        entries: ref([catalogEntry(`vpn`), catalogEntry(`docker`)]),
        capabilities: ref([
            instance(`office`, `vpn`, { provider: `wireguard` }),
            instance(`home`, `vpn`, { provider: `fortinet` }),
            instance(`docker`, `docker`),
        ]),
        settled: ref(settled),
    };
    const scope = effectScope();
    scopes.push(scope);
    const page = scope.run(() => useCapabilityRoute({ route, router, ...state }))!;
    return { route, router, state, page };
};

// The list as it is read, changed and emptied while the page is open.
describe(`a tile whose list is moving`, () => {
    const tileOf = (query: Record<string, string>, read: boolean, emptied: boolean) => {
        const route = reactive<PageRoute>({ meta: FROM.meta, params: { sandbox: BOX, entry: `vpn` }, query });
        const router = { push: jest.fn(), replace: jest.fn() };
        const state = { capabilities: ref<CapabilitySummary[]>([]), read: ref(read), emptied: ref(emptied) };
        const scope = effectScope();
        scopes.push(scope);
        const page = scope.run(() => useCapabilityRoute({ route, router, entries: ref([catalogEntry(`vpn`)]), settled: ref(true), ...state }))!;
        return { router, state, page };
    };

    it(`opens a new connection's row over an empty list only once the list has been read`, () => {
        const { state, page } = tileOf({}, false, false);
        expect(page.adding.value).toBe(false);
        state.read.value = true;
        expect(page.adding.value).toBe(true);
    });

    it(`opens none by itself where the last connection was just taken away, until Add is pressed`, () => {
        expect(tileOf({}, true, true).page.adding.value).toBe(false);
        expect(tileOf({ new: `1` }, true, true).page.adding.value).toBe(true);
    });

    // A new connection of the same name used to open as the settings of the one just removed, half way through being made.
    it(`lets go of the open row's name once its connection is gone`, async () => {
        const { router, state, page } = tileOf({ edit: `office` }, true, false);
        state.capabilities.value = [instance(`office`, `vpn`, { provider: `wireguard` })];
        await nextTick();
        expect([page.editing.value?.id, router.replace.mock.calls.length]).toEqual([`office`, 0]);

        state.capabilities.value = [];
        await nextTick();
        expect(router.replace).toHaveBeenCalledTimes(1);
        expect(String(router.replace.mock.calls[0]?.[0])).not.toContain(`edit=`);
    });
});

describe(`what the page reads off its URL`, () => {
    it(`opens the tile the path names, over the connection the query names`, () => {
        const { page } = pageAt(`vpn`, { edit: `home` });

        expect(page.selected.value?.id).toBe(`vpn`);
        expect(page.selectedInstances.value.map((found) => found.id)).toEqual([`office`, `home`]);
        expect(page.soleInstance.value).toBeUndefined();
        expect(page.editing.value?.id).toBe(`home`);
    });

    it(`opens no row when the edited connection is gone, rather than a blank edit or a new one`, () => {
        const { page } = pageAt(`vpn`, { edit: `gone` });

        expect([page.editing.value, page.adding.value]).toEqual([undefined, false]);
    });

    it(`opens the new row on Add, for an arriving machine, and on a tile with nothing yet to list`, () => {
        expect(pageAt(`vpn`).page.adding.value).toBe(false);
        expect(pageAt(`vpn`, { new: ADDING }).page.adding.value).toBe(true);
        expect(pageAt(`vpn`, { device: `radarsu-rog` }).page.adding.value).toBe(true);
        const { page, state } = pageAt(`vpn`);
        state.capabilities.value = [];
        expect(page.adding.value).toBe(true);
        // A singleton tile's one connection is always the open one.
        expect(pageAt(`docker`, { new: ADDING }).page.adding.value).toBe(false);
    });

    it(`edits a singleton tile's one connection with no query at all`, () => {
        const { page } = pageAt(`docker`);

        expect(page.soleInstance.value?.id).toBe(`docker`);
        expect(page.editing.value?.id).toBe(`docker`);
    });

    it(`reads the slice, the filter, an arriving machine and the walk, and writes the filter back by replacing`, () => {
        const { page, router } = pageAt(``, { category: `servers`, q: `vpn`, device: `radarsu-rog`, setup: SETUP });

        expect([page.scope.value, page.search.value, page.device.value, page.walking.value]).toEqual([`servers`, `vpn`, `radarsu-rog`, true]);
        page.search.value = `ssh`;
        expect(router.replace.mock.calls).toEqual([
            [at(undefined, { category: `servers`, q: `ssh`, device: `radarsu-rog`, setup: SETUP })],
        ]);
        expect(pageAt(``, { q: [`a`, `b`] as never }).page.search.value).toBe(``);
    });

    it(`takes each gesture to its step`, () => {
        const { page, router } = pageAt(`vpn`, { edit: `office` });

        page.pick(catalogEntry(`docker`));
        page.back();
        page.openConnection(`vpn`, `home`);
        expect(router.push.mock.calls).toEqual([
            [at(`docker`, {})],
            [at(undefined, {})],
            [at(`vpn`, { edit: `home` })],
        ]);
        page.openEdit(`home`);
        page.stopEditing();
        page.startAdding();
        expect(router.replace.mock.calls).toEqual([
            [at(`vpn`, { edit: `home` })],
            [at(`vpn`, {})],
            [at(`vpn`, { edit: undefined, new: ADDING })],
        ]);
    });
});

describe(`a tile slug nothing answers to`, () => {
    it(`bounces to the grid once extensions have answered`, () => {
        const { router } = pageAt(`no-such-tile`, { q: `x` });

        expect(router.replace.mock.calls).toEqual([[at(undefined, { q: `x` })]]);
    });

    it(`waits for extensions first, since a deep-linked connector tile is unknown until they arrive`, async () => {
        const { router, state } = pageAt(`reddit`, {}, false);
        expect(router.replace.mock.calls).toEqual([]);

        state.settled.value = true;
        await nextTick();
        expect(router.replace.mock.calls).toEqual([[at(undefined, {})]]);
    });

    it(`leaves a known tile and the bare catalog alone`, () => {
        expect(pageAt(`vpn`).router.replace.mock.calls).toEqual([]);
        expect(pageAt(``).router.replace.mock.calls).toEqual([]);
    });
});
