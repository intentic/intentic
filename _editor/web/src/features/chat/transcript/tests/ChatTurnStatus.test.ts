import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { AgentActivity } from "@intentic/sandbox-contract/schemas/agents";
import { unstubbed } from "@intentic/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { computed, h, nextTick, reactive, ref } from "vue";
import { clockOffset, resetSandboxClock } from "../../../../models/agent-status/sandboxClock";
import { queryClient } from "../../../../lib/queryPersistence";
import { conversationView, PANE_VIEW } from "../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../models/conversations/session/conversation";
import type { RunPhase } from "../../../../models/conversations/session/runPhase";
import { NO_EVENTS, type TurnReceipt } from "../../../../models/conversations/transcript/noticeLayout";
import { provided } from "../../../../testing/inSetup";
import { mounting } from "../../../../testing/mounting";
import { spacedText } from "../../../../testing/spacedText";
import type { LiveStepPeek } from "../liveStep/useLiveStepPeek";

// The line at a turn's foot, drawn as the pane draws it: on the turn's receipt (NoticeReceipt), which says how it went
// once the line has said what it is doing.

interface Roster {
    subagents?: { running: number; total: number };
    activity?: AgentActivity;
}
const roster = ref<Roster>({});
jest.doMock("../../../../models/fleet/useAgents", () => ({ useAgents: () => ({ agentById: () => roster.value, fleet: computed(() => []) }) }));

const { default: NoticeReceipt } = await import("../notices/NoticeReceipt.vue");
const { default: ChatTurnStatus } = await import("../ChatTurnStatus.vue");
// The pane hands its receipt the status line to stand there (ChatPaneTurns).
const Foot = (props: Record<string, unknown>) => h(NoticeReceipt as never, props, { status: () => h(ChatTurnStatus) });
Foot.inheritAttrs = false;

const NOW = 1_800_000_000_000;
const mount = mounting();
type Running = Extract<RunPhase, { kind: `running` }>;

const live = (over: Partial<Running> = {}, { peek, receipt = NO_EVENTS }: { peek?: LiveStepPeek; receipt?: TurnReceipt } = {}) => {
    const chat = new Conversation(`agent-1`);
    chat.turn.phase.value = { kind: `running`, run: `r1`, controller: new AbortController(), startedAt: NOW - 35_000, ...over };
    const props = reactive({ receipt, live: true, working: true, incidents: new Map() });
    const element = mount(Foot, props, {
        provides: [
            provided(PANE_VIEW, conversationView(computed(() => chat))),
            ...(peek === undefined ? [] : [provided(Symbol.for(`intentic.live-step-peek`) as never, peek)]),
        ],
        plugins: [(app) => app.use(VueQueryPlugin, { queryClient })],
    });
    const said = (): string => spacedText(element);
    return { chat, element, props, said };
};

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    roster.value = {};
});
afterEach(() => {
    jest.useRealTimers();
    resetSandboxClock();
    resetSandboxScope();
});

it(`counts from the turn's start, however late the view mounts, and keeps counting`, async () => {
    const { said } = live();
    expect(said()).toBe(`Thinking 35s`);
    jest.advanceTimersByTime(30_000);
    await nextTick();
    expect(said()).toBe(`Thinking 1m 5s`);
    expect(live({ startedAt: NOW - 3_960_000 }).said()).toBe(`Thinking 1h 6m`);
});

// M2's clock ran 96 s fast: a re-attached turn, stamped by the sandbox a second ago, read "1m 36s" on the browser's clock.
it(`counts a turn stamped on the sandbox's clock on that clock`, () => {
    clockOffset.value = 96_000;
    expect(live({ clock: `sandbox`, startedAt: NOW - 97_000 }).said()).toBe(`Thinking 1s`);
});

// Until its request has left for the provider, the roster's step is still the last turn's.
it.each<[string, Partial<Running>, Roster, string, boolean]>([
    [`that it is being prepared`, { unsent: `unheard` }, { activity: { tool: `Read`, target: `src/a.ts` } }, `Preparing 35s`, false],
    [`that nothing was sent yet`, { unsent: `waiting` }, { activity: { tool: `Read`, target: `src/a.ts` } }, `Preparing 35s · not sent yet`, false],
    [`the children it waits on`, {}, { subagents: { running: 2, total: 2 }, activity: { tool: `Read`, target: `src/a.ts` } }, `Waiting on 2 subagents 35s`, false],
    [`its step, over the checklist item`, {}, { activity: { tool: `Edit`, target: `src/guard.ts`, todo: `write tests` } }, `Edit src/guard.ts 35s`, true],
    [`a command past the cd it leads with`, {}, { activity: { tool: `Bash`, target: `cd /work/intentic && pnpm test` } }, `Bash pnpm test 35s`, true],
    [`the checklist item`, {}, { activity: { todo: `write tests` } }, `write tests 35s`, false],
])(`says %s, and opens only a step of its own`, (_name, phase, card, words, opens) => {
    roster.value = card;
    const peek = unstubbed<LiveStepPeek>(`peek`, { open: computed({ get: () => false, set: () => undefined }), stand: () => () => undefined });
    const { element, said } = live(phase, { peek });
    expect(said()).toBe(words);
    expect(element.querySelector(`[aria-haspopup="dialog"]`) !== null).toBe(opens);
});

// Counted to the next try, never from the turn's start; a harness that gives no time has only the attempt to show for it.
it.each<[string, { status?: number; nextAttemptAt?: number }, string]>([
    [`with a time`, { status: 529, nextAttemptAt: NOW + 12_000 }, `Provider at capacity · retrying in 12s`],
    [`without one`, { status: 429 }, `Provider is rate-limiting · retrying, try 2`],
])(`says an outage and its next try, %s`, async (_name, over, words) => {
    const { chat, said } = live();
    chat.turn.providerRetry.value = { kind: `provider_retry`, attempt: 2, ...over };
    await nextTick();
    expect(said()).toBe(words);
});

it(`says a turn a person stopped is stopping, with no clock and nothing claimed about its step`, () => {
    roster.value = { activity: { tool: `Edit`, target: `CheckoutPanel.tsx` } };
    expect(live({ ending: `stop` }).said()).toBe(`Stopping…`);
});

// The owner's pick (2026-12-29): the line that says it is working is the one that then says how it went.
it(`carries the turn's events while it works, and says how it went in the same row once it is done`, async () => {
    const landed = { id: 5, role: `notice`, text: `Applied to your workspace.`, noticeCode: { code: `landed` } } as const;
    const { element, props, said } = live({}, { receipt: { ...NO_EVENTS, rows: [landed], land: landed, durationMs: 92_000 } });
    const row = element.querySelector(`[data-turn-status]`)!.parentElement;
    expect(said()).toBe(`Thinking 35s 1 event`);
    Object.assign(props, { live: false, working: false });
    await nextTick();
    expect(said()).toBe(`Done in 1m 32s · Applied 1 event`);
    expect(element.querySelector(`[data-notice-receipt-count]`)!.parentElement).toBe(row);
});
