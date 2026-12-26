import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";

// Same edges useAgents.onScreen.test.ts cuts: importing the fleet store pulls in useChat and the app shell behind it.
jest.doMock("../../app/analytics", () => ({ track: jest.fn(), replaySessionId: () => undefined, noteTurnCompleted: jest.fn() }));
jest.doMock("../../client/sandbox/useSandbox", () => ({
    useSandbox: () => ({ activeSandboxId, active: ref(undefined), connection: ref({ everOnline: true }), reachable: ref(false) }),
    sandboxKey: (...parts: unknown[]) => [...parts, `sbx-1`],
}));
jest.doMock("../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ agents: { seen: jest.fn() } }) }));
jest.doMock("../../client/sandbox/sandboxClient", () => ({ sandboxJson: jest.fn(), sandboxRequest: jest.fn() }));
jest.doMock("../../features/sandbox/overview/useSandboxAvailability", () => ({ useSandboxAvailability: () => ref(`live`) }));
jest.doMock("../../models/alerts/useAlertDesk", () => ({ useAlertDesk: () => ({ front: ref(undefined) }) }));
// The one thing heard.
const rung = jest.fn();
jest.doMock("../../workbench/browser-tab/chimes", () => ({ ringOnce: async (chime: string) => rung(chime), CHIME_GAP_MS: 4_000 }));

import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { effectScope, nextTick, ref } from "vue";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { NO_ATTENTION } from "../../models/agent-status/agentStatus-lanes";
import { setAgents } from "../../models/fleet/useAgents-registry";
import { receiveReaderNote } from "../../workbench/browser-tab/readerHere";
import { chimeAsks, chimeFinished } from "../../workbench/browser-tab/tabPreferences";
import { startBrowserTab } from "./browserTab";
import { STANDS_MS } from "./newsHold";

const card = (over: Partial<AgentSummary> = {}): AgentSummary => ({
    id: `a1`,
    status: `running`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 1_000,
    startedBy: `ada@example.com`,
    attention: NO_ATTENTION,
    ...over,
});
const asks = { ...NO_ATTENTION, leftOpen: true };

let rev = 0;
// One roster frame, and what the runner made of it.
const says = async (over: Partial<AgentSummary>): Promise<void> => {
    rev += 1;
    setAgents([card(over)], rev, true);
    await nextTick();
};
const scope = effectScope(true);

beforeEach(async () => {
    jest.useFakeTimers();
    resetSandboxScope();
    activeSandboxId.value = `sbx-1`;
    chimeAsks.value = true;
    chimeFinished.value = true;
    rung.mockReset();
    scope.run(startBrowserTab);
    await says({});
});
afterEach(() => {
    scope.stop();
    jest.useRealTimers();
});

// Nobody has the focus in a test page: the reader is away throughout, as somebody in another app is.
it(`rings for what stands, and never for a card on its way to somewhere else`, async () => {
    // A turn that ended, and nothing after it.
    await says({ status: `idle` });
    expect(rung.mock.calls).toEqual([]);
    jest.advanceTimersByTime(STANDS_MS.finished);
    expect(rung.mock.calls).toEqual([[`finished`]]);

    // Another turn takes the card back to Active before it has stood in Finished.
    rung.mockReset();
    await says({});
    await says({ status: `landed` });
    jest.advanceTimersByTime(STANDS_MS.finished - 1);
    await says({});
    jest.advanceTimersByTime(60_000);
    expect(rung.mock.calls).toEqual([]);

    // Its closing words, read a few seconds on, ask something: one sound, the ask's.
    await says({ status: `landed` });
    jest.advanceTimersByTime(6_000);
    await says({ status: `landed`, attention: asks });
    jest.advanceTimersByTime(60_000);
    expect(rung.mock.calls).toEqual([[`asks`]]);

    // The reader comes back before it has stood: the board tells them.
    rung.mockReset();
    await says({});
    await says({ status: `landed` });
    receiveReaderNote({ kind: `focus`, id: `window`, focused: true, sandbox: `sbx-1` });
    await nextTick();
    receiveReaderNote({ kind: `focus`, id: `window`, focused: false });
    await nextTick();
    jest.advanceTimersByTime(60_000);
    expect(rung.mock.calls).toEqual([]);

    // A review the reader opened on a card, which hangs under it as a subagent would.
    const review = { startedBy: `agent:a0`, owner: { email: `ada@example.com`, since: 1 }, fresh: { of: `a0`, kind: `review` as const, at: 1 } };
    await says(review);
    await says({ ...review, status: `idle` });
    jest.advanceTimersByTime(STANDS_MS.finished);
    expect(rung.mock.calls).toEqual([[`finished`]]);
    rung.mockReset();

    // Main's CI repair, an extension's run named for the reader: a routine at the foot of Finished, until it fails.
    const run = { extension: { id: `intentic.pipelines`, job: `pipeline-repair` } };
    await says(run);
    await says({ ...run, status: `idle` });
    jest.advanceTimersByTime(60_000);
    expect(rung.mock.calls).toEqual([]);
    await says(run);
    await says({ ...run, status: `error` });
    jest.advanceTimersByTime(STANDS_MS.asks);
    expect(rung.mock.calls).toEqual([[`asks`]]);
});
