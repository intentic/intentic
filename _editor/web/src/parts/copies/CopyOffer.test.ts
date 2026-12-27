// The one line a new sandbox carries: whose it could be like, gone for good once it is put away, and how far the copy is
// while one goes.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { CopiesState } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { nextTick, ref } from "vue";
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
const served = ref(true);
jest.doMock(`../../client/sandbox/useDaemonRoutes`, () => ({ ...routesOriginal, computerAgents: ref(false), supportsRoute: () => served.value }));
jest.doMock(`vue-router`, () => ({ ...vueRouterOriginal, RouterLink: RouterLinkStub as never }));

const { queryClient } = await import("../../lib/queryPersistence");
const { default: CopyOffer } = await import("./CopyOffer.vue");

const mount = mounting();
const show = () => mount(CopyOffer, {}, { plugins: [(app) => app.use(VueQueryPlugin, { queryClient })] });
const line = (page: HTMLElement): string | undefined => page.querySelector(`[data-copy-offer]`)?.textContent?.trim();

beforeEach(() => {
    state = { jobs: [] };
    served.value = true;
    sandboxes.value = [HERE, row(`marta`, `Marta`)];
    queryClient.clear();
});

it(`says how far a copy is while it goes, and nothing once it ended`, async () => {
    const job = { id: `j1`, phase: `running`, from: { sandboxId: `marta`, name: `Marta` }, startedAt: 1, progress: { done: 1, total: 4 }, items: [] };
    state = { jobs: [job as never] };
    const going = show();
    await waitFor(() => expect(line(going)).toBe(`Copying from Marta, 25%`));
    mount.unmount();

    queryClient.clear();
    state = { jobs: [{ ...job, phase: `done`, endedAt: 2 } as never] };
    const ended = show();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(line(ended)).toBeUndefined();
});

it(`offers nothing where there is nothing to copy from, or no way to`, async () => {
    sandboxes.value = [HERE];
    expect(line(show())).toBeUndefined();
    mount.unmount();
    sandboxes.value = [HERE, row(`marta`, `Marta`)];
    served.value = false;
    expect(line(show())).toBeUndefined();
});

it(`offers the person's other sandbox, and never again once put away`, async () => {
    const page = show();
    await waitFor(() => expect(line(page)).toContain(`Make this sandbox like Marta`));
    page.querySelector<HTMLButtonElement>(`button[aria-label="Dismiss"]`)?.click();
    await nextTick();
    expect(line(page)).toBeUndefined();
    mount.unmount();
    const later = show();
    await nextTick();
    expect(line(later)).toBeUndefined();
});
