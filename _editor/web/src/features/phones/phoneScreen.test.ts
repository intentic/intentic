// A phone's screen where people come to it: the way in from its card follows the card's switch, a sandbox too old to have
// one shows no trace of it, and a phone nobody may see is offered its switch instead of being woken.
import "@intentic/testing/dom";
import { type App, computed, defineComponent, h, nextTick, ref } from "vue";
import { mounting } from "../../testing/mounting";
import * as actualRemoteApi from "../../models/sandbox/devices/remote/remoteApi";
import * as actualRouter from "vue-router";

const realRemoteApi = { ...actualRemoteApi };
const realRouter = { ...actualRouter };
const mayOpen = ref(true);
const switches = ref<Record<string, unknown>>({});
const seen = ref(false);
// A link that shows where it leads, as no router resolves it here.
const Link = defineComponent({
    props: [`to`],
    setup:
        ({ to }, { slots }) =>
        () =>
            h(`a`, { "data-to": JSON.stringify(to) }, slots[`default`]?.()),
});

jest.doMock("vue-router", () => ({ ...realRouter, RouterLink: Link, useRouter: () => ({ push: () => undefined }) }));
jest.doMock("../../client/sandbox/access/useAccess", () => ({ useAccess: () => ({ can: () => mayOpen.value }) }));
jest.doMock("../../models/phone-rules/usePhoneRules", () => ({ usePhoneDoors: () => computed(() => []) }));
jest.doMock("../../models/capabilities/useCapabilities", () => ({
    useCapabilities: () => ({ capabilities: computed(() => [{ id: `pixel`, kind: `phone`, config: switches.value }]) }),
}));
jest.doMock("../../models/sandbox/devices/remote/remoteApi", () => ({
    ...realRemoteApi,
    useRemoteStatus: () => ({
        data: computed(() => ({ allow: { view: seen.value, control: false, terminal: false }, monitors: [] })),
        error: ref(null),
    }),
}));
jest.doMock("../../parts/device-screen/DeviceScreen.vue", () => ({ default: { props: [`form`, `device`], template: `<div data-live />` } }));
const { capabilityRoute } = await import("../../models/sandbox/devices/deviceLinks");
const { usePhoneScreen } = await import("../../models/sandbox/devices/remote/usePhoneScreen");
const { default: PhoneDoors } = await import("./PhoneDoors.vue");
const { default: PhoneScreenPage } = await import("./PhoneScreenPage.vue");

const mount = mounting();
const plugins = [(app: App): void => void app.component(`RouterLink`, Link)];

it("leads from a phone's card to its screen while the card lets people see it, and only whoever may open one", async () => {
    switches.value = { remoteView: `off` };
    const doors = mount(PhoneDoors, { editing: { id: `pixel` } }, { plugins });
    const way = (): Element | null => doors.querySelector(`[data-phone-screen]`);
    expect(way()).toBeNull();
    switches.value = { remoteView: `on` };
    await nextTick();
    expect(way()).not.toBeNull();
    mayOpen.value = false;
    await nextTick();
    expect(way()).toBeNull();
    mayOpen.value = true;
});

it("offers the screen's place with its switch on or off, and none where the sandbox is too old to know of it", () => {
    const { offered } = usePhoneScreen(`pixel`);
    const offeredWith = (config: Record<string, unknown>): boolean => {
        switches.value = config;
        return offered.value;
    };
    expect([{ remoteView: `on` }, { remoteView: `off` }, {}].map(offeredWith)).toEqual([true, true, false]);
});

it("offers the switch in the place of a screen nobody may see, and asks nothing of the phone", async () => {
    seen.value = false;
    const page = mount(PhoneScreenPage, { phone: `pixel` }, { plugins });
    expect(page.querySelector(`[data-live]`)).toBeNull();
    expect(page.querySelector(`[data-to]`)?.getAttribute(`data-to`)).toBe(JSON.stringify(capabilityRoute(`android`, { edit: `pixel` })));
    seen.value = true;
    await nextTick();
    expect(page.querySelector(`[data-live]`)).not.toBeNull();
});
