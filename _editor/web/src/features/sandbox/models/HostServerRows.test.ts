// A server connected from here leaves this list for the connections above it, which are drawn from another read. When only
// this one was read again, the press made the server vanish from the page.
import "@intentic/testing/dom";
import type { HostModelServer } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { nextTick, ref } from "vue";
import { mounting } from "../../../testing/mounting";

const draw = mounting();

const add = jest.fn(async (_capability: unknown) => undefined);
jest.doMock(`../../../models/capabilities/useCapabilities`, () => ({ useCapabilities: () => ({ capabilities: ref([]), add }) }));
const refreshConnections = jest.fn(async () => undefined);
jest.doMock(`../../../models/conversations/accounts/useChat-accounts`, () => ({ refreshConnections }));

const { queryClient } = await import("../../../lib/queryPersistence");
const { rpcKey } = await import("../../../lib/queryKeys");
const { default: HostServerRows } = await import("./HostServerRows.vue");
const { forgetOperations } = await import("../../../workbench/operations/operations");

const OLLAMA: HostModelServer = { kind: `ollama`, label: `Ollama`, baseUrl: `http://host.docker.internal:11434/v1`, models: [`qwen3:32b`, `llama3.2:latest`] };

const rows = (servers: readonly HostModelServer[], connected = false): HTMLElement => {
    queryClient.setQueryData(rpcKey(`endpoints.hostServers`), { servers: [...servers] });
    return draw(HostServerRows, { connected }, { plugins: [(app) => app.use(PrimeVue), (app) => app.use(VueQueryPlugin, { queryClient })] });
};

afterEach(() => {
    queryClient.clear();
    forgetOperations();
    add.mockClear();
    refreshConnections.mockClear();
});

it(`connects a server found on the computer and reads the connections again, where its row goes`, async () => {
    const el = rows([OLLAMA]);
    expect(el.textContent).toContain(`2 models`);

    el.querySelector<HTMLButtonElement>(`button[aria-label="Connect: Ollama"]`)!.click();
    for (let i = 0; i < 5; i += 1) {
        await nextTick();
        await Promise.resolve();
    }

    expect(add.mock.calls.map(([capability]) => capability)).toEqual([{ id: `ollama`, kind: `endpoint`, config: { baseUrl: OLLAMA.baseUrl, protocol: `openai` } }]);
    expect(refreshConnections).toHaveBeenCalledTimes(1);
});

it.each([
    [`offers the way to a graphics card where no server answers`, [], false, true],
    [`says nothing of it to somebody whose server is connected`, [], true, false],
    [`nor where one is running to connect`, [OLLAMA], false, false],
] satisfies [string, HostModelServer[], boolean, boolean][])(`%s`, (_, servers, connected, offered) => {
    expect(rows(servers, connected).querySelector(`[data-host-servers-none]`) !== null).toBe(offered);
});
