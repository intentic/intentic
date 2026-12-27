import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import type { CheckoutFreshness } from "@intentic/sandbox-contract/schemas/environment";
import { IconStub } from "@intentic/ui/testing";
import { type App, createApp, h, nextTick, ref } from "vue";

const hostId = ref<string | undefined>(undefined);
const fleet = ref<Device[]>([]);
const severingCalls: string[] = [];

jest.doMock(`../../../../models/sandbox/devices/useDevices`, () => ({
    useHostHolding: () => hostId,
    useDevices: () => ({ devices: fleet, readAt: ref(0), error: ref(undefined), isLoading: ref(false), refetch: jest.fn() }),
    runSeveringDeviceCommand: (id: string, command: string) => {
        severingCalls.push(`${id}:${command}`);
        return Promise.resolve(undefined);
    },
}));

const { default: CheckoutFreshnessRow } = await import("./CheckoutFreshnessRow.vue");
const { forgetOperations } = await import("../../../../workbench/operations/operations");

let app: App | undefined;

const mount = (props: { checkout: CheckoutFreshness; slug?: string; root?: string; driftOffersRestart?: boolean }): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(CheckoutFreshnessRow, props) });
    app.component(`Icon`, IconStub);
    app.component(`RouterLink`, { render: () => null });
    app.directive(`tooltip`, {});
    app.mount(el);
    return el;
};

beforeEach(() => {
    resetSandboxScope();
    hostId.value = undefined;
    fleet.value = [];
    severingCalls.length = 0;
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.replaceChildren();
    forgetOperations();
});

it(`offers Restart sandbox on a connected machine for code/dist changes and invokes dev-restart`, async () => {
    hostId.value = `rog-wsl`;
    const el = mount({
        checkout: { state: `restart`, changes: [`dist`, `netd`], devMounts: true, head: `05ed31da` },
        slug: `sandbox-abc`,
        root: `/home/ada/intentic`,
    });
    expect(el.textContent).toContain(`Restart to pick up checkout changes`);
    expect(el.textContent).toContain(`Compiled build`);
    expect(el.textContent).toContain(`netd`);
    expect(el.textContent).toContain(`05ed31da`);
    const button = [...el.querySelectorAll(`button`)].find((node) => node.textContent?.trim() === `Restart sandbox`);
    expect(button?.textContent?.trim()).toBe(`Restart sandbox`);
    button?.click();
    await nextTick();
    expect(severingCalls).toEqual([`rog-wsl:dev-restart`]);
});

it(`prints the dev-restart command when no connected machine holds the checkout`, () => {
    const el = mount({
        checkout: { state: `restart`, changes: [`source`], devMounts: true },
        slug: `sandbox-abc`,
        root: `/home/ada/intentic`,
    });
    expect(el.textContent).toContain(`sh _sandbox/sandbox/scripts/dev-restart.sh sandbox-abc`);
});

it(`hides a restart-only row when VersionDrift above already offers Restart sandbox`, () => {
    hostId.value = `rog-wsl`;
    const el = mount({
        checkout: { state: `restart`, changes: [`source`], devMounts: true },
        slug: `sandbox-abc`,
        root: `/home/ada/intentic`,
        driftOffersRestart: true,
    });
    expect(el.querySelector(`[data-checkout-freshness]`)).toBeNull();
});

it(`names image-rebuild causes and missing dependencies even when VersionDrift is also present`, () => {
    hostId.value = `rog-wsl`;
    const el = mount({
        checkout: {
            state: `rebuild`,
            changes: [`dockerfile`, `dependencies`, `source`],
            missingDeps: [`mediaplex 1.0.0`, `zod 4.6.6 → 4.6.7`],
            devMounts: true,
            head: `05ed31da`,
        },
        slug: `sandbox-abc`,
        root: `/home/ada/intentic`,
        driftOffersRestart: true,
    });
    expect(el.querySelector(`[data-checkout-freshness="rebuild"]`)).not.toBeNull();
    expect(el.textContent).toContain(`Image rebuild needed`);
    expect(el.querySelector(`[data-checkout-changes]`)?.textContent).toContain(`Dockerfile`);
    expect(el.querySelector(`[data-checkout-changes]`)?.textContent).toContain(`Dependencies`);
    expect(el.querySelector(`[data-checkout-changes]`)?.textContent).toContain(`05ed31da`);
    expect(el.querySelector(`[data-checkout-missing-deps]`)?.textContent).toContain(`mediaplex 1.0.0, zod 4.6.6 → 4.6.7`);
    // No Restart sandbox button when a full image rebuild is required.
    expect([...el.querySelectorAll(`button`)].map((node) => node.textContent?.trim())).not.toContain(`Restart sandbox`);
});

it(`keeps rebuild causes in the right-side metadata when there are no extra details`, () => {
    const el = mount({
        checkout: { state: `rebuild`, changes: [`dockerfile`, `source`], devMounts: true, head: `05ed31da` },
    });

    const changes = el.querySelector(`[data-checkout-changes]`);
    expect(changes?.parentElement?.classList.contains(`justify-end`)).toBe(true);
    expect(changes?.textContent).toContain(`Dockerfile`);
    expect(changes?.textContent).toContain(`05ed31da`);
    expect(el.querySelector(`[data-checkout-missing-deps]`)).toBeNull();
});
