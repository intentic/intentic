// Connecting a phone with a phone in hand: the button pairs the one the page is open on, and the code is still there to hold
// up to another one's camera.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import * as actualUi from "@intentic/ui";
import { installI18n } from "@intentic/ui/i18n";
import PrimeVue from "primevue/config";
import { ref } from "vue";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { queryClient } from "../../../lib/queryPersistence";
import { mounting } from "../../../testing/mounting";
import { namedSandboxRpc } from "../../../testing/sandboxRpcFake";
import { sandboxSummary } from "../../../testing/sandboxSummary";

const rpc = jest.fn(async (procedure: string) => (procedure.includes(`pair`) ? { token: `pair-token`, expiresIn: 600 } : { phones: [] }));
// allow(editor-module-mock): the dialog pairs and reads its roster through the plain client of the sandbox on screen; only the daemon stands in.
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: namedSandboxRpc(rpc) }));
const realUi = { ...actualUi };
jest.doMock(`@intentic/ui`, () => ({ ...realUi, useDevice: () => ({ ...realUi.useDevice(), mobile: ref(true) }) }));

const { default: PhoneConnectDialog } = await import("./PhoneConnectDialog.vue");
const { signalConnection } = await import("../../../client/sandbox/useSandbox");

beforeEach(() => {
    queryClient.setQueryData([`sandbox`, `list`], [sandboxSummary({ id: `box_1`, name: `Mine`, daemonUrl: `https://sandbox-abc.intentic.dev` })]);
    activeSandboxId.value = `box_1`;
    signalConnection({ kind: `frame`, at: Date.now() });
});

const mount = mounting();
const press = (label: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === label);
const code = (): Element | null => document.body.querySelector(`[role="img"]`);

it(`connects this phone by a press, and another one by the code on this screen`, async () => {
    mount(
        PhoneConnectDialog,
        { visible: true, id: `spare`, install: ``, grants: [], platform: `android`, inline: true },
        { plugins: [(app) => app.use(PrimeVue), installI18n] },
    );
    await waitFor(() => expect(press(`Connect another phone`)).toBeInstanceOf(HTMLButtonElement));
    expect(code()).toBeNull();
    press(`Connect another phone`)?.click();
    await waitFor(() => expect(code()).toBeInstanceOf(HTMLElement));
    expect(press(`Connect another phone`)).toBeUndefined();
});
