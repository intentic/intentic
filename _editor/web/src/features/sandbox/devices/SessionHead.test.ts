// THE WAY BACK FROM A LISTENING OR WATCHING SESSION AT A DESK: to the part of the computer's page it was started from,
// not to the top of that page.
import "@intentic/testing/dom";
import * as realUiModule from "@intentic/ui";
import { ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { boardRoute, doorRoute } from "../../../models/sandbox/devices/deviceLinks";
import { mounting } from "../../../testing/mounting";

const realUi = { ...realUiModule };
// allow(editor-module-mock): a desk, whatever the test window's size.
jest.doMock("@intentic/ui", () => ({ ...realUi, useDevice: () => ({ ...realUi.useDevice(), mobile: ref(false) }) }));
const { default: SessionHead } = await import("./SessionHead.vue");

activeSandboxId.value = `s1`;
const mount = mounting();
const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
const wayBack = (machineKey: string | undefined, part: `sound` | `camera`): string | null | undefined =>
    mount(SessionHead, { machineKey, part, name: `Call`, icon: `microphone`, running: true, liveLabel: `Listening`, stopping: false }, { plugins: [(app) => app.use(router)] })
        .querySelector(`a`)
        ?.getAttribute(`href`);

test(`goes back to the computer's sound or cameras, or to every computer where it was opened from no computer`, () => {
    expect(wayBack(`rog`, `sound`)).toBe(router.resolve(doorRoute(`rog`, `sound`)).href);
    expect(wayBack(`rog`, `camera`)).toBe(router.resolve(doorRoute(`rog`, `camera`)).href);
    expect(wayBack(undefined, `sound`)).toBe(router.resolve(boardRoute()).href);
});
