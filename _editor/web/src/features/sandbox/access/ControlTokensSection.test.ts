import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { computed, nextTick, ref } from "vue";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { mounting } from "../../../testing/mounting";

const TOKENS = [
    { id: `ct-1`, label: `nightly`, scope: `read` as const, createdAt: 1 },
    { id: `ct-2`, label: `deploys`, scope: `land` as const, createdAt: 2 },
];
const revoke = jest.fn(async (_input: { id: string }) => ({ ok: true as const }));
// allow(editor-module-mock): the section reads and presses through the plain client of the sandbox on screen; only the daemon stands in.
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({
    sandboxRpc: fakeSandboxRpc({ controlTokens: { list: async () => ({ tokens: TOKENS }), revoke } }),
}));
jest.doMock("../../../client/sandbox/useSandbox", () => ({
    useSandbox: () => ({ active: computed(() => ({ id: `s1`, name: `work`, tier: `owner` })), daemonUrl: ref(`https://sandbox-1.example`) }),
}));
jest.doMock("../../../client/sandbox/useTier", () => ({ useTier: () => ({ canShip: ref(true) }) }));
jest.doMock("./profiles/useServices", () => ({ useServices: () => ({ available: ref(false), labelOf: (id: string) => id }) }));
const { default: ControlTokensSection } = await import("./ControlTokensSection.vue");

const mount = mounting();
const dialog = (): HTMLElement | null => document.body.querySelector<HTMLElement>(`[role="alertdialog"], [role="dialog"]`);
const press = async (within: ParentNode | null, label: string): Promise<void> => {
    [...(within?.querySelectorAll(`button`) ?? [])].find((button) => button.textContent?.trim() === label)?.click();
    await nextTick();
};

// Until 2026-12-25 the press revoked at once, where the account's own list asked.
it(`asks before a token is revoked, and revokes the one asked about only on a yes`, async () => {
    const page = mount(ControlTokensSection, {}, { plugins: [(app) => app.use(PrimeVue)] });
    await waitFor(() => expect(page.textContent).toContain(`nightly`));

    await press(page, `Revoke`);
    expect(dialog()?.textContent).toContain(`nightly`);
    expect(revoke).not.toHaveBeenCalled();

    await press(dialog(), `Cancel`);
    await waitFor(() => expect(dialog()).toBeNull());
    expect(revoke).not.toHaveBeenCalled();

    await press(page, `Revoke`);
    await press(dialog(), `Revoke`);
    await waitFor(() => expect(revoke.mock.calls).toEqual([[{ id: `ct-1` }]]));
});
