// Whose chat the presses may act on, and what each press leaves behind: a session let go, or a transcript emptied with every copy a later read would paint from.
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { SessionRef } from "../run/turnRequest";
import { ref } from "vue";
import * as actualSandboxRpc from "../../../client/sandbox/sandboxRpc";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

type ById = { readonly id: string };
const startFresh = jest.fn<(input: ById) => Promise<{ ok: true }>>();
const newTopic = jest.fn<(input: ById) => Promise<{ ok: true }>>();
const clearHistory = jest.fn<(input: ById) => Promise<{ dropped: number }>>();
// Snapshotted before the mock replaces the module: a namespace is a live binding.
const realSandboxRpc = { ...actualSandboxRpc };
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({
    ...realSandboxRpc,
    sandboxRpc: fakeSandboxRpc({ agents: { startFresh, newTopic, clearHistory } }),
}));

const memory = await import("./longLivedMemory");
type MemoryChat = import("./longLivedMemory").MemoryChat;
const { startsOver } = memory;

// The parts of a conversation each press touches, as the real one holds them.
const SESSION: SessionRef = { id: `s1`, provider: `claude`, account: undefined, harness: `claude-code` };
const conversationOf = () => {
    const clearRecord = jest.fn(async () => {});
    const chat: MemoryChat = { conversationId: `c1`, box: ref<string | undefined>(undefined), session: ref<SessionRef | undefined>(SESSION), transcript: { clearRecord } };
    return { chat, clearRecord };
};

beforeEach(() => {
    startFresh.mockReset();
    newTopic.mockReset();
    clearHistory.mockReset();
});

it(`offers the presses on a long-lived chat, and of homes on the reader's own only`, () => {
    expect(startsOver({ longLived: true, startedBy: `bo@example.com` }, `ada@example.com`)).toBe(true);
    expect(startsOver({ home: true, startedBy: `Ada@example.com` }, `ada@example.com`)).toBe(true);
    expect(startsOver({ home: true, startedBy: `bo@example.com` }, `ada@example.com`)).toBe(false);
    expect(startsOver({ home: true }, `ada@example.com`)).toBe(true);
    expect(startsOver({ home: true, startedBy: `bo@example.com` }, undefined)).toBe(true);
    expect(startsOver({ startedBy: `ada@example.com` }, `ada@example.com`)).toBe(false);
});

it(`waits for a turn at work and one parked on a question, never for a settled chat with a question left open`, () => {
    const attention = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
    const held = (status: AgentSummary[`status`]) => memory.memoryHeld({ status, attention });
    expect(held(`running`)).toBe(true);
    expect(held(`awaiting`)).toBe(true);
    expect(held(`idle`)).toBe(false);
    expect(memory.memoryHeld({ status: `idle`, attention: { ...attention, leftOpen: true } })).toBe(false);
});

describe(`the presses`, () => {
    it(`starts fresh and lets the old session go`, async () => {
        startFresh.mockResolvedValue({ ok: true });
        const { chat, clearRecord } = conversationOf();
        expect(await memory.startFresh(chat)).toBeUndefined();
        expect(chat.session.value).toBeUndefined();
        expect(clearRecord).not.toHaveBeenCalled();
    });

    it(`starts a new topic in this chat, its messages left on screen`, async () => {
        newTopic.mockResolvedValue({ ok: true });
        const { chat, clearRecord } = conversationOf();
        expect(await memory.startTopic(chat)).toBeUndefined();
        expect(newTopic.mock.calls[0]?.[0]).toEqual({ id: `c1` });
        expect(chat.session.value).toBeUndefined();
        expect(clearRecord).not.toHaveBeenCalled();
    });

    it(`clears the history and empties this window's copy of it`, async () => {
        clearHistory.mockResolvedValue({ dropped: 42 });
        const { chat, clearRecord } = conversationOf();
        expect(await memory.clearHistory(chat)).toBeUndefined();
        expect(clearRecord).toHaveBeenCalledTimes(1);
    });

    it(`says a turn holds the chat in the reader's words, and leaves everything as it was`, async () => {
        clearHistory.mockRejectedValue(new SandboxHttpError(409, `Your assistant is working right now.`));
        startFresh.mockRejectedValue(new SandboxHttpError(500, `disk full`));
        const { chat, clearRecord } = conversationOf();
        expect(await memory.clearHistory(chat)).toBe(`It's working right now: wait for it to finish, or stop it first.`);
        expect(await memory.startFresh(chat)).toBe(`disk full`);
        expect(clearRecord).not.toHaveBeenCalled();
        expect(chat.session.value).toEqual(SESSION);
    });
});
