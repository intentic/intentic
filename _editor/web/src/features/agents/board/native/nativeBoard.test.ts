// What the Android app is told of the board (NativeBoardFeed), through the real stores: the cards that are no agent's, the lines
// the web's card of an agent says beyond the app's own, and what a press the app sends back does. The app draws whatever
// arrives here, so a word missing from these messages is missing from the phone.
import "@intentic/testing/dom";
import { type Ask, resetSandboxScope } from "@intentic/extension-api";
import { waitFor } from "@intentic/testing/bun";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { t } from "@intentic/ui/i18n";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { createApp, h, nextTick, type App } from "vue";
import type { NativeCard, NativeFace } from "../../../../app/environments/nativeApp";

// Whether this page is the app's is read once, as the first module asks, so the tab says so before any is imported.
sessionStorage.setItem(`intentic.embed`, `native`);
sessionStorage.setItem(`intentic.embed.board`, `cards`);
const { activeSandboxId } = await import("../../../../app/storage/activeSandbox");
const { nativeCardPressed, nativeMenu } = await import("../../../../app/environments/nativeCardPresses");
const { queryClient } = await import("../../../../lib/queryPersistence");
const { NO_ATTENTION } = await import("../../../../models/agent-status/agentStatus-lanes");
const { setAgents } = await import("../../../../models/fleet/useAgents-registry");
const { router } = await import("../../../../router");
const { registerAskSource } = await import("../../../asks/askSources");
const { default: NativeBoardFeed } = await import("./NativeBoardFeed.vue");

interface Told {
    readonly kind: string;
    readonly sandbox: string;
    readonly cards: readonly NativeCard[];
    readonly count: number;
    readonly stands: readonly string[];
    readonly faces: readonly NativeFace[];
    readonly starters?: readonly { readonly label: string }[];
}

const heard: Told[] = [];
const said = (): Told => heard.at(-1) ?? { kind: ``, sandbox: ``, cards: [], count: 0, stands: [], faces: [] };
let app: App | undefined;
const mount = (): void => {
    app = createApp({ render: () => h(NativeBoardFeed) });
    app.use(router);
    app.use(VueQueryPlugin, { queryClient });
    app.mount(document.body.appendChild(document.createElement(`div`)));
};

const agent = (id: string, over: Partial<AgentSummary> = {}): AgentSummary => ({
    id,
    title: `agent ${id}`,
    status: `landed`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 1_000,
    attention: NO_ATTENTION,
    ...over,
});
const faceOf = (id: string): NativeFace | undefined => said().faces.find((face) => face.agent === id);
const lines = (id: string): readonly string[] => (faceOf(id)?.rows ?? []).map(({ title }) => title);

beforeEach(() => {
    localStorage.clear();
    heard.length = 0;
    window.intenticNative = { postMessage: (text) => void (JSON.parse(text).kind === `board` && heard.push(JSON.parse(text))) };
    resetSandboxScope();
    activeSandboxId.value = `a1b2c3d4e5f6`;
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.replaceChildren();
    delete window.intenticNative;
    queryClient.clear();
    jest.restoreAllMocks();
});

it(`says nothing before the roster is known, and then the sandbox it speaks of`, async () => {
    mount();
    await nextTick();
    expect(heard).toEqual([]);
    setAgents([agent(`a`)], 100);
    await waitFor(() => expect(said()).toMatchObject({ kind: `board`, sandbox: `a1b2c3d4e5f6`, cards: [], count: 0, stands: [] }));
});

it(`tells what a person is asked as cards in Attention, those past the first few behind one press`, async () => {
    const ask = (id: string, over: Partial<Ask> = {}): Ask => ({ id, facet: `actions`, kind: `Post`, title: `Post ${id}`, ...over });
    const held = registerAskSource(`posts`, { view: `approvals`, asks: () => [`a`, `b`, `c`, `d`, `e`].map((id) => ask(id)), open: () => undefined });
    try {
        setAgents([], 100);
        mount();
        await waitFor(() => expect(said().cards.map(({ title, pile }) => [title, pile])).toEqual([[`Post a`, undefined], [`Post b`, undefined], [`Post c`, undefined], [`Post d`, `asks`], [`Post e`, `asks`]]));
        expect(said().count).toBe(5);
        expect(said().cards[0]).toMatchObject({ lane: `attention`, at: `under`, says: `Post` });
        expect(said().cards[0]?.presses).toEqual([{ id: `review`, label: t(`agents.asks.review`), main: true, opens: true }]);
    } finally {
        held.dispose();
    }
});

it(`offers the tasks to start with while nothing was ever started, and not after`, async () => {
    setAgents([], 100);
    mount();
    await waitFor(() => expect(said().starters?.length).toBeGreaterThan(0));
    setAgents([agent(`a`)], 101);
    await waitFor(() => expect(said().starters).toBeUndefined());
});

it(`answers an agent's menu for the app, and runs the press it is sent back`, async () => {
    setAgents([agent(`a`)], 100);
    mount();
    await waitFor(() => expect(nativeMenu(`a`).map(({ id }) => id)).toContain(`share`));
    expect(nativeMenu(`a`).find(({ id }) => id === `share`)?.path).toBe(`/agents/a?view=whole&act=share`);
    expect(nativeMenu(`nobody`)).toEqual([]);
    expect(nativeCardPressed(`menu:a`, `claim`)).toBe(false);
});

describe(`an agent's card`, () => {
    it(`says what it runs on, and by its automation's name when it is one's run`, async () => {
        setAgents([agent(`a`, { model: `claude-opus-5-5`, runner: `inwin` }), agent(`b`, { origin: { automationId: `nightly-docs`, provider: `watch` } })], 100);
        mount();
        await waitFor(() => expect(faceOf(`a`)?.facts).toContain(`inwin`));
        expect(faceOf(`a`)?.title).toBeUndefined();
        expect(faceOf(`b`)?.title).toBe(`nightly-docs`);
    });

    it(`says it loops, what it watches and until when, and offers to stop watching`, async () => {
        const deadlineAt = Date.now() + 20 * 60_000;
        setAgents(
            [
                agent(`loops`, { status: `running`, startedAt: 1, loop: { state: `running`, iteration: 2, maxIterations: 6, goal: `green tests` } as AgentSummary[`loop`] }),
                agent(`watches`, { awaitingWake: true, watches: [{ id: `w`, note: `CI on main`, deadlineAt, intervalSeconds: 60 }] as AgentSummary[`watches`] }),
            ],
            100,
        );
        mount();
        await waitFor(() => expect(lines(`loops`)[0]).toContain(`green tests`));
        const watch = faceOf(`watches`)?.rows?.[0];
        expect(watch).toMatchObject({ id: `watch`, title: `CI on main`, presses: [{ id: `unwatch`, label: t(`ui.action.stop`) }] });
        expect(watch?.end).toContain(`20`);
    });

    it(`says landed work was taken out, with Land again asking first, and nothing of an agent that took it out on purpose`, async () => {
        setAgents([agent(`mine`, { landedPresence: { landed: 3, present: 0 } }), agent(`tidied`, { landedPresence: { landed: 3, present: 0, removedBy: { kind: `agent`, title: `Tidy` } } } as Partial<AgentSummary>)], 100);
        mount();
        await waitFor(() => expect(faceOf(`mine`)?.rows?.[0]?.presses?.map(({ id, asks }) => [id, asks?.title])).toEqual([[`reland`, t(`agents.agentsView.landConfirmTitle`)]]));
        expect(faceOf(`tidied`)?.rows?.[0]).toMatchObject({ id: `away` });
        expect(faceOf(`tidied`)?.rows?.[0]?.presses).toBeUndefined();
    });

    it(`says of a private conversation only that it is private and whose, and leads to its gate`, async () => {
        setAgents([agent(`sealed`, { title: undefined, model: `claude-opus-5-5`, seal: { sealed: true, readers: [{ email: `ada@example.com`, name: `Ada Lovelace` }] } as AgentSummary[`seal`] })], 100);
        mount();
        await waitFor(() => expect(faceOf(`sealed`)).toEqual({ agent: `sealed`, title: t(`chat.seal.privateConversation`), facts: `Ada Lovelace`, path: `/agents/sealed?view=whole` }));
    });

    it(`says on the card why a press was refused`, async () => {
        setAgents([agent(`watches`, { awaitingWake: true, watches: [{ id: `w`, note: `CI on main`, deadlineAt: Date.now() + 60_000_000, intervalSeconds: 60 }] as AgentSummary[`watches`] })], 100);
        mount();
        await waitFor(() => expect(lines(`watches`)).toEqual([`CI on main`]));
        expect(nativeCardPressed(`agent:watches`, `unwatch`, `watch`)).toBe(true);
        await waitFor(() => expect(faceOf(`watches`)?.failure).toBe(`Your sandbox isn't reachable yet: finish setup so it registers its address.`));
        expect(nativeCardPressed(`agent:watches`, `gone`, `watch`)).toBe(false);
    });
});
