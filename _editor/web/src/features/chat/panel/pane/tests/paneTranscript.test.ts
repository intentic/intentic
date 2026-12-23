import { STATE_DIR } from "@intentic/constants";
import type { TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import { REVEAL_DELAY_MS } from "@intentic/ui/loading-reveal";
import { nextTick, ref } from "vue";
import type { TranscriptRefresh } from "../../../../../models/conversations/session/transcriptView";
import type { ChatMessage } from "../../../../../models/conversations/transcript/transcript";
import { usePaneTranscript } from "../paneTranscript";

// Pins what a pane draws of its transcript beyond the rows: which bubble is live, when the working line stands in for
// one, and which turn's pictures get a strip.

const SHOT: TranscriptTool = {
    id: `t1`,
    name: `browser_screenshot`,
    category: `other`,
    status: `completed`,
    content: [{ type: `image`, path: `${STATE_DIR}/shots/home.png` }],
};
// Two turns: the first took a picture, the second is still being answered.
const ROWS: readonly ChatMessage[] = [
    { id: 1, role: `user`, text: `make it blue` },
    { id: 2, role: `assistant`, text: `done`, tools: [SHOT] },
    { id: 3, role: `user`, text: `and the header` },
    { id: 4, role: `assistant`, text: `on it` },
];

const paneOf = (rows: readonly ChatMessage[] = ROWS) => {
    const state = {
        messages: ref<readonly ChatMessage[]>(rows),
        writing: ref<number | undefined>(),
        streaming: ref(false),
        ending: ref<string | undefined>(),
        awaitingDecision: ref(false),
        showToolCalls: ref(false),
        loading: ref(false),
        conversationId: ref(`c1`),
        rowsOwed: ref(false),
        refresh: ref<TranscriptRefresh | undefined>(),
        pending: () => false,
    };
    return { state, pane: usePaneTranscript(state) };
};

describe(`the live turn`, () => {
    it(`streams into the last turn's answer only while a turn is live`, () => {
        const { state, pane } = paneOf();
        expect(pane.isStreaming(ROWS[3]!)).toBe(false);

        state.streaming.value = true;
        expect(pane.isStreaming(ROWS[3]!)).toBe(true);
        expect(pane.isStreaming(ROWS[1]!)).toBe(false);
    });

    it(`draws the working line before the turn has written anything, and never over a parked card`, () => {
        const { state, pane } = paneOf(ROWS.slice(0, 3));
        state.streaming.value = true;
        expect(pane.showTurnStatus.value).toBe(true);

        state.awaitingDecision.value = true;
        expect(pane.showTurnStatus.value).toBe(false);

        state.awaitingDecision.value = false;
        state.messages.value = ROWS;
        expect(pane.showTurnStatus.value).toBe(false);
    });

    // The row stream is the turn's last word: a failure that ended it stops the working line at once, whatever runtime's
    // stream still has to close (2026-10-20, "Thinking…" under "Kimi Code usage limit reached" for two seconds), and a
    // warning the runtime went on past does not.
    it(`stops the working line at a failure that ended the turn, before the stream closes`, () => {
        const { state, pane } = paneOf(ROWS.slice(0, 3));
        state.streaming.value = true;
        const limit = `You've hit your usage limit.`;
        state.messages.value = [
            ...ROWS.slice(0, 3),
            { id: 4, role: `notice`, text: limit, noticeCode: { code: `failed`, params: { message: limit, error: `rate_limit` } } },
        ];
        expect([pane.showTurnStatus.value, pane.isStreaming(ROWS[3]!)]).toEqual([false, false]);

        const warned = `Model metadata missing; using fallback.`;
        state.messages.value = [
            ...ROWS.slice(0, 3),
            { id: 4, role: `notice`, text: warned, noticeCode: { code: `failed`, params: { message: warned, error: `codex-advisory` } } },
        ];
        expect(pane.showTurnStatus.value).toBe(true);
        // A row after the failure is the turn going on: it works again.
        state.messages.value = [...state.messages.value.slice(0, 3), { id: 4, role: `notice`, text: limit, noticeCode: { code: `failed`, params: { message: limit } } }, ROWS[3]!];
        expect(pane.isStreaming(ROWS[3]!)).toBe(true);
    });

    // A person ending the turn is said on that line, parked or not: a Stop on a card-parked turn otherwise drew nothing
    // new until the stream closed, seconds later.
    it(`draws the working line over a parked card once a person has ended the turn`, () => {
        const { state, pane } = paneOf(ROWS.slice(0, 3));
        state.streaming.value = true;
        state.awaitingDecision.value = true;

        state.ending.value = `stopping`;
        expect(pane.showTurnStatus.value).toBe(true);
    });

    // A turn carried to another account kept writing into its bubble while notices (the switch, the rebase) were drawn
    // under it, and the working line sat inside the bubble above them, mid-transcript.
    it(`draws the working line at the foot, not in the live bubble, once rows follow that bubble`, () => {
        const { state, pane } = paneOf();
        state.streaming.value = true;
        expect(pane.statusBelow.value).toBe(false);
        expect(pane.showTurnStatus.value).toBe(false);

        state.messages.value = [...ROWS, { id: 5, role: `notice`, text: `Switched to Claude.`, local: true }];
        expect(pane.isStreaming(ROWS[3]!)).toBe(true);
        expect(pane.statusBelow.value).toBe(true);
        expect(pane.showTurnStatus.value).toBe(true);
    });
});

describe(`a message sent into the live turn mid-sentence`, () => {
    const SPLIT: readonly ChatMessage[] = [
        { id: 1, role: `user`, text: `deploy`, run: `r1` },
        { id: 2, role: `assistant`, text: `You`, run: `r1` },
        { id: 3, role: `user`, text: `I pushed`, run: `r1` },
    ];

    it(`leaves the sentence above it the row being written, the working line at the foot`, () => {
        const { state, pane } = paneOf(SPLIT);
        state.streaming.value = true;
        state.writing.value = 2;
        expect(pane.isStreaming(SPLIT[1]!)).toBe(true);
        expect(pane.statusBelow.value).toBe(true);
        expect(pane.showTurnStatus.value).toBe(true);
    });

    it(`says neither half is done until the run is, and an earlier run's turn is`, () => {
        const { state, pane } = paneOf([{ id: 8, role: `user`, text: `before`, run: `r0` }, ...SPLIT]);
        state.streaming.value = true;
        expect(pane.turns.value.map(pane.runsNow)).toEqual([false, true, true]);

        state.streaming.value = false;
        expect(pane.turns.value.map(pane.runsNow)).toEqual([false, false, false]);
    });
});

describe(`a turn's pictures`, () => {
    it(`strip a settled turn that took one, while runs are folded`, () => {
        const { state, pane } = paneOf();
        const [first, second] = pane.turns.value;

        expect(pane.stripOf(first!)).toEqual([{ key: `t1\n.intentic/shots/home.png`, path: `${STATE_DIR}/shots/home.png`, toolId: `t1`, turnId: 1 }]);
        expect(pane.stripOf(second!)).toBeUndefined();

        // Unfolded runs draw every picture on their cards already.
        state.showToolCalls.value = true;
        expect(pane.stripOf(first!)).toBeUndefined();
    });

    it(`strip only what no card draws while the cards are unfolded: a picture left in the artifacts folder`, () => {
        const made = [`${STATE_DIR}/records/artifacts/design/option-a.png`];
        const { state, pane } = paneOf([ROWS[0]!, { ...ROWS[1]!, made }]);
        const paths = (): string[] | undefined => pane.stripOf(pane.turns.value[0]!)?.map((each) => each.path);
        expect(paths()).toEqual([`${STATE_DIR}/shots/home.png`, ...made]);
        state.showToolCalls.value = true;
        expect(paths()).toEqual(made);
    });

    it(`show while the turn is still writing, so the reader can steer by them`, () => {
        const { state, pane } = paneOf(ROWS.slice(0, 2));
        state.streaming.value = true;
        expect(pane.stripOf(pane.turns.value[0]!)?.map((shot) => shot.path)).toEqual([`${STATE_DIR}/shots/home.png`]);
    });
});

describe(`the column's marks`, () => {
    it(`cuts a fork below each turn at the rows above the line`, () => {
        const { pane } = paneOf();

        expect([...pane.forkCuts.value]).toEqual([
            [1, 2],
            [3, 4],
        ]);
    });
});

describe(`a transcript on its way`, () => {
    afterEach(() => {
        jest.useRealTimers();
    });

    it(`stands its skeleton in only past the reveal delay, and drops it the moment another chat is on screen`, async () => {
        jest.useFakeTimers();
        const { state, pane } = paneOf([]);

        state.loading.value = true;
        await nextTick();
        jest.advanceTimersByTime(REVEAL_DELAY_MS - 1);
        expect(pane.skeleton.value).toBe(false);
        jest.advanceTimersByTime(1);
        expect(pane.skeleton.value).toBe(true);

        state.conversationId.value = `c2`;
        await nextTick();
        expect(pane.skeleton.value).toBe(false);
    });
});

// A phone woke on two running agents whose chats opened on "Start a conversation" until the app was relaunched, and a PC
// woke on a red "Could not open that conversation." under a transcript already painted.
describe(`a chat whose rows have not arrived, or whose read has not answered`, () => {
    it(`loads, rather than inviting a new conversation, while the agents list says rows are owed`, () => {
        const { state, pane } = paneOf([]);
        expect(pane.waiting.value).toBe(false);

        state.rowsOwed.value = true;
        expect(pane.waiting.value).toBe(true);
        // The live turn's own working line stands in once it streams.
        state.streaming.value = true;
        expect(pane.waiting.value).toBe(false);
        state.streaming.value = false;
        // A read that failed for good says so instead, with its press.
        state.refresh.value = { kind: `failed`, reason: `Your sandbox didn't answer in time.` };
        expect(pane.waiting.value).toBe(false);
        // A read in flight is loading whatever the list says.
        state.loading.value = true;
        expect(pane.waiting.value).toBe(true);
    });

    it(`says beside a painted chat that it is the saved copy, or reconnecting, and nothing over a live stream or no rows`, () => {
        const { state, pane } = paneOf();
        expect(pane.staleness.value).toBeUndefined();

        state.refresh.value = { kind: `reconnecting` };
        expect(pane.staleness.value).toEqual({ kind: `reconnecting` });
        state.refresh.value = { kind: `failed`, reason: `Your sandbox didn't answer in time.` };
        expect(pane.staleness.value).toEqual({ kind: `failed`, reason: `Your sandbox didn't answer in time.` });

        state.streaming.value = true;
        expect(pane.staleness.value).toBeUndefined();
        state.streaming.value = false;
        state.messages.value = [];
        expect(pane.staleness.value).toBeUndefined();
    });
});
