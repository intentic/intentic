import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";

// Same edges useAgents.test.ts cuts: importing the fleet store pulls in useChat and the app shell behind it.
jest.doMock("../../app/analytics", () => ({ track: jest.fn(), replaySessionId: () => undefined, noteTurnCompleted: jest.fn() }));
jest.doMock("../../client/sandbox/useSandbox", () => {
    return {
        useSandbox: () => ({ activeSandboxId: ref<string | undefined>(undefined), active: ref(undefined), reachable: ref(false) }),
        sandboxKey: (...parts: unknown[]) => [...parts, `sbx-1`],
    };
});
// The read marker, the one daemon write this gate decides.
const seen = jest.fn();
jest.doMock("../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ agents: { seen } }) }));
jest.doMock("../../client/sandbox/sandboxClient", () => ({ sandboxJson: jest.fn(), sandboxRequest: jest.fn() }));

import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { nextTick, ref } from "vue";
import { NO_ATTENTION } from "../agent-status/agentStatus-lanes";
import { Conversation } from "../conversations/session/conversation";
import { useChat } from "../conversations/run/useChat";
import { BACK_FOR_MS } from "./readInFront";
import { useAgents } from "./useAgents";
import { setAgents } from "./useAgents-registry";

// The fleet store itself, whose watch is the gate under test.
const { fleet } = useAgents();

// A turn landing while its conversation is watched is not news; the card must not badge. Watching means the reader is in
// the app, with this window on screen and that chat focused: a window on a second monitor, which the chime rings for,
// keeps the mark that says what it rang about.

// jsdom's `visibilityState` and `hasFocus` can't be set directly, so they're dressed by hand the way the browser would
// report them.
const look = (doc: Document, { visible, focused }: { visible: boolean; focused: boolean }): void => {
    Object.defineProperty(doc, `visibilityState`, { value: visible ? `visible` : `hidden`, configurable: true });
    Object.defineProperty(doc, `hasFocus`, { value: () => focused, configurable: true });
    doc.dispatchEvent(new Event(`visibilitychange`));
};

// An agent opened once (seenAt) that worked since (updatedAt) with no turn in flight: the state this gate decides.
const worked = (id: string): AgentSummary => ({
    id,
    status: `landed`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 2_000,
    seenAt: 1_000,
    attention: NO_ATTENTION,
});

beforeEach(() => {
    resetSandboxScope();
    seen.mockReset().mockImplementation(async ({ id }: { id: string }) => worked(id));
    jest.useFakeTimers();
});

afterEach(() => {
    jest.useRealTimers();
    look(document, { visible: true, focused: false });
});

it.each([
    [`clears`, `the reader in this window`, { visible: true, focused: true }, true],
    [`stands`, `this window beside the one they type in`, { visible: true, focused: false }, false],
    [`stands`, `this window out of sight`, { visible: false, focused: false }, false],
] as const)(`%s for the focused chat with %s`, async (_badge, _where, how, clears) => {
    look(document, how);
    await nextTick();
    useChat().conversations.value = [new Conversation(`a1`)];
    setAgents([worked(`a1`)], 1);
    await nextTick();
    expect(fleet.value.map((agent) => agent.id)).toEqual([`a1`]);
    expect(seen.mock.calls).toEqual(clears ? [[{ id: `a1` }]] : []);
});

// The card's corner says a review's ending on its behalf, so the open chat's card would keep the word while it is read.
it(`reads the focused chat again when a review under its card ends, and not for a subagent's ending`, async () => {
    look(document, { visible: true, focused: true });
    await nextTick();
    useChat().conversations.value = [new Conversation(`a1`)];
    const parent: AgentSummary = { ...worked(`a1`), status: `running`, startedAt: 1_500 };
    const helper: AgentSummary = { ...worked(`h1`), startedBy: `agent:a1` };
    setAgents([parent, helper], 1);
    await nextTick();
    expect(seen.mock.calls).toEqual([]);
    setAgents([parent, helper, { ...worked(`r1`), startedBy: `agent:a1`, fresh: { of: `a1`, kind: `review`, at: 1 } }], 2);
    await nextTick();
    expect(seen.mock.calls).toEqual([[{ id: `a1` }]]);
});

it(`keeps the mark a moment once the reader is back, long enough to see which card it is`, async () => {
    look(document, { visible: true, focused: false });
    await nextTick();
    useChat().conversations.value = [new Conversation(`a1`)];
    setAgents([worked(`a1`)], 1);
    await nextTick();
    look(document, { visible: true, focused: true });
    await nextTick();
    jest.advanceTimersByTime(BACK_FOR_MS - 1);
    expect(seen.mock.calls).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(seen.mock.calls).toEqual([[{ id: `a1` }]]);
});
