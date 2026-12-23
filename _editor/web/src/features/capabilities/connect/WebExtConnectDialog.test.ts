// Connecting a browser of the reader's own: the extension takes a pasted code anywhere, and inside the desktop app the
// browser it brings takes the same code by a link, with nothing to install.
import "@intentic/testing/dom";
import { parseWebextPairingCode } from "@intentic/sandbox-contract/protocol/doors/webext-links";
import { stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import { installI18n } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { createApp, h } from "vue";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { queryClient } from "../../../lib/queryPersistence";
import { namedSandboxRpc } from "../../../testing/sandboxRpcFake";
import { sandboxSummary } from "../../../testing/sandboxSummary";

const rpc = jest.fn(async (procedure: string) => (procedure.includes(`pair`) ? { token: `pair-token`, expiresIn: 600 } : { browsers: [] }));
// allow(editor-module-mock): the dialog pairs and reads its roster through the plain client of the sandbox on screen; only the daemon stands in.
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: namedSandboxRpc(rpc) }));

const { default: WebExtConnectDialog } = await import("./WebExtConnectDialog.vue");
const { signalConnection } = await import("../../../client/sandbox/useSandbox");

// Where the page is, which a link handed to the app goes through.
const page = { href: `https://app.test/`, origin: `https://app.test` };
stubGlobal(`location`, page);
const insideApp = (browserPair: boolean): void => {
    window.__INTENTIC_DESKTOP__ = { version: `1.470.0`, installId: `i-1`, update: null, browserPair };
};
beforeEach(() => {
    queryClient.setQueryData([`sandbox`, `list`], [sandboxSummary({ id: `box_1`, name: `Mine`, daemonUrl: `https://sandbox-abc.intentic.dev` })]);
    activeSandboxId.value = `box_1`;
    signalConnection({ kind: `frame`, at: Date.now() });
});

const mount = (): void => {
    document.body.innerHTML = ``;
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({
        render: () =>
            h(WebExtConnectDialog, { visible: true, id: `chrome`, install: `https://store.test/x`, permissions: `read pages`, inline: true }),
    });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    installI18n(app);
    app.mount(el);
};
const press = (): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Connect Intentic Browser`);

afterEach(() => {
    delete window.__INTENTIC_DESKTOP__;
});
afterAll(unstubAllGlobals);

it(`offers Intentic Browser inside the desktop app, by a link that carries the code and what this page calls the sandbox`, async () => {
    insideApp(true);
    mount();
    await waitFor(() => expect(press()).toBeInstanceOf(HTMLButtonElement));
    expect(document.body.textContent, `the extension is still there for another browser`).toContain(`ixb1_`);
    press()?.click();
    const link = new URL(page.href);
    expect([link.protocol, link.host, link.searchParams.get(`sandbox`)]).toEqual([`intentic:`, `browser-pair`, `box_1`]);
    expect(parseWebextPairingCode(link.searchParams.get(`code`) ?? ``)).toEqual({
        url: `https://sandbox-abc.intentic.dev`,
        token: `pair-token`,
        name: `Mine`,
    });
    await waitFor(() => expect(document.body.textContent).toContain(`Say yes in Intentic Browser.`));
});

it.each([`a browser`, `an app from before it`])(`offers the extension alone in %s`, async (where) => {
    if (where !== `a browser`) {
        insideApp(false);
    }
    mount();
    await waitFor(() => expect(document.body.textContent).toContain(`ixb1_`));
    expect(press()).toBeUndefined();
});
