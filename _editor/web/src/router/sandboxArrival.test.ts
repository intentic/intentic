import type { SandboxSummary } from "@intentic/api-contract";
import { createMemoryHistory, createRouter, type RouteLocationNormalized } from "vue-router";
import { sandboxSummary } from "../testing/sandboxSummary";
import { type ArrivalRail, arriveOnSandbox, type SandboxArrivalHost } from "./sandboxArrival";

// The desktop app opens the workspace on one sandbox with `/?sandbox=<id>`. Against a real router in the shell's own
// shape, whose bare address is Home: a sandbox the account lists is selected and the link lands inside it, and an id it
// does not list changes nothing but the address.
const nothing = { render: () => null };
const stage = (rows: readonly SandboxSummary[], over: Partial<SandboxArrivalHost> = {}) => {
    const select = jest.fn();
    const missing = jest.fn();
    const scope = jest.fn();
    const list = jest.fn(async () => rows);
    const landing = jest.fn((id: string, rail: ArrivalRail) =>
        rail === `unrolled` ? `/home` : rows.find((row) => row.id === id)?.tier === `guest` ? `/chat` : `/agents`,
    );
    const sandbox: SandboxArrivalHost = { list, select, missing, scope, landing, ...over };
    return {
        list,
        // Where a link lands, and what it did on the way there. Each on a router of its own, since the guard runs only as the shell is entered.
        arrive: async (path: string) => {
            const router = createRouter({
                history: createMemoryHistory(),
                routes: [
                    {
                        path: `/`,
                        component: nothing,
                        beforeEnter: [(to: RouteLocationNormalized) => arriveOnSandbox(to, sandbox)],
                        children: [
                            { path: ``, redirect: `/home` },
                            ...[`home`, `agents`, `chat`, `workspace`].map((page) => ({ path: page, component: nothing })),
                        ],
                    },
                ],
            });
            await router.push(path);
            return {
                at: router.currentRoute.value.fullPath,
                selected: select.mock.calls.flat(),
                missing: missing.mock.calls.length,
                scoped: scope.mock.calls.flat(),
            };
        },
    };
};

const MINE = sandboxSummary({ id: `mine`, lastSeenAt: `2026-09-23T10:00:00Z` });
const PROJECT = sandboxSummary({ id: `project`, lastSeenAt: `2026-09-28T10:00:00Z` });
const SHARED = sandboxSummary({ id: `shared`, tier: `guest`, token: null, lastSeenAt: `2026-09-28T10:00:00Z` });
const QUIET = { selected: [], missing: 0, scoped: [] };

it.each([
    // A page the link names is kept, and only the arrival's own words leave the address.
    [`/workspace?sandbox=project&rail=unrolled&focus=a1#top`, { ...QUIET, at: `/workspace?focus=a1#top`, selected: [`project`] }],
    // The bare address opens the named sandbox's own first screen, not Home: a guest's is its chat.
    [`/?sandbox=project&focus=a1`, { ...QUIET, at: `/agents?focus=a1`, selected: [`project`] }],
    [`/?sandbox=shared`, { ...QUIET, at: `/chat`, selected: [`shared`] }],
    // Picked on This computer's rail while it is unrolled onto every sandbox (switcherPlace.ts).
    [`/?sandbox=project&rail=unrolled`, { ...QUIET, at: `/home`, selected: [`project`] }],
    [`/?sandbox=project&rail=sideways`, { ...QUIET, at: `/agents`, selected: [`project`] }],
    // A row removed since the local window listed it: the reader is told why they are on another one.
    [`/?sandbox=someone-elses&project=app&focus=a1`, { ...QUIET, at: `/home?focus=a1`, missing: 1 }],
    // vue-router hands a repeated key back as an array, which is no one sandbox's id.
    [`/workspace?sandbox=mine&sandbox=project`, { ...QUIET, at: `/workspace` }],
    // A project's sandbox opened from the folder's own window opens on that folder (2026-10-05), if a folder can be called that.
    [`/?sandbox=project&project=test-remove-me`, { ...QUIET, at: `/agents`, selected: [`project`], scoped: [`project`, `test-remove-me`] }],
    [`/?sandbox=project&project=..%2Fetc`, { ...QUIET, at: `/agents`, selected: [`project`] }],
])(`%s`, async (link, arrived) => {
    expect(await stage([MINE, PROJECT, SHARED]).arrive(link)).toEqual(arrived);
});

// A list past its cache asked of the platform kept the sandbox left on screen for a round trip under the press on another.
it(`takes the sandbox from the list it holds, asking the platform only for one it does not`, async () => {
    const { arrive, list } = stage([MINE, PROJECT], { held: () => [MINE] });
    await arrive(`/workspace?focus=a1`);
    await arrive(`/?sandbox=mine`);
    expect(list).not.toHaveBeenCalled();
    await arrive(`/?sandbox=project`);
    expect(list).toHaveBeenCalledTimes(1);
});

// The desktop app makes a folder's sandbox itself, so the page's list (kept for half a minute) may not hold it yet when
// the folder's window opens it.
it(`looks once more, past the cache, for a sandbox made since the account's were listed`, async () => {
    const refresh = jest.fn(async () => [MINE, PROJECT]);
    const { arrive } = stage([MINE], { refresh });
    expect(await arrive(`/?sandbox=project`)).toMatchObject({ selected: [`project`], missing: 0 });
    await arrive(`/?sandbox=mine`);
    expect(refresh).toHaveBeenCalledTimes(1);
});
