// The press that writes a model onto the owner's own Ollama. It may be offered only for a model a copy helps, has to ask
// for exactly the model and window under the pointer, and has to leave the row saying what was made, since the copy is
// what the owner then picks in a chat.
import "@intentic/testing/dom";
import type { LargerWindow } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { createApp, h, nextTick } from "vue";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";

jest.doMock(`vue-router`, () => ({ RouterLink: { template: `<a><slot /></a>` } }));

// The sandbox on screen, with a daemon that answers the one call the press makes. No daemon is reachable here, so the
// server's list is never fetched: the row reads what the editor's cache already holds for it, as it does on a page
// opened a second time.
const largerWindow = jest.fn(async (_ask: { id: string; model: string; tokens: number }): Promise<LargerWindow> => ({ model: ``, catalog: { models: [], default: `` } }));
const realSandboxRpc = { ...(await import("../../../../client/sandbox/sandboxRpc")) };
// allow(editor-module-mock): the row presses through the plain client of the sandbox on screen; only the daemon stands in.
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
const mounted = (models: readonly Model[], ownServer = true): HTMLElement => {
    queryClient.setQueryData<LargerWindow[`catalog`]>(KEY, { models: [...models], default: models[0]?.id ?? `` });
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({
        render: () =>
            h(OwnServerRow, {
                provider: `endpoint/ollama`,
                title: `ollama`,
                state: `connected`,
                note: `Your own server`,
                manage: `/manage`,
                ownServer,
                onMade: (provider: string) => made.push(provider),
            }),
    });
    app.use(PrimeVue);
    app.use(VueQueryPlugin, { queryClient });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    return el;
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
    document.body.innerHTML = ``;
    queryClient.clear();
    forgetOperations();
    largerWindow.mockClear();
    made.length = 0;
});

it(`offers each small model the windows its weights can take, and says once why`, () => {
    const el = mounted([LLAMA, QWEN]);

    expect(el.textContent).toContain(`2 models here have a window too small for an agent turn`);
    expect([...el.querySelectorAll(`[data-larger-window]`)].map((button) => button.getAttribute(`data-larger-window`))).toEqual([
        `llama3.2:latest@32768`,
        `llama3.2:latest@65536`,
        `llama3.2:latest@131072`,
        `qwen3:32b@32768`,
        `qwen3:32b@40960`,
    ]);
    // A row of buttons that all read "64k" says what each does to a screen reader.
    expect(rung(el, `qwen3:32b`, 40_960)?.getAttribute(`aria-label`)).toBe(`Make a copy of qwen3:32b with a 40k window`);
});

it(`draws nothing more than the connection's own row where no model needs a copy`, () => {
    expect(mounted([row(`roomy:latest`, 65_536, 131_072)]).querySelector(`[data-larger-windows]`)).toBeNull();
    document.body.innerHTML = ``;
    // A model this sandbox runs itself is sized where it is started, not here.
    expect(mounted([LLAMA], false).querySelector(`[data-larger-windows]`)).toBeNull();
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
