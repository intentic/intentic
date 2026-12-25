// Whose home the presses may act on, and what each press leaves behind: a session let go, or a transcript emptied with every copy a later read would paint from.
import type { SessionRef } from "../conversations/run/turnRequest";
import { ref } from "vue";
import * as actualSandboxRpc from "../../client/sandbox/sandboxRpc";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";

const startFreshHome = jest.fn<() => Promise<{ ok: true }>>();
const clearHomeHistory = jest.fn<() => Promise<{ dropped: number }>>();
// Snapshotted before the mock replaces the module: a namespace is a live binding.
const realSandboxRpc = { ...actualSandboxRpc };
jest.doMock(`../../client/sandbox/sandboxRpc`, () => ({
    ...realSandboxRpc,
    sandboxRpc: fakeSandboxRpc({ agents: { startFreshHome, clearHomeHistory } }),
}));

const homeMemory = await import("./homeMemory");
type HomeChat = import("./homeMemory").HomeChat;
const { ownHome } = homeMemory;

// The parts of a conversation each press touches, as the real one holds them.
const SESSION: SessionRef = { id: `s1`, provider: `claude`, account: undefined, harness: `claude-code` };
const conversationOf = () => {
    const clearRecord = jest.fn(async () => {});
    const chat: HomeChat = { box: ref<string | undefined>(undefined), session: ref<SessionRef | undefined>(SESSION), transcript: { clearRecord } };
    return { chat, clearRecord };
};

beforeEach(() => {
    startFreshHome.mockReset();
    clearHomeHistory.mockReset();
});

it(`offers the presses on the reader's own home only`, () => {
    expect(ownHome({ home: true, startedBy: `Ada@example.com` }, `ada@example.com`)).toBe(true);
    expect(ownHome({ home: true, startedBy: `bo@example.com` }, `ada@example.com`)).toBe(false);
    expect(ownHome({ home: true }, `ada@example.com`)).toBe(true);
    expect(ownHome({ home: true, startedBy: `bo@example.com` }, undefined)).toBe(true);
    expect(ownHome({ startedBy: `ada@example.com` }, `ada@example.com`)).toBe(false);
});

describe(`the two presses`, () => {
    it(`starts fresh and lets the old session go`, async () => {
        startFreshHome.mockResolvedValue({ ok: true });
        const { chat, clearRecord } = conversationOf();
        expect(await homeMemory.startFreshHome(chat)).toBeUndefined();
        expect(chat.session.value).toBeUndefined();
        expect(clearRecord).not.toHaveBeenCalled();
    });

    it(`clears the history and empties this window's copy of it`, async () => {
        clearHomeHistory.mockResolvedValue({ dropped: 42 });
        const { chat, clearRecord } = conversationOf();
        expect(await homeMemory.clearHomeHistory(chat)).toBeUndefined();
        expect(clearRecord).toHaveBeenCalledTimes(1);
    });

    it(`says a turn holds the home in the reader's words, and leaves everything as it was`, async () => {
        clearHomeHistory.mockRejectedValue(new SandboxHttpError(409, `Your assistant is working right now.`));
        startFreshHome.mockRejectedValue(new SandboxHttpError(500, `disk full`));
        const { chat, clearRecord } = conversationOf();
        expect(await homeMemory.clearHomeHistory(chat)).toBe(`Your assistant is working right now: wait for it to finish, or stop it first.`);
        expect(await homeMemory.startFreshHome(chat)).toBe(`disk full`);
        expect(clearRecord).not.toHaveBeenCalled();
        expect(chat.session.value).toEqual(SESSION);
    });
});
