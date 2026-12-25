// THE WAY BACK FROM A REMOTE SCREEN ON A PHONE: to the computer's remote access, where the screen was opened from, and
// not to the top of its page; and by a step back, so the live screen is not under the next Back.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import * as realUiModule from "@intentic/ui";
import { ref } from "vue";
import { createRouter, createWebHistory, type Router, type RouteRecordRaw } from "vue-router";
import { activeSandboxId } from "../../../../app/storage/activeSandbox";
import { mounting } from "../../../../testing/mounting";
import * as actualRemoteApi from "../../../../models/sandbox/devices/remote/remoteApi";

const realUi = { ...realUiModule };
const realRemoteApi = { ...actualRemoteApi };
// allow(editor-module-mock): a phone in the hand, and the computer it looks at, which has no screen to draw here.
jest.doMock("@intentic/ui", () => ({ ...realUi, useDevice: () => ({ ...realUi.useDevice(), mobile: ref(true), coarse: ref(true) }) }));
jest.doMock("../../../../models/sandbox/devices/useDevices", () => ({ useDevices: () => ({ devices: ref([]) }) }));
jest.doMock("../../../../models/sandbox/devices/remote/remoteApi", () => ({
    ...realRemoteApi,
    useRemoteStatus: () => ({ data: ref({ monitors: [], screenReason: `no display yet` }) }),
}));
const { default: DeviceScreenPage } = await import("./DeviceScreenPage.vue");
const { deviceRoute, remoteRoute, screenRoute } = await import("../../../../models/sandbox/devices/deviceLinks");

activeSandboxId.value = `s1`;
const routes: RouteRecordRaw[] = [{ path: `/:rest(.*)*`, component: { render: () => null } }];
const mount = mounting();
const standing = async (...steps: readonly Parameters<Router[`push`]>[0][]): Promise<{ router: Router; page: HTMLElement }> => {
    const router = createRouter({ history: createWebHistory(`/`), routes });
    for (const step of steps) {
        await router.push(step);
    }
    return { router, page: mount(DeviceScreenPage, {}, { plugins: [(app) => app.use(router)] }) };
};
const pressBack = (page: HTMLElement): void => page.querySelector<HTMLElement>(`header [aria-label="Back"]`)?.click();

test(`steps back to the computer's remote access it was opened from`, async () => {
    const { router, page } = await standing(deviceRoute(`rog`), remoteRoute(`rog`), screenRoute(`rog`, `rog`));
    pressBack(page);
    await waitFor(() => expect(router.currentRoute.value.query).toEqual({ device: `rog`, part: `remote` }));
    expect(router.options.history.state[`back`]).toBe(router.resolve(deviceRoute(`rog`)).fullPath);
});

test(`opens the remote access of a screen linked straight into, in the screen's place`, async () => {
    const { router, page } = await standing(`/agents`, screenRoute(`rog`, `rog`));
    pressBack(page);
    await waitFor(() => expect(router.currentRoute.value.query).toEqual({ device: `rog`, part: `remote` }));
    expect(router.options.history.state[`back`]).toBe(`/agents`);
});
