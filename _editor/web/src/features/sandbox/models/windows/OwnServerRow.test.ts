// The press that writes a model onto the owner's own Ollama. It may be offered only for a model a copy helps, has to ask
// for exactly the model and window under the pointer, and has to leave the row saying what was made, since the copy is
// what the owner then picks in a chat.
import "@intentic/testing/dom";
import type { LargerWindow } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { nextTick, ref } from "vue";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";
import { mounting } from "../../../../testing/mounting";
import { PAGE_DETAIL } from "../../../../parts/sandbox/detailLevel";

const draw = mounting();

jest.doMock(`vue-router`, () => ({ RouterLink: { template: `<a><slot /></a>` }, useRouter: () => ({ push: jest.fn() }) }));

// The sandbox on screen, with a daemon that answers the one call the press makes. No daemon is reachable here, so the
// server's list is never fetched: the row reads what the editor's cache already holds for it, as it does on a page
// opened a second time.
const largerWindow = jest.fn(async (_ask: { id: string; model: string; tokens: number }): Promise<LargerWindow> => ({ model: ``, catalog: { models: [], default: `` } }));
const realSandboxRpc = { ...(await import("../../../../client/sandbox/sandboxRpc")) };
// the row presses through the plain client of the sandbox on screen; only the daemon stands in.
jest.doMock("../../../../client/sandbox/sandboxRpc", () => ({ ...realSandboxRpc, sandboxRpc: fakeSandboxRpc({ endpoints: { largerWindow } }) }));

const { queryClient } = await import("../../../../lib/queryPersistence");
const { rpcKey } = await import("../../../../lib/queryKeys");
const { default: OwnServerRow } = await import("./OwnServerRow.vue");
const { forgetOperations } = await import("../../../../workbench/operations/operations");

const KEY = rpcKey(`endpoints.models`, { id: `ollama` });

const row = (id: string, contextWindow: number, contextWindowMax: number): Model => ({
    id,
    label: id,
    servedBy: `ollama`,
    contextWindow,
    contextWindowSource: contextWindow === 4_096 ? `assumed` : `reported`,
    contextWindowMax,
});
const LLAMA = row(`llama3.2:latest`, 4_096, 131_072);
const QWEN = row(`qwen3:32b`, 4_096, 40_960);

const made: string[] = [];
const SIMPLE = { key: PAGE_DETAIL, value: { level: ref(`simple`), land: () => undefined } };
const mounted = (models: readonly Model[], { simple = false }: { simple?: boolean } = {}): HTMLElement => {
    queryClient.setQueryData<LargerWindow[`catalog`]>(KEY, { models: [...models], default: models[0]?.id ?? `` });
    return draw(OwnServerRow, {
                provider: `endpoint/ollama`,
                title: `ollama`,
                state: `connected`,
                note: `Your own server`,
                manage: `/manage`,
                ownServer: true,
                onMade: (provider: string) => made.push(provider),
            }, { provides: simple ? [SIMPLE] : [], plugins: [(app) => app.use(PrimeVue), (app) => app.use(VueQueryPlugin, { queryClient })] });
};

const rung = (el: HTMLElement, model: string, tokens: number): HTMLButtonElement | null =>
    el.querySelector<HTMLButtonElement>(`[data-larger-window="${model}@${tokens}"]`);

const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i += 1) {
        await nextTick();
        await Promise.resolve();
    }
};

afterEach(() => {
    queryClient.clear();
    forgetOperations();
    largerWindow.mockClear();
    made.length = 0;
});

it(`asks for exactly the model and window pressed, then names the copy in place of the rung`, async () => {
    const copy = row(`llama3.2:latest-intentic-64k`, 65_536, 131_072);
    largerWindow.mockImplementationOnce(async () => ({ model: copy.id, catalog: { models: [LLAMA, copy, QWEN], default: LLAMA.id } }));
    const el = mounted([LLAMA, QWEN]);

    rung(el, `llama3.2:latest`, 65_536)!.click();
    await settle();

    expect(largerWindow.mock.calls.map(([ask]) => ask)).toEqual([{ id: `ollama`, model: `llama3.2:latest`, tokens: 65_536 }]);
    // The answer is the server's list read again: the copy is named, its rung is gone, the others still stand.
    expect(el.textContent).toContain(`Made: llama3.2:latest-intentic-64k. Pick it in a chat's model list.`);
    expect(rung(el, `llama3.2:latest`, 65_536)).toBeNull();
    expect(rung(el, `llama3.2:latest`, 131_072)).not.toBeNull();
    // One model still has nowhere to send a turn.
    expect(el.textContent).toContain(`1 model here has a window too small for an agent turn`);
    // The card is told, so the chat's own list of this server's models is read again and the copy can be picked.
    expect(made).toEqual([`endpoint/ollama`]);
});

it(`says what the server answered under the model when the copy could not be made`, async () => {
    largerWindow.mockImplementationOnce(async () => {
        throw new Error(`Ollama did not make the copy: pull model manifest: file does not exist`);
    });
    const el = mounted([LLAMA]);

    rung(el, `llama3.2:latest`, 32_768)!.click();
    await settle();

    expect(el.textContent).toContain(`pull model manifest: file does not exist`);
    // Nothing was made, so the rung is still there to press.
    expect(rung(el, `llama3.2:latest`, 32_768)).not.toBeNull();
    expect(made).toEqual([]);
});

// Simple names no window: its one press copies each model that has none, at the size a chat takes, or at the most the
// model was trained for where that is less.
it(`gives every model that cannot chat the room in one press, passing over one that has a copy`, async () => {
    const llamaCopy = row(`llama3.2:latest-intentic-64k`, 65_536, 131_072);
    const mistral = row(`mistral:7b`, 4_096, 131_072);
    const mistralCopy = row(`mistral:7b-intentic-64k`, 65_536, 131_072);
    const qwenCopy = row(`qwen3:32b-intentic-40k`, 40_960, 40_960);
    largerWindow.mockImplementationOnce(async () => ({ model: mistralCopy.id, catalog: { models: [LLAMA, llamaCopy, mistral, mistralCopy, QWEN], default: LLAMA.id } }));
    largerWindow.mockImplementationOnce(async () => ({ model: qwenCopy.id, catalog: { models: [LLAMA, llamaCopy, mistral, mistralCopy, QWEN, qwenCopy], default: LLAMA.id } }));
    const el = mounted([LLAMA, llamaCopy, mistral, QWEN], { simple: true });
    expect(el.querySelector(`[data-larger-windows]`)).toBeNull();

    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Give them more room`)!.click();
    for (let i = 0; i < 4; i += 1) {
        await settle();
    }

    expect(largerWindow.mock.calls.map(([ask]) => ask)).toEqual([
        { id: `ollama`, model: `mistral:7b`, tokens: 65_536 },
        { id: `ollama`, model: `qwen3:32b`, tokens: 40_960 },
    ]);
    expect(el.textContent).toContain(`qwen3:32b-intentic-40k`);
    expect(el.textContent).not.toContain(`Give them more room`);
});
