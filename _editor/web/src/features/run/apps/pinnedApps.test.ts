import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { AppsState, InstalledApp } from "@intentic/sandbox-contract/schemas/native-apps";
import { nextTick, ref } from "vue";
import type { DesktopSandboxApp } from "../../../app/environments/presence/desktopApps";
import { sandboxScopeOf } from "../../../client/sandbox/scope/sandboxScopeOf";
import { SANDBOX_LIST_KEY } from "../../../client/sandbox/useSandbox";
import { queryClient, UNPERSISTED } from "../../../lib/queryPersistence";
import { pinnedSandboxes } from "../../../models/home/pinnedSandboxes";
import { inSetup } from "../../../testing/inSetup";
import { sandboxSummary } from "../../../testing/sandboxSummary";
import { drawnMark, followPinnedApps, offeredApps } from "./pinnedApps";

// WHAT A NEW TAB OF INTENTIC BROWSER'S IS TOLD of the sandboxes this person pinned: their apps, drawn as a page that can
// fetch nothing draws them.

const installed = (key: string, over: Partial<InstalledApp> = {}): InstalledApp => ({
    key: `debian:${key}`,
    place: `sandbox`,
    source: `debian`,
    build: `linux`,
    name: key.toUpperCase(),
    mark: { color: `#123456` },
    running: false,
    opens: `browsers`,
    removable: true,
    ...over,
});
const having = (...apps: InstalledApp[]): AppsState => ({ places: [], listings: [], fits: [], installed: apps, jobs: [], sources: [] });

const fetched = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = fetched;
});

it(`offers what is installed in the sandbox itself, and names the desktop for a reader who is not at its computer`, async () => {
    const state = having(installed(`gimp`, { running: true }), installed(`game`, { opens: `screen` }), installed(`winword`, { place: `device:pc`, opens: `device` }));
    const mark = { color: `#123456` };
    const gimp = { key: `debian:gimp`, name: `GIMP`, mark, running: true };
    const game = { key: `debian:game`, name: `GAME`, mark, running: false };
    expect(await offeredApps(state, true)).toEqual([gimp, game]);
    expect(await offeredApps(state, false)).toEqual([gimp, { ...game, where: `desktop` }]);
});

it(`draws a glyph as a picture of itself on its tile, and a letter where there is none to have`, async () => {
    globalThis.fetch = Object.assign(
        async (asked: Parameters<typeof fetch>[0]) =>
            String(asked).endsWith(`/gimp`)
                ? new Response(`<svg fill="#5C5543" role="img" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><title>GIMP</title><path d="M1 2h3"/></svg>`)
                : new Response(`no such brand`, { status: 404 }),
        fetched,
    );
    const { image, ...rest } = await drawnMark({ slug: `gimp`, color: `#5c5543`, dark: true });
    expect(rest).toEqual({ color: `#5c5543`, dark: true });
    const svg = decodeURIComponent((image ?? ``).replace(`data:image/svg+xml,`, ``));
    const picture = new DOMParser().parseFromString(svg, `image/svg+xml`);
    expect(picture.querySelector(`rect`)?.getAttribute(`fill`)).toBe(`#5c5543`);
    expect(picture.querySelector(`path`)?.getAttribute(`d`)).toBe(`M1 2h3`);
    expect(picture.querySelector(`svg svg`)?.getAttribute(`viewBox`)).toBe(`0 0 24 24`);
    expect(svg).not.toContain(`<title>`);
    expect(await drawnMark({ slug: `nobodys`, color: `#123456` })).toEqual({ color: `#123456` });
    // A picture of its own is that, whatever its slug.
    const own = `data:image/png;base64,AAAA`;
    expect(await drawnMark({ slug: `gimp`, color: `#123456`, image: own })).toEqual({ color: `#123456`, image: own });
});

it(`tells of each pinned sandbox that is listed, again as one is pinned, and of no other`, async () => {
    const has = (id: string, ...apps: InstalledApp[]): void =>
        void queryClient.setQueryData(sandboxScopeOf(id).key(`nativeApps.state`, undefined, UNPERSISTED), having(...apps));
    has(`a`, installed(`gimp`));
    has(`b`, installed(`code`));
    queryClient.setQueryData(SANDBOX_LIST_KEY, [sandboxSummary({ id: `a` }), sandboxSummary({ id: `b` })]);
    pinnedSandboxes.value = [`a`, `gone`];
    const told: [string, string[]][] = [];
    const mounted = inSetup(() =>
        followPinnedApps({ shown: ref(true), everyMs: 60_000 }, (id: string, apps: readonly DesktopSandboxApp[]) => void told.push([id, apps.map(({ name }) => name)])),
    );
    await waitFor(() => expect(told).toEqual([[`a`, [`GIMP`]]]));
    pinnedSandboxes.value = [`a`, `b`];
    await nextTick();
    await waitFor(() => expect(told.at(-1)).toEqual([`b`, [`CODE`]]));
    mounted.stop();
    pinnedSandboxes.value = [];
    queryClient.clear();
});

it(`tells of the sandbox this PC came with, once it is there, whatever is pinned`, async () => {
    const say = (own: object | undefined): void => {
        Object.assign(window, { __INTENTIC_OWN_SANDBOX__: own });
        window.dispatchEvent(new Event(`intentic-own-sandbox`));
    };
    queryClient.setQueryData(sandboxScopeOf(`own1`).key(`nativeApps.state`, undefined, UNPERSISTED), having(installed(`gimp`)));
    queryClient.setQueryData(SANDBOX_LIST_KEY, [sandboxSummary({ id: `own1` })]);
    say({ id: `own1`, name: `Office PC`, making: { share: 0.5 } });
    const told: string[] = [];
    const mounted = inSetup(() => followPinnedApps({ shown: ref(true), everyMs: 60_000 }, (id: string) => void told.push(id)));
    await nextTick();
    expect(told).toEqual([]);
    say({ id: `own1`, name: `Office PC` });
    await waitFor(() => expect(told).toEqual([`own1`]));
    mounted.stop();
    say(undefined);
    queryClient.clear();
});
