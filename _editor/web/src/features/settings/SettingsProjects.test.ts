import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { nextTick, ref } from "vue";
import { mounting } from "../../testing/mounting";

// A claim names a sandbox the reader owns. An account with none (a new one, or a guest in someone else's) was shown the
// form all the same: an empty picker beside a button that never lit.

const sandboxes = ref<{ id: string; name: string; tier: string }[]>([]);
const listAnswered = ref(true);
jest.doMock(`../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ sandboxes, listAnswered, active: ref(undefined) }) }));
const none = ref({ state: `idle` });
jest.doMock(`../../client/sandbox/useSandboxQuery`, () => ({ useSandboxQuery: () => ({ query: { data: ref(undefined) }, loaded: none }) }));
jest.doMock(`../../client/sandbox/useDaemonRoutes`, () => ({ supportsRoute: () => false }));
jest.doMock(`../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: {} }));
jest.doMock(`../../lib/useApi`, () => ({ apiClient: { projects: { list: () => Promise.resolve({ claims: [] }) } } }));
const addSandbox = jest.fn();
jest.doMock(`../../models/sandbox/addSandbox`, () => ({ useRequestAddSandbox: () => addSandbox }));

const { default: SettingsProjects } = await import("./SettingsProjects.vue");

const draw = mounting();
const page = () => draw(SettingsProjects, {}, { plugins: [(app) => app.use(VueQueryPlugin)] });

beforeEach(() => {
    sandboxes.value = [];
    listAnswered.value = true;
    addSandbox.mockClear();
});

it(`offers an account with no sandbox of its own the way to one, not a form it cannot send`, async () => {
    sandboxes.value = [{ id: `theirs`, name: `acme-shop`, tier: `guest` }];
    const el = page();
    await waitFor(() => expect(el.textContent).toContain(`you have none yet`));
    expect(el.querySelector(`form`)).toBeNull();
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Create a sandbox`))?.click();
    expect(addSandbox).toHaveBeenCalledTimes(1);
});

it(`keeps the form for an owner, and until the list of sandboxes has answered`, async () => {
    listAnswered.value = false;
    const el = page();
    await nextTick();
    expect(el.querySelector(`form`)).not.toBeNull();
    sandboxes.value = [{ id: `mine`, name: `scratch`, tier: `owner` }];
    listAnswered.value = true;
    await nextTick();
    expect(el.querySelector(`form select`)?.textContent).toContain(`scratch`);
});
