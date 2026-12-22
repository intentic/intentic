import "@intentic/testing/dom";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { waitFor } from "@intentic/testing/bun";
import { createApp, defineComponent, h, ref } from "vue";
import type { SandboxSummary } from "@intentic/api-contract";
import type { MembersRoster } from "@intentic/sandbox-contract/schemas/members";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";

const active = ref<SandboxSummary | undefined>({ id: `sbx-1`, name: `Guest`, image: null, lastSeenAt: null, tier: `owner` } as SandboxSummary);
const reachable = ref(true);
jest.doMock("../../client/sandbox/useSandbox", () => ({ useSandbox: () => ({ active, reachable }) }));

const roster = jest.fn<() => Promise<MembersRoster>>();
// allow(editor-module-mock): the member list is read through the plain client of the sandbox on screen; only the daemon stands in.
jest.doMock("../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ members: { list: () => roster() } }) }));

const { queryClient } = await import("../../lib/queryPersistence");
const { useSandboxSharedAccess } = await import("./useSandboxSharedAccess");

let app: ReturnType<typeof createApp> | undefined;

const mounted = (): ReturnType<typeof useSandboxSharedAccess> => {
    app?.unmount();
    let result!: ReturnType<typeof useSandboxSharedAccess>;
    app = createApp(
        defineComponent({
            setup() {
                result = useSandboxSharedAccess();
                return () => h(`div`);
            },
        }),
    );
    app.use(VueQueryPlugin, { queryClient });
    app.mount(document.createElement(`div`));
    return result;
};

beforeEach(() => {
    // Unmounted and cleared, not reset: reset refetches whatever is still observing, which answered from the previous
    // test's mock and left a read this test then finds fresh (staleTime) and never re-runs.
    app?.unmount();
    app = undefined;
    queryClient.clear();
    active.value = { id: `sbx-1`, name: `Guest`, image: null, lastSeenAt: null, tier: `owner` } as SandboxSummary;
    roster.mockReset();
    roster.mockResolvedValue({ members: [], owner: `owner@example.com` });
});

describe("useSandboxSharedAccess", () => {
    it("is false for an owner alone on the roster", async () => {
        const { sharedAccess } = mounted();
        await waitFor(() => expect(sharedAccess.value).toBe(false));
    });

    it("is true once the owner has granted someone else access", async () => {
        roster.mockResolvedValue({
            members: [{ email: `guest@example.com`, tier: `collaborator` }],
            owner: `owner@example.com`,
        });
        const { sharedAccess } = mounted();
        await waitFor(() => expect(sharedAccess.value).toBe(true));
    });

    it("is true for a member, since the roster already names someone besides them", () => {
        active.value = { id: `sbx-1`, name: `Guest`, image: null, lastSeenAt: null, tier: `collaborator` } as SandboxSummary;
        const { sharedAccess } = mounted();
        expect(sharedAccess.value).toBe(true);
    });
});

// Neither the sandbox list nor the members read survives a reload, so the board used to open without its Everyone/Mine
// row and grow it a moment later, shifting every card: the last answer stands in until this one arrives.
describe("before the answer arrives", () => {
    it("stands on the last answer for this sandbox, and remembers the new one", async () => {
        localStorage.setItem(`intentic.sharedAccess.sbx-1`, `1`);
        const { activeSandboxId } = await import("../../app/storage/activeSandbox");
        activeSandboxId.value = `sbx-1`;
        active.value = undefined;
        const { sharedAccess } = mounted();
        expect(sharedAccess.value).toBe(true);

        // SAFETY: the same summary the suite's beforeEach seeds; the composable reads only its tier.
        active.value = { id: `sbx-1`, name: `Guest`, image: null, lastSeenAt: null, tier: `owner` } as SandboxSummary;
        await waitFor(() => expect(sharedAccess.value).toBe(false));
        expect(localStorage.getItem(`intentic.sharedAccess.sbx-1`)).toBe(`0`);
    });
});
