// The page a sandbox too old for this app gets in place of its own: what is wrong in plain words (its version, and the
// oldest this app works with), the Sandbox page's own update card, and for a sandbox installed by hand the one-liner
// to run on its machine. A hosted sandbox has no machine of its owner's to run anything on, so it gets no command.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { OLDEST_SUPPORTED_DAEMON } from "@intentic/sandbox-contract/state/daemon-floor";
import { installI18n } from "@intentic/ui/i18n";
import { defineComponent, h, nextTick, ref } from "vue";
import { mounting } from "../../../testing/mounting";

const draw = mounting();

const active = ref<{ name?: string; hosted: object | null } | undefined>({ name: `workspace`, hosted: null });
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ active }) }));
jest.doMock(`../../../models/sandbox/environment/servingSlug`, () => ({ useServingSlug: () => ref(`sandbox-3c469e9d6c58`) }));
jest.doMock(`../../../models/sandbox/devices/useDevices`, () => ({ useHostRunning: () => ref(undefined) }));
// The update card is the Sandbox page's own, with its own tests; here it only has to be there.
jest.doMock(`../overview/version/SandboxUpdateCard.vue`, () => ({
    default: defineComponent({ render: () => h(`div`, { "data-update-card": `` }) }),
}));

const { setDaemonVersion } = await import("../../../client/sandbox/daemon/useDaemonVersion");
const { scriptSource } = await import("../../../app/environments/scriptCommand");
const { useOsPreference } = await import("@intentic/ui");
const { default: SandboxTooOld } = await import("./SandboxTooOld.vue");

const mount = async (): Promise<HTMLElement> => {
    const el = draw(SandboxTooOld, {}, { plugins: [installI18n] });
    await nextTick();
    return el;
};

beforeEach(() => {
    resetSandboxScope();
    setDaemonVersion(`1.200.0:1760000000000`);
    scriptSource.value = `published`;
    useOsPreference().cmdOs.value = `unix`;
});

afterEach(() => {
    active.value = { name: `workspace`, hosted: null };
});

it(`names the sandbox, the version it runs and the oldest this app works with, and offers the update`, async () => {
    const el = await mount();
    expect(el.querySelector(`[data-too-old]`)).not.toBeNull();
    expect(el.querySelector(`h2`)?.textContent).toContain(`workspace needs an update`);
    expect(el.textContent).toContain(`It runs version 1.200.0, and this app works with sandboxes from version ${OLDEST_SUPPORTED_DAEMON} on.`);
    expect(el.querySelector(`[data-update-card]`)).not.toBeNull();
    expect(el.querySelector(`pre`)?.textContent).toBe(`curl -fsSL https://intentic.dev/update/sandbox-3c469e9d6c58 | sh`);
    // Nothing here is the language of the code: no route, no daemon.
    expect(el.textContent).not.toMatch(/daemon|route|org\.policy/i);
});

it(`prints no command for a hosted sandbox, which the update card restarts through the platform`, async () => {
    active.value = { name: `workspace`, hosted: { region: `ams` } };
    const el = await mount();
    expect(el.querySelector(`[data-update-card]`)).not.toBeNull();
    expect(el.querySelector(`pre`)).toBeNull();
});
