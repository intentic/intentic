import { resetSandboxScope } from "@intentic/extension-api";
import type { SandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

// A permission answered on the board card: what it may answer, what it sends, and that the card reads answered from the
// press and asks again when the sandbox did not take it.

// The daemon's reply route, the only call an answer makes.
const replyRoute = jest.fn<SandboxRpc["agent"]["reply"]>();

// The fleet store pulls the app shell at import time; the same cuts as useAgents-provisional.test.ts.
jest.doMock("../../../app/analytics", () => ({ track: jest.fn(), replaySessionId: () => undefined, noteTurnCompleted: jest.fn() }));
jest.doMock("../../../client/sandbox/useSandbox", () => ({
    useSandbox: () => ({ activeSandboxId: ref<string | undefined>(undefined), reachable: ref(false) }),
}));
jest.doMock("../../../app/storage/activeSandbox", () => ({ activeSandboxId: ref<string | undefined>(undefined), sandboxKey: (...parts: unknown[]) => [...parts, `sbx-1`] }));
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ agent: { reply: replyRoute } }) }));
jest.doMock("../../../client/sandbox/sandboxClient", () => ({ sandboxJson: jest.fn(), sandboxRequest: jest.fn() }));
jest.doMock("../../../app/clientDiagnostics", () => ({ reportClient: jest.fn() }));

import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { ref } from "vue";
import { NO_ATTENTION } from "../../agent-status/agentStatus-lanes";
import { SKIP_CALL } from "../../conversations/session/cardReplies";
import { answerableAsk, answerFromBoard } from "./boardAnswer";
import { useAgents } from "../useAgents";
import { setAgents } from "../useAgents-registry";

const ASK = { requestId: `perm-1`, ask: "Run `pnpm build`?" };
const asking = (over: Partial<AgentSummary> = {}): AgentSummary => ({
    id: `c1`,
    status: `awaiting`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 1_000,
    attention: { ...NO_ATTENTION, permission: true },
    permissionAsk: ASK,
    ...over,
});

const shown = () => useAgents().fleet.value.find((agent) => agent.id === `c1`);

beforeEach(() => {
    resetSandboxScope();
    setAgents([asking()], 1);
});

// A sandbox older than the field raises the flag alone: the drill-in to the chat stays the one way.
test("answers the permission its turn waits on, and nothing without the ask, the flag, or once archived", () => {
    expect(answerableAsk(asking())).toEqual(ASK);
    for (const over of [{ permissionAsk: undefined }, { attention: NO_ATTENTION }, { archivedAt: 5_000 }]) {
        expect(answerableAsk(asking(over))).toBeUndefined();
    }
});

test("allows this call alone, reading answered from the press", async () => {
    const answer = Promise.withResolvers<{ ok: true }>();
    replyRoute.mockReturnValue(answer.promise);
    const answered = answerFromBoard({ id: `c1` }, ASK, `once`);
    expect(shown()).toMatchObject({ status: `running`, attention: { permission: false } });
    answer.resolve({ ok: true });
    expect(await answered).toBe(true);
    expect(replyRoute.mock.lastCall?.[0]).toEqual({ kind: `permission`, requestId: `perm-1`, decision: `once` });
});

test("refuses the call and lets the turn carry on, and asks again when the sandbox did not take it", async () => {
    replyRoute.mockRejectedValue(new Error(`the turn ended`));
    expect(await answerFromBoard({ id: `c1` }, ASK, `skip`)).toBe(false);
    expect(replyRoute.mock.lastCall?.[0]).toEqual({ ...SKIP_CALL, requestId: `perm-1` });
    expect(shown()).toMatchObject({ status: `awaiting`, attention: { permission: true } });
});
