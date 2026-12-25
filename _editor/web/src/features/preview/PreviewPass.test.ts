// `/preview-pass?url=`, where a guarded preview's "Continue to Intentic" lands: which sandbox it asks for a pass, and
// each way it stops short of sending the browser on (an address that is no preview's, a sandbox this account does not
// list, a refusal, a browser back too soon to have kept the last pass), said in place with a way on.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { mounting } from "../../testing/mounting";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";

const SANDBOX = `0123456789ab`;
const PREVIEW = `https://preview-shop-${SANDBOX}.example.test/cart`;

const previewPass = jest.fn(async (_input: { url: string }, _options?: unknown) => ({ url: `https://preview-shop-${SANDBOX}.example.test/__intentic/preview-pass?ticket=t1&to=%2Fcart` }));
jest.doMock(`../../client/sandbox/sandboxRpc`, () => ({
    sandboxRpc: fakeSandboxRpc({ ports: { previewPass: (input: { url: string }, options?: unknown) => previewPass(input, options) } }),
}));
jest.doMock(`../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ list: async () => [{ id: SANDBOX }] }) }));

const { default: PreviewPass } = await import("./PreviewPass.vue");
const { rememberPass } = await import("./previewPassRules");

const mounted = mounting();
const mount = async (url: string): Promise<void> => {
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [
            { path: `/preview-pass`, component: PreviewPass },
            { path: `/:rest(.*)*`, component: { render: () => null } },
        ],
    });
    await router.push({ path: `/preview-pass`, query: { url } });
    mounted(RouterView, {}, { plugins: [(app) => app.use(PrimeVue).use(router)] });
};
const shown = (): string => document.body.textContent ?? ``;
const buttonLabelled = (label: string): HTMLElement | undefined =>
    [...document.body.querySelectorAll<HTMLElement>(`button, a`)].find((button) => button.textContent?.trim() === label);

afterEach(() => {
    sessionStorage.clear();
    previewPass.mockClear();
});

it(`asks the preview's own sandbox for a pass to the address, and remembers having sent the browser through it`, async () => {
    await mount(PREVIEW);

    await waitFor(() => expect(previewPass).toHaveBeenCalledWith({ url: PREVIEW }, { context: { at: SANDBOX } }));
    expect(sessionStorage.getItem(`intentic.previewPass`)).toContain(`preview-shop-${SANDBOX}.example.test`);
});

it.each<[string, string, string]>([
    [`an address that is no preview's`, `https://example.test/`, `This link doesn't name a preview's address.`],
    [`a sandbox this account does not list`, PREVIEW.replace(SANDBOX, `ffffffffffff`), `This preview belongs to a sandbox your account can't open`],
])(`asks nothing for %s, and says so`, async (_what, url, said) => {
    await mount(url);
    await waitFor(() => expect(shown()).toContain(said));
    expect(previewPass).not.toHaveBeenCalled();
});

it(`says a refusal in the daemon's words, and asks again on another try`, async () => {
    previewPass.mockImplementationOnce(() => Promise.reject(new SandboxHttpError(403, `Guests can't open this sandbox's previews.`)));
    await mount(PREVIEW);
    await waitFor(() => expect(shown()).toContain(`Guests can't open this sandbox's previews.`));
    buttonLabelled(`Try again`)?.click();
    await waitFor(() => expect(previewPass).toHaveBeenCalledTimes(2));
});

// The browser is back moments after a pass to this preview: it did not keep it, and another would only come back too.
it(`explains a return too soon after a pass instead of minting another, until the person asks again`, async () => {
    rememberPass(`preview-shop-${SANDBOX}.example.test`, Date.now());
    await mount(PREVIEW);

    await waitFor(() => expect(shown()).toContain(`Your browser didn't keep this preview's sign-in.`));
    expect(previewPass).not.toHaveBeenCalled();

    buttonLabelled(`Try again`)?.click();
    await waitFor(() => expect(previewPass).toHaveBeenCalledTimes(1));
});
