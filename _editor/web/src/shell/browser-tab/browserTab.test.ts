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
import { markJustSetUp } from "../../models/sandbox/live/justSetUp";
import { receiveReaderNote } from "../../workbench/browser-tab/readerHere";
import { chimeAsks, chimeFinished } from "../../workbench/browser-tab/tabPreferences";
import { startBrowserTab } from "./browserTab";
import { STANDS_MS } from "./newsBeforeDesk";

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
// One roster frame, and what the runner made of it. A card at work is on a turn of its own, answered at an instant of its own.
let turn = 1_000;
const says = async (over: Partial<AgentSummary>): Promise<void> => {
    rev += 1;
    turn += over.status === undefined ? 1 : 0;
    setAgents([card({ answeredAt: turn, ...over })], rev, true);
    await nextTick();
};
let scope = effectScope(true);

beforeEach(async () => {
    jest.useFakeTimers();
    resetSandboxScope();
    activeSandboxId.value = `sbx-1`;
    chimeAsks.value = true;
    chimeFinished.value = true;
    rung.mockReset();
    scope = effectScope(true);
    scope.run(startBrowserTab);
    await says({});
});
afterEach(() => {
    scope.stop();
    jest.useRealTimers();
});

// The clock moved on, and what came due told.
const passes = async (ms: number): Promise<void> => {
    jest.advanceTimersByTime(ms);
    await nextTick();
};
const HEARS = { asks: true, finished: true };
const reader = async (focused: boolean): Promise<void> => {
    receiveReaderNote({ kind: `focus`, id: `window`, focused, sandbox: `sbx-1` });
    await nextTick();
};

// Nobody has the focus in a test page: the reader is away throughout, as somebody in another app is.
it(`rings once for each piece of news the sandbox puts on a card while the reader is away, and for nothing else`, async () => {
    const now = Date.now();
    const told = { status: `idle` as const, answeredAt: now, hears: HEARS };
    // An ending on the board with no news on it: somebody else's, or one still settling.
    await says(told);
    jest.advanceTimersByTime(60_000);
    expect(rung.mock.calls).toEqual([]);
    const news = { id: `finished-1`, kind: `finished` as const, at: now + 10_000 };
    await says({ ...told, news });
    await says({ ...told, news, title: `Renamed` });
    expect(rung.mock.calls).toEqual([[`finished`]]);
    // Gone and back, as a card that moved to Attention and out again shows it: the same news.
    await says({ ...told, hears: HEARS });
    await says({ ...told, news });
    expect(rung.mock.calls).toHaveLength(1);
    await says({ ...told, attention: asks, news: { id: `asks-1`, kind: `asks`, at: now + 30_000 } });
    expect(rung.mock.calls).toEqual([[`finished`], [`asks`]]);

    // Told while the reader was here, or before this page was open: the board says it.
    rung.mockReset();
    await reader(true);
    await says({ ...told, news: { ...news, id: `finished-2` } });
    await reader(false);
    await says({ ...told, news: { ...news, id: `finished-2` } });
    await says({ ...told, news: { ...news, id: `finished-0`, at: now - 60_000 } });
    expect(rung.mock.calls).toEqual([]);
});

// compat(daemon<1.476.0): a sandbox that puts no news on its cards is read by this window alone
it(`rings for what stands on an older sandbox, and never for a card on its way to somewhere else`, async () => {
    // A turn that ended, and nothing after it.
    await says({ status: `idle` });
    expect(rung.mock.calls).toEqual([]);
    await passes(STANDS_MS.finished);
    expect(rung.mock.calls).toEqual([[`finished`]]);

    // Another turn takes the card back to Active before it has stood in Finished.
    rung.mockReset();
    await says({});
    await says({ status: `landed` });
    await passes(STANDS_MS.finished - 1);
    await says({});
    await passes(60_000);
    expect(rung.mock.calls).toEqual([]);

    // Its closing words, read a few seconds on, ask something: one sound, the ask's.
    await says({ status: `landed` });
    await passes(6_000);
    await says({ status: `landed`, attention: asks });
    await passes(60_000);
    expect(rung.mock.calls).toEqual([[`asks`]]);

    // The reader comes back before it has stood: the board tells them.
    rung.mockReset();
    await says({});
    await says({ status: `landed` });
    await reader(true);
    await passes(3_000);
    await reader(false);
    await passes(60_000);
    expect(rung.mock.calls).toEqual([]);

    // A review the reader opened on a card, which hangs under it as a subagent would.
    const review = { startedBy: `agent:a0`, owner: { email: `ada@example.com`, since: 1 }, fresh: { of: `a0`, kind: `review` as const, at: 1 } };
    await says(review);
    await says({ ...review, status: `idle` });
    await passes(STANDS_MS.finished);
    expect(rung.mock.calls).toEqual([[`finished`]]);
    rung.mockReset();

    // Main's CI repair, an extension's run named for the reader: a routine at the foot of Finished, until it fails.
    const run = { extension: { id: `intentic.pipelines`, job: `pipeline-repair` } };
    await says(run);
    await says({ ...run, status: `idle` });
    await passes(60_000);
    expect(rung.mock.calls).toEqual([]);
    await says(run);
    await says({ ...run, status: `error` });
    await passes(STANDS_MS.asks);
    expect(rung.mock.calls).toEqual([[`asks`]]);
});

// A first start takes up to minutes, which is when people go to another tab (session replay, 2026-12-28).
it(`marks the tab when a setup ends while the reader is away, until they are back`, async () => {
    await says({ status: `idle`, hears: HEARS });
    const marked = (): boolean => document.title.startsWith(`✓`);
    await reader(true);
    markJustSetUp(`sbx-1`);
    await nextTick();
    expect(marked()).toBe(false);
    await reader(false);
    markJustSetUp(`sbx-1`);
    await nextTick();
    expect(marked()).toBe(true);
    await reader(true);
    expect(marked()).toBe(false);
});
