import "@intentic/testing/dom";
import { createApp, defineComponent, h, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { activeSandboxId } from "../../../../app/storage/activeSandbox";
import * as actualReveal from "../../../../models/conversations/panel/useChat-reveal";
import * as actualSettings from "../../../../models/fleet/presses/conversationSettings";
import { useChat } from "../../../../models/conversations/run/useChat";
import { NO_ATTENTION } from "../../../../models/agent-status/agentStatus-lanes";
import { setAgents } from "../../../../models/fleet/useAgents-registry";
import * as actualUndo from "../../../../models/fleet/presses/undoLanded";
import * as actualShare from "../../../../models/share-links/shareLinkAsk";

// What the Android app leaves an agent's page to begin: a press of its menu named in the address, once and no more.

const begun = { share: jest.fn(async (..._asked: unknown[]) => undefined), settings: jest.fn((..._asked: unknown[]) => undefined), undo: jest.fn((..._asked: unknown[]) => undefined), open: jest.fn((..._asked: unknown[]) => undefined) };
const [reveal, settings, share, undo] = [{ ...actualReveal }, { ...actualSettings }, { ...actualShare }, { ...actualUndo }];
jest.doMock("../../../../models/conversations/panel/useChat-reveal", () => ({ ...reveal, openConversation: begun.open }));
jest.doMock("../../../../models/fleet/presses/conversationSettings", () => ({ ...settings, askConversationSettings: begun.settings }));
jest.doMock("../../../../models/fleet/presses/undoLanded", () => ({ ...undo, askUndoLanded: begun.undo }));
jest.doMock("../../../../models/share-links/shareLinkAsk", () => ({ ...share, askConversationShare: begun.share }));

const { useNativeActs } = await import("./nativeActs");

const agent = expect.objectContaining({ id: `cnv_shop`, title: `Fix the cart` });

const openedOn = async (address: string, known = ref(true)) => {
    const blank = { render: () => null };
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/s/:sandbox/agents/:id`, component: blank }] });
    await router.push(address);
    const app = createApp(
        defineComponent({
            setup: () => {
                useNativeActs(known);
                return () => h(`div`);
            },
        }),
    );
    app.use(router).mount(document.createElement(`div`));
    const settle = async (): Promise<string> => {
        await new Promise((done) => setTimeout(done, 5));
        return router.currentRoute.value.fullPath;
    };
    return { at: await settle(), settle, app };
};

let rev = 0;
beforeEach(() => {
    activeSandboxId.value = `shop`;
    setAgents([{ id: `cnv_shop`, title: `Fix the cart`, status: `landed`, provider: `claude`, harness: `native`, updatedAt: 1_000, attention: NO_ATTENTION }], (rev += 1));
    for (const press of Object.values(begun)) {
        press.mockClear();
    }
});

describe(`a press the app names in an agent's address`, () => {
    it.each([
        [`share`, begun.share, [`cnv_shop`, `Fix the cart`]],
        [`settings`, begun.settings, [agent]],
        [`undo`, begun.undo, [agent]],
    ])(`%s begins, and leaves the address, so a reload does not begin it again`, async (act, press, asked) => {
        const { at, app } = await openedOn(`/s/shop/agents/cnv_shop?view=whole&act=${act}`);
        expect([press.mock.calls, at]).toEqual([[asked], `/s/shop/agents/cnv_shop?view=whole`]);
        app.unmount();
    });

    it(`waits until the agents are known`, async () => {
        const known = ref(false);
        const { settle, app } = await openedOn(`/s/shop/agents/cnv_shop?view=whole&act=settings`, known);
        expect(begun.settings).not.toHaveBeenCalled();
        known.value = true;
        await settle();
        expect(begun.settings).toHaveBeenCalledTimes(1);
        app.unmount();
    });

    it(`begins nothing it does not know, or on an agent that is gone`, async () => {
        const acts = [`/s/shop/agents/cnv_shop?act=unheard-of`, `/s/shop/agents/cnv_gone?act=share`];
        for (const address of acts) {
            (await openedOn(address)).app.unmount();
        }
        expect(Object.values(begun).flatMap(({ mock }) => mock.calls)).toEqual([]);
    });

    it(`opens an earlier chat by its stored session, on the page of the conversation that holds it`, async () => {
        const { at, app } = await openedOn(`/s/shop/agents/ses_old?view=whole&act=session`);
        expect(begun.open.mock.calls).toEqual([[`ses_old`]]);
        expect(at).toBe(`/s/shop/agents/${useChat().active.value.conversationId}?view=whole`);
        app.unmount();
    });
});
