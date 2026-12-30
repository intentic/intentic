// One press of Send on a new chat of several models, over real conversations whose sandbox is played by hand: what each
// is sent, what one turned away or spent leaves, and that a second press sends nothing more.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import { computed, nextTick, ref, shallowRef } from "vue";
import { SandboxHttpError } from "../../../../client/sandbox/sandboxHttpError";
import type { SandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import type { OpeningRead } from "../../../../models/conversations/session/unsent/takeBack";
import { inSetup } from "../../../../testing/inSetup";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";

type RunBody = Parameters<SandboxRpc["agent"]["run"]>[0];
const run = jest.fn<SandboxRpc["agent"]["run"]>();
const attach = jest.fn<SandboxRpc["agent"]["attach"]>();
// a conversation reaches the daemon through the plain client, with no seam to hand it; only the daemon stands in.
jest.doMock("../../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ agent: { run, attach } }) }));
// the model lists are read once per page, and nothing here is about them.
jest.doMock("../../../../models/conversations/accounts/useChat-catalog", () => ({ loadProviderModels: jest.fn(async () => {}) }));

const { setDaemonRoutes } = await import("../../../../client/sandbox/useDaemonRoutes");
const { conversationView } = await import("../../../../models/conversations/panel/useChat-view");
const { Conversation } = await import("../../../../models/conversations/session/conversation");
const { seedFork } = await import("../../../../models/conversations/session/forkSeed");
const { alsoStart, startsOf } = await import("../../../../models/conversations/session/picks/severalStarts");
const { activeId, conversations, setConversations } = await import("../../../../models/conversations/tabs/useChat-tabs");
const { accountsLoaded, providerAccounts, translatorAccounts } = await import("../../../../models/providers/providerAccounts");
const { endpointsLoaded, perProvider } = await import("../../../../models/providers/providerCatalog");
const { inputHistoryFor } = await import("../../drafts/inputHistory");
const { useComposerSend } = await import("../pane/composerSend");
const { notStartedWhy } = await import("./startBeside");

const WORDS = `Fix the flaky login test`;
const FILE = { id: `u1`, name: `log.txt`, path: `.intentic/a/log.txt`, status: `done`, progress: 100 } as const;
const OPUS = { provider: `claude`, value: `claude-opus-5-5` } as const;
const GPT = { provider: `codex`, value: `gpt-5-6` } as const;
const GROK = { provider: `grok`, value: `grok-4` } as const;

let unmount: (() => void) | undefined;
// A new chat on Opus and the models given, on screen in its composer.
const composerOf = (...also: readonly { readonly provider: string; readonly value: string }[]) => {
    const chat = new Conversation();
    setConversations([chat], chat.conversationId, `test`);
    chat.selection.apply({ kind: `selectModel`, pick: OPUS });
    const others = also.map((pick) => alsoStart(chat, pick)!);
    const beforeSend = jest.fn<(chat: InstanceType<typeof Conversation>, text: string, editorContext: boolean) => OpeningRead | undefined>(() => undefined);
    const armLimitResend = jest.fn((_chat: InstanceType<typeof Conversation>) => Promise.resolve());
    const { result: send, stop } = inSetup(() =>
        useComposerSend({
            view: conversationView(computed(() => chat), () => undefined, () => Promise.resolve()),
            voiceAgent: ref(false),
            editorContext: { include: ref(false), forSend: () => undefined },
            runThrough: { armed: computed(() => false), clearFailures: jest.fn(), claimSend: () => false },
            route: { beforeSend, reads: () => false },
            history: shallowRef(inputHistoryFor(`sb-several`)),
            away: ref(false),
            canDrive: ref(true),
            mobile: ref(false),
            words: computed(() => ({ provider: `Claude`, editDropped: 0 })),
            pin: jest.fn(),
            refocus: jest.fn(),
            nudgeConnect: jest.fn(),
            armLimitResend,
            limitArmed: ref(false),
            laterOffered: ref(true),
            titleOf: () => undefined,
        }),
    );
    unmount = stop;
    return { chat, others, send, beforeSend, armLimitResend };
};
const bodies = (): RunBody[] => run.mock.calls.map(([body]) => body);
const sentTo = (chat: InstanceType<typeof Conversation>): RunBody | undefined => bodies().find((body) => body.conversationId === chat.conversationId);
// The sandbox takes every message and keeps working on it, but for the conversations it turns away.
const sandboxTakes = (turnsAway: () => ReadonlyMap<string, string> = () => new Map()): void => {
    run.mockImplementation(async ({ conversationId }) => {
        const why = turnsAway().get(conversationId!);
        if (why !== undefined) {
            throw new SandboxHttpError(409, why);
        }
        return { delivered: `started`, run: `run-${conversationId}` };
    });
    attach.mockImplementation(() => new Promise(() => {}));
};

beforeEach(() => {
    setDaemonRoutes([`agent.queueSchedule`]);
    accountsLoaded.value = true;
    endpointsLoaded.value = true;
    providerAccounts.value = {
        ...perProvider(() => []),
        claude: [{ id: `a1`, label: `Claude`, connectedAt: 1 }],
        grok: [{ id: `g1`, label: `Grok`, connectedAt: 1 }],
    };
    translatorAccounts.value = { codex: [{ name: `ada`, label: `ada` }], grok: [], kimi: [], gemini: [] };
    stubGlobal(`requestAnimationFrame`, (callback: FrameRequestCallback): number => {
        callback(0);
        return 0;
    });
    stubGlobal(`cancelAnimationFrame`, () => {});
});
afterEach(() => {
    unmount?.();
    unmount = undefined;
    run.mockReset();
    attach.mockReset();
    inputHistoryFor(`sb-several`).reset();
    accountsLoaded.value = false;
    endpointsLoaded.value = false;
    providerAccounts.value = perProvider(() => []);
    translatorAccounts.value = { codex: [], grok: [], kimi: [], gemini: [] };
    unstubAllGlobals();
    resetSandboxScope();
});

it(`starts one conversation per model on the same message, files and settings, and stays in the first`, async () => {
    sandboxTakes();
    const { chat, others, send } = composerOf(GPT, GROK);
    chat.selection.apply({ kind: `set`, picks: { actsAs: `reviewer`, startIn: `shop` } });
    others[0]!.selection.apply({ kind: `setFast`, fast: true });
    chat.draft.value = WORDS;
    chat.attachments.value = [FILE];
    expect([send.starts.value, send.sendHint.value]).toEqual([3, undefined]);

    send.submit();
    await waitFor(() => expect(run).toHaveBeenCalledTimes(3));
    expect(bodies().map((body) => [body.conversationId, body.agent, body.model])).toEqual([
        [chat.conversationId, `claude`, OPUS.value],
        [others[0]!.conversationId, `codex`, GPT.value],
        [others[1]!.conversationId, `grok`, GROK.value],
    ]);
    for (const body of bodies()) {
        expect(body).toMatchObject({ prompt: WORDS, title: WORDS, attachments: [FILE.path], isolated: true, actsAs: `reviewer`, startIn: `shop` });
    }
    // Three messages, each its own, so the sandbox takes none for a resend of another.
    expect(new Set(bodies().map((body) => body.messageId)).size).toBe(3);

    expect(conversations.value).toEqual([chat, ...others]);
    expect(activeId.value).toBe(chat.conversationId);
    expect([chat.draft.value, chat.attachments.value, startsOf(chat)]).toEqual([``, [], [chat]]);
    // Told apart by what a card says: one title, a model each.
    expect(others.map((start) => start.title.value)).toEqual([chat.title.value, chat.title.value]);
});

it(`starts every one of them from where a fork of the first message was cut, its files of that time included`, async () => {
    sandboxTakes();
    const { chat, send } = composerOf(GPT);
    seedFork(chat, new Conversation(), 0, `then`, false);
    chat.draft.value = WORDS;
    const link = chat.pendingForkOf.value;
    send.submit();
    await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    expect(link).toMatchObject({ keep: 0, files: `then` });
    expect(bodies().map((body) => body.forkOf)).toEqual([link, link]);
});

it(`starts the set once however often Send is pressed`, async () => {
    sandboxTakes();
    const { chat, send } = composerOf(GPT);
    chat.draft.value = WORDS;
    send.submit();
    send.submit();
    await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    send.submit();
    await nextTick();
    expect(run).toHaveBeenCalledTimes(2);
    // What is typed next is the first one's alone.
    expect(send.starts.value).toBe(1);
});

it(`starts the others where one is turned away, which keeps the words and says why`, async () => {
    const away = new Map<string, string>();
    sandboxTakes(() => away);
    const { chat, others, send } = composerOf(GPT, GROK);
    away.set(others[0]!.conversationId, `This sandbox is full.`);
    chat.draft.value = WORDS;
    chat.attachments.value = [FILE];
    send.submit();
    await waitFor(() => expect(notStartedWhy(others[0]!)).toBe(`This sandbox is full.`));
    expect([others[0]!.draft.value, others[0]!.attachments.value.map(({ path }) => path)]).toEqual([WORDS, [FILE.path]]);
    expect(conversations.value).toContain(others[0]!);
    expect(chat.startedBeside.value).toEqual(others);
    expect([notStartedWhy(others[1]!), chat.turn.liveRun.value !== undefined, others[1]!.turn.liveRun.value !== undefined]).toEqual([undefined, true, true]);
    expect(chat.draft.value).toBe(``);
});

it(`puts the set back where the first is turned away too, so one more press starts what did not start`, async () => {
    const away = new Map<string, string>();
    sandboxTakes(() => away);
    const { chat, others, send } = composerOf(GPT, GROK);
    away.set(chat.conversationId, `This sandbox is full.`).set(others[0]!.conversationId, `This sandbox is full.`);
    chat.draft.value = WORDS;
    send.submit();
    await waitFor(() => expect(startsOf(chat)).toEqual([chat, others[0]!]));
    expect(conversations.value).toEqual([chat, others[1]!]);
    expect([chat.draft.value, others[0]!.draft.value]).toEqual([WORDS, ``]);

    away.clear();
    run.mockClear();
    send.submit();
    await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    expect(bodies().map((body) => [body.conversationId, body.prompt])).toEqual([
        [chat.conversationId, WORDS],
        [others[0]!.conversationId, WORDS],
    ]);
    expect(conversations.value).toEqual([chat, others[0]!, others[1]!]);
});

it(`books the start whose account is spent for its own reopen, and starts the rest now`, async () => {
    sandboxTakes();
    const resetsAt = Math.floor(Date.now() / 1_000) + 3_600;
    providerAccounts.value = {
        ...providerAccounts.value,
        grok: [
            {
                id: `g1`,
                label: `Grok`,
                connectedAt: 1,
                usage: { measuredAt: Date.now(), groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:5h`, periodSeconds: 18_000, gates: `all`, utilization: 100, resetsAt }] }] },
            },
        ],
    };
    const { chat, others, send, armLimitResend } = composerOf(GROK);
    chat.draft.value = WORDS;
    // Said before the press, by model: which goes now, and which waits for its account.
    expect(send.sendHint.value).toMatchObject({ title: `Starts 2 chats`, rows: [{ value: `now` }, { value: expect.stringMatching(/\d/) }] });
    expect([send.scheduledLabel.value, send.starts.value]).toEqual([undefined, 2]);
    send.submit();
    await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    expect([sentTo(chat)?.sendAt, sentTo(others[0]!)?.sendAt]).toEqual([undefined, resetsAt * 1_000]);
    expect(armLimitResend.mock.calls).toEqual([[others[0]!]]);
});

it(`keeps the set with the words where the first message's reading is stopped before it went`, async () => {
    sandboxTakes();
    const { chat, others, send, beforeSend } = composerOf(GPT);
    const drop = jest.fn();
    beforeSend.mockReturnValueOnce({ done: new Promise(() => {}), drop });
    chat.draft.value = WORDS;
    send.submit();
    expect([chat.draft.value, startsOf(chat)]).toEqual([``, [chat]]);
    chat.turn.back.reading.value!();
    expect([chat.draft.value, startsOf(chat), run.mock.calls.length, drop.mock.calls.length]).toEqual([WORDS, [chat, ...others], 0, 1]);
});

it(`sends a chat on one model as ever: one message, no chat beside it`, async () => {
    sandboxTakes();
    const { chat, send } = composerOf();
    chat.draft.value = WORDS;
    expect([send.starts.value, send.sendHint.value]).toEqual([1, undefined]);
    send.submit();
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    expect(conversations.value).toEqual([chat]);
    expect(chat.startedBeside.value).toEqual([]);
});
