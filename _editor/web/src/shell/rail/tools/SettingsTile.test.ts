// The gear at the rail's foot says what the sandbox is doing to itself, which its logo said until 2026-12-31.
import "@intentic/testing/dom";
import { installI18n } from "@intentic/ui/i18n";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";

const waiting = ref<string>();
const running = ref<string>();
const availability = ref(`live`);
const diagnosis = ref<{ title: string; body: string }>();
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ active: ref({ id: `shop`, name: `Shop` }), activeSandboxId: ref(`shop`) }),
}));
jest.doMock(`../../../models/sandbox/live/sandboxRestart`, () => ({ restartWaiting: () => waiting.value, restartRunning: () => running.value }));
jest.doMock(`../../../models/workspace/tree/useWorkspaceTree`, () => ({ useWorkspaceTree: () => ({ hasSnapshot: ref(true) }) }));
jest.doMock(`../../../features/sandbox/overview/useSandboxAvailability`, () => ({ useSandboxAvailability: () => availability }));
jest.doMock(`../../../features/sandbox/gates/useVisibleOutage`, () => ({ useVisibleOutage: () => ({}), useDiagnosisNotice: () => diagnosis }));
jest.doMock(`../../../features/sandbox/gates/switching/switcherDuties`, () => ({ sandboxSettingsDoor: () => `/s/shop/sandbox` }));
jest.doMock(`../../../features/tour/TourMark.vue`, () => ({ default: defineComponent({ render: () => null }) }));
jest.doMock(`../../../components/TileMark.vue`, () => ({
    default: defineComponent({
        props: [`name`, `spin`],
        render() {
            return h(`i`, { "data-mark": this.name, "data-spin": this.spin });
        },
    }),
}));
jest.doMock(`./ToolTile.vue`, () => ({
    default: defineComponent({
        props: [`aria`, `dot`, `to`, `tip`],
        render() {
            return h(`a`, { href: this.to, "aria-label": this.aria, "data-dot": this.dot }, this.$slots[`default`]?.());
        },
    }),
}));
const { default: SettingsTile } = await import(`./SettingsTile.vue`);

let app: App | undefined;
const drawn = async (): Promise<readonly [string | null, string | null, string | null]> => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/`, component: defineComponent({ render: () => null }) }] });
    await router.push(`/`);
    const place = document.createElement(`div`);
    app = createApp(SettingsTile);
    installI18n(app);
    app.use(router).mount(place);
    await nextTick();
    const tile = place.querySelector(`a`);
    return [
        tile?.getAttribute(`aria-label`) ?? null,
        tile?.getAttribute(`data-dot`) ?? null,
        tile?.querySelector(`[data-spin]`)?.getAttribute(`data-mark`) ?? null,
    ];
};

beforeEach(() => {
    [waiting.value, running.value, diagnosis.value, availability.value] = [undefined, undefined, undefined, `live`];
});
afterEach(() => {
    app?.unmount();
    app = undefined;
});

it(`is the settings and nothing more while the sandbox goes on as ever`, async () => {
    diagnosis.value = { title: `Slow`, body: `` };
    expect(await drawn()).toEqual([`Shop settings`, null, null]);
});

it(`turns the rail's mark while a rebuild runs, and says that one waits for the owner before all else`, async () => {
    running.value = `Rebuilding`;
    expect(await drawn()).toEqual([`Shop settings · Rebuilding`, null, `spinner`]);
    app?.unmount();
    waiting.value = `Built, restart when ready`;
    expect(await drawn()).toEqual([`Shop settings · Built, restart when ready · Rebuilding`, `warning`, null]);
});

it(`says that the sandbox is too busy to answer, and on what`, async () => {
    availability.value = `busy`;
    diagnosis.value = { title: `Busy with a build`, body: `It answers again soon` };
    expect(await drawn()).toEqual([`Shop settings · Busy with a build`, null, `spinner`]);
});
