import { STATE_DIR } from "@intentic/constants";
import { REVEAL_DELAY_MS } from "@intentic/ui/loading-reveal";
import { nextTick, ref } from "vue";
import type { TranscriptRefresh } from "../../../../../models/conversations/session/transcriptView";
import type { ChatMessage } from "../../../../../models/conversations/transcript/transcript";
import type { WritingDraft } from "../../../transcript/deliverables/deliverables";
import { usePaneTranscript } from "../paneTranscript";

// Pins what a pane draws of its transcript beyond the rows: which bubble is live, when the working line stands in for
// one, and which turn's pictures get a strip.

const SHOT = `${STATE_DIR}/shots/home.png`;
// Two turns: the first took a picture, the second is still being answered.
const ROWS: readonly ChatMessage[] = [
    { id: 1, role: `user`, text: `make it blue` },
    {
        id: 2,
        role: `assistant`,
        text: `done`,
        tools: [{ id: `t1`, name: `browser_screenshot`, category: `other`, status: `completed`, content: [{ type: `image`, path: SHOT }] }],
    },
    { id: 3, role: `user`, text: `and the header` },
    { id: 4, role: `assistant`, text: `on it` },
];
const ASKED = ROWS.slice(0, 3);

const paneOf = (rows: readonly ChatMessage[] = ROWS, streaming = false) => {
    const state = {
        messages: ref<readonly ChatMessage[]>(rows),
        writing: ref<number>(),
        streaming: ref(streaming),
        ending: ref<string>(),
        awaitingDecision: ref(false),
        showToolCalls: ref(false),
        loading: ref(false),
        conversationId: ref(`c1`),
        rowsOwed: ref(false),
        refresh: ref<TranscriptRefresh>(),
        fileDrafts: ref<ReadonlyMap<string, WritingDraft>>(new Map()),
        pending: () => false,
    };
    const pane = usePaneTranscript(state);
    return {
        state,
        pane,
        /** The rows being written into, and whether the working line is drawn. */
        live: (): [number[], boolean] => [state.messages.value.filter(pane.isStreaming).map((row) => row.id), pane.showTurnStatus.value],
    };
};

describe(`the live turn`, () => {
    it(`writes into the last turn's answer, or draws the working line until there is one`, () => {
        const { state, live } = paneOf();
        expect(live()).toEqual([[], false]);
        state.streaming.value = true;
        expect(live()).toEqual([[4], false]);
        state.messages.value = ASKED;
        expect(live()).toEqual([[], true]);
        // Never over a card it is parked on, until a person ends that turn: a Stop otherwise drew nothing for seconds.
        state.awaitingDecision.value = true;
        expect(live()).toEqual([[], false]);
        state.ending.value = `stopping`;
        expect(live()).toEqual([[], true]);
    });

    // 2026-10-20: "Thinking…" stood under "usage limit reached" for two seconds, until the runtime's stream closed. A
    // warning the runtime went on past ends nothing, and a row after the failure is the turn going on.
    it(`stops the working line at a failure that ended the turn, before the stream closes`, () => {
        const failed = (error: string): ChatMessage => ({
            id: 5,
            role: `notice`,
            text: `said`,
            noticeCode: { code: `failed`, params: { message: `said`, error } },
        });
        expect(paneOf([...ASKED, failed(`rate_limit`)], true).live()).toEqual([[], false]);
        expect(paneOf([...ASKED, failed(`codex-advisory`)], true).live()).toEqual([[], true]);
        expect(paneOf([...ASKED, failed(`rate_limit`), ROWS[3]!], true).live()).toEqual([[4], false]);
    });

    // A turn carried to another account kept writing into its bubble while notices were drawn under it, and the working
    // line sat inside the bubble above them, mid-transcript. The same for a message sent into the turn mid-sentence.
    it(`draws the working line at the foot once rows follow the bubble being written`, () => {
        const switched = paneOf([...ROWS, { id: 5, role: `notice`, text: `Switched to Claude.`, local: true }], true);
        expect([switched.live(), switched.pane.statusBelow.value]).toEqual([[[4], true], true]);

        const run = `r1`;
        const split = paneOf(
            [
                { id: 8, role: `user`, text: `before`, run: `r0` },
                { id: 1, role: `user`, text: `deploy`, run },
                { id: 2, role: `assistant`, text: `You`, run },
                { id: 3, role: `user`, text: `I pushed`, run },
            ],
            true,
        );
        split.state.writing.value = 2;
        expect([split.live(), split.pane.statusBelow.value]).toEqual([[[2], true], true]);
        // Neither half is done until the run is, and an earlier run's turn is.
        expect(split.pane.turns.value.map(split.pane.runsNow)).toEqual([false, true, true]);
        split.state.streaming.value = false;
        expect(split.pane.turns.value.map(split.pane.runsNow)).toEqual([false, false, false]);
    });
});

it(`strips a turn's pictures while its calls are folded, and only those no card draws while they are not`, () => {
    const made = `${STATE_DIR}/records/artifacts/design/option-a.png`;
    const { state, pane } = paneOf([ROWS[0]!, { ...ROWS[1]!, made: [made] }, ...ROWS.slice(2)], true);
    const strips = () => pane.turns.value.map((turn) => pane.stripOf(turn)?.map((shot) => shot.path));
    expect(strips()).toEqual([[SHOT, made], undefined]);
    state.showToolCalls.value = true;
    expect(strips()).toEqual([[made], undefined]);
});

// Every file of a turn still at work used to say it was being written.
it(`says which files the live turn is writing now, a new one from its first word, and nothing of a finished turn`, () => {
    const wrote: ChatMessage = { id: 4, role: `assistant`, text: `on it`, tools: [{ id: `t2`, name: `Write`, category: `edit`, status: `completed`, locations: [{ path: `one.docx` }] }] };
    const { state, pane } = paneOf([...ASKED, wrote], true);
    const now = () => {
        const turn = pane.turns.value.at(-1)!;
        const writing = pane.writingIn(turn);
        return [pane.deliverablesOf(turn)?.map((entry) => entry.path), writing === undefined ? undefined : [...writing]];
    };
    expect(now()).toEqual([[`one.docx`], []]);
    state.fileDrafts.value = new Map([[`t3`, { path: `two.html`, op: `write` }]]);
    expect(now()).toEqual([[`one.docx`, `two.html`], [`two.html`]]);
    expect(pane.writingIn(pane.turns.value[0]!)).toBeUndefined();
    state.streaming.value = false;
    expect(now()).toEqual([[`one.docx`], undefined]);
});

it(`cuts a fork below each turn at the rows above the line`, () => {
    expect([...paneOf().pane.forkCuts.value]).toEqual([
        [1, 2],
        [3, 4],
    ]);
});

// A phone woke on two running agents whose chats opened on "Start a conversation" until the app was relaunched, and a PC
// woke on a red "Could not open that conversation." under a transcript already painted.
describe(`a chat whose rows have not arrived, or whose read has not answered`, () => {
    it(`loads, rather than inviting a new conversation, while rows are owed, a live turn or a failed read aside`, () => {
        const { state, pane } = paneOf([]);
        expect(pane.waiting.value).toBe(false);
        state.rowsOwed.value = true;
        expect(pane.waiting.value).toBe(true);
        state.streaming.value = true;
        expect(pane.waiting.value).toBe(false);
        state.streaming.value = false;
        state.refresh.value = { kind: `failed`, reason: `no answer` };
        expect(pane.waiting.value).toBe(false);
        // A read in flight is loading whatever the list says.
        state.loading.value = true;
        expect(pane.waiting.value).toBe(true);
    });

    it(`says beside a painted chat that it is a saved copy, and nothing over a live stream or no rows`, () => {
        const { state, pane } = paneOf();
        const failed: TranscriptRefresh = { kind: `failed`, reason: `no answer` };
        expect(pane.staleness.value).toBeUndefined();
        state.refresh.value = failed;
        expect(pane.staleness.value).toEqual(failed);
        state.streaming.value = true;
        expect(pane.staleness.value).toBeUndefined();
        state.streaming.value = false;
        state.messages.value = [];
        expect(pane.staleness.value).toBeUndefined();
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
        jest.useRealTimers();
    });
});
