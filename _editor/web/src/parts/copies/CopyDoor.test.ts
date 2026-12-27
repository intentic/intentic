// The row on Environment that opens the copy page: whose things there are to bring, how a copy stands without opening it,
// and nothing at all where there is nothing behind it.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { CopiesState, CopyJob, CopyJobItem } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { ref } from "vue";
import * as vueRouterOriginal from "vue-router";
import * as routesOriginal from "../../client/sandbox/useDaemonRoutes";
import { mounting } from "../../testing/mounting";
import { RouterLinkStub } from "../../testing/routerLinkStub";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";
import { sandboxSummary } from "../../testing/sandboxSummary";

let state: CopiesState = { jobs: [] };
jest.doMock(`../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ copies: { state: async () => state } as never }) }));

const row = (id: string, name: string) => sandboxSummary({ id, name, lastSeenAt: `2026-12-27T08:00:00Z`, daemonUrl: `https://${id}.example.com` });
const HERE = row(`here`, `Office PC`);
const sandboxes = ref([HERE, row(`marta`, `Marta`)]);
jest.doMock(`../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ sandboxes, activeSandboxId: ref(`here`), active: ref(HERE), reachable: ref(true) }),
}));
const canShip = ref(true);
jest.doMock(`../../client/sandbox/useTier`, () => ({ useTier: () => ({ canShip }) }));
jest.doMock(`../../client/sandbox/useDaemonRoutes`, () => ({ ...routesOriginal, supportsRoute: () => true }));
jest.doMock(`vue-router`, () => ({ ...vueRouterOriginal, RouterLink: RouterLinkStub as never }));

const { queryClient } = await import("../../lib/queryPersistence");
const { default: CopyDoor } = await import("./CopyDoor.vue");

const mount = mounting();
const show = (advanced = false) => mount(CopyDoor, { advanced }, { plugins: [(app) => app.use(VueQueryPlugin, { queryClient })] });
const said = (page: HTMLElement): string => (page.querySelector(`[data-copy-door]`)?.textContent ?? ``).replaceAll(/\s+/gu, ` `).trim();

const thing = (id: string, over: Partial<CopyJobItem>): CopyJobItem => ({ id, kind: `app`, label: id, phase: `done`, undoable: false, ...over }) as CopyJobItem;
const job = (over: Partial<CopyJob>): CopyJob =>
    ({ id: `j1`, phase: `running`, from: { sandboxId: `marta`, name: `Marta` }, startedAt: 1, progress: { done: 1, total: 4 }, items: [], ...over }) as CopyJob;

beforeEach(() => {
    state = { jobs: [] };
    canShip.value = true;
    sandboxes.value = [HERE, row(`marta`, `Marta`)];
    queryClient.clear();
});

it(`names the sandboxes there are to copy from`, () => {
    expect(said(show())).toContain(`Apps, accounts, files and settings from Marta`);
    mount.unmount();
    sandboxes.value = [HERE, ...[`Marta`, `Laptop`, `Home`, `Lab`].map((name) => row(name.toLowerCase(), name))];
    expect(said(show())).toContain(`from Marta, Laptop, Home and 1 more`);
});

it(`says how far a copy is while it goes`, async () => {
    state = { jobs: [job({ items: [thing(`a`, {}), thing(`b`, { phase: `copying` })] })] };
    const page = show();
    await waitFor(() => expect(said(page)).toContain(`Copying from Marta`));
    expect(said(page)).toContain(`1 of 2 things`);
    expect(page.querySelector(`[aria-valuetext="25%"]`)).not.toBeNull();
});

it(`counts what a copy left for the person, a failure and a step of theirs alike`, async () => {
    const items = [thing(`a`, {}), thing(`b`, { next: { kind: `sign-in` } }), thing(`c`, { phase: `failed`, error: `No` })];
    state = { jobs: [job({ phase: `done`, endedAt: 2, items })] };
    const page = show();
    await waitFor(() => expect(said(page)).toContain(`Copied from Marta`));
    expect(said(page)).toContain(`2 things are here · 2 left to do`);
});

it(`draws nothing with no other sandbox to copy from, and the way in from a file on Advanced`, () => {
    sandboxes.value = [HERE];
    expect(show().querySelector(`a`)).toBeNull();
    mount.unmount();
    const links = [...show(true).querySelectorAll(`a`)];
    expect(links.map((link) => link.textContent?.trim())).toEqual([`Copy from a file or another assistant`]);
});

it(`draws nothing for someone the copy page is not for`, () => {
    canShip.value = false;
    expect(show(true).querySelector(`a`)).toBeNull();
});
