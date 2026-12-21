import "@intentic/testing/dom";
import type { SandboxSummary } from "@intentic/api-contract";
import { stubGlobal, waitFor } from "@intentic/testing/bun";
import { vTooltip } from "@intentic/ui";
import { createApp, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import type { DesktopPresence } from "../app/environments/presence/desktopPresence";
import { LINK_HOST, type LocalHost } from "../app/environments/localHost";
import { queryClient } from "../lib/queryPersistence";
import { sandboxSummary } from "../testing/sandboxSummary";

// THIS COMPUTER'S RAIL, UNROLLED, WEARS WHAT THE WORKSPACE'S DID (2026-12-21, the owner: a press on This computer lost
// which sandboxes were asleep or awake). Its tiles are drawn from two lists, the app's record and then the platform's, and
// the dot, the count and the words must be on both.

// The platform's answer to the window's ask for the account's sandboxes, held until a test gives it.
let answer = Promise.withResolvers<readonly SandboxSummary[]>();
stubGlobal(`fetch`, async () => Response.json({ sandboxes: await answer.promise }));

const told = ref<readonly DesktopPresence[]>([]);
const NAMES = [`shop`, `research`, `kasia`];
const host: LocalHost = {
    ...LINK_HOST,
    presence: told,
    roster: () => Promise.resolve({ account: null, sandboxes: NAMES.map((id) => ({ id, name: id, place: `own`, shared: false })) }),
};
window.__INTENTIC_LOCAL__ = { daemonUrl: `http://127.0.0.1:47148`, token: `t`, id: `f1`, name: `Taxes`, path: `/home/ada/Taxes` };
window.__INTENTIC_LOCAL_HOST__ = host;

const { default: LocalMasterRail } = await import("./LocalMasterRail.vue");
const { readLocalRoster } = await import("../features/sandbox/gates/localRoster");
const { recordedUntilListed, resetFolderPlace } = await import("../features/sandbox/gates/switcherPlace");

const mount = () => {
    const at = document.createElement(`div`);
    document.body.append(at);
    const app = createApp(LocalMasterRail);
    app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:any(.*)*`, component: { render: () => null } }] }));
    app.directive(`tooltip`, vTooltip);
    app.mount(at);
    // Each sandbox's tile: its dot, its count, and what it says out loud.
    const tiles = () =>
        [...at.querySelectorAll<HTMLElement>(`[data-rail-key^="sandbox:"]`)].map((tile) => ({
            dot: tile.querySelector<HTMLElement>(`[data-presence]`)?.dataset[`presence`],
            count: tile.querySelector(`.ui-badge`)?.textContent.trim(),
            says: tile.getAttribute(`aria-label`),
        }));
    const stopped = (): void => {
        app.unmount();
        at.remove();
    };
    return { tiles, stop: stopped };
};

let stop = (): void => undefined;
afterEach(async () => {
    stop();
    // An ask a test left unanswered ends here, so the next test's window makes its own.
    answer.resolve([]);
    await waitFor(() => {
        if (queryClient.isFetching() > 0) {
            throw new Error(`the list is still being asked for`);
        }
    });
    answer = Promise.withResolvers();
    queryClient.clear();
    resetFolderPlace();
    told.value = [];
});

it(`draws each sandbox as the workspace last read it, from the app's record and then from the list`, async () => {
    told.value = [
        { id: `shop`, presence: `working`, needsYou: 0, working: 2 },
        { id: `research`, presence: `awake`, needsYou: 3, working: 0 },
        { id: `kasia`, presence: `asleep` },
    ];
    await readLocalRoster();
    const rail = mount();
    stop = rail.stop;
    const drawn = [
        { dot: `working`, count: undefined, says: `shop · 2 agents working · Your own machine` },
        { dot: `awake`, count: `3`, says: `research · 3 need you · awake · Your own machine` },
        { dot: undefined, count: undefined, says: `kasia · asleep · Your own machine` },
    ];
    expect(rail.tiles()).toEqual(drawn);

    expect(recordedUntilListed()).toHaveLength(NAMES.length);
    answer.resolve(NAMES.map((id) => sandboxSummary({ id, lastSeenAt: `2026-12-21T08:00:00Z` })));
    await waitFor(() => expect(recordedUntilListed()).toBe(undefined));
    await nextTick();
    expect(rail.tiles()).toEqual(drawn);
});

it(`follows a sandbox falling asleep while the rail is up`, async () => {
    told.value = [{ id: `shop`, presence: `awake`, needsYou: 0, working: 0 }];
    await readLocalRoster();
    const rail = mount();
    stop = rail.stop;
    expect(rail.tiles().map((tile) => tile.dot)).toEqual([`awake`, undefined, undefined]);

    told.value = [{ id: `shop`, presence: `asleep` }, { id: `research`, presence: `awake` }];
    await nextTick();
    expect(rail.tiles().map((tile) => tile.dot)).toEqual([undefined, `awake`, undefined]);
});
