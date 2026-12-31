import "@intentic/testing/dom";
import type { VoiceSettings } from "@intentic/sandbox-contract/schemas/voice";
import { computed, defineComponent, h, nextTick, ref, shallowRef } from "vue";
import type { ChatMessage } from "../../../models/conversations/transcript/transcript";
import type { SpeechEnd, SpeechPlayer, SpeechPlayerState } from "../../../models/voice/speechPlayer";
import { mounting } from "../../../testing/mounting";

jest.doMock(`../../../client/sandbox/streams/wsTicket`, () => ({ socketUrl: async () => undefined }));
const { useVoiceTalk } = await import(`./useVoiceTalk`);
const { cardsAloud } = await import(`./answerAloud`);
const { openQuestion } = await import(`../drafts/questionAnswer`);
type Asked = ReturnType<Parameters<typeof cardsAloud>[0]>;

// The agent answering out loud while hands-free is on: once per reply, never over the person, the mic deaf while the
// voice speaks, and a waiting card answered by the next words heard.
const mount = mounting();
const row = (id: number, role: ChatMessage[`role`], fields: Partial<ChatMessage>): ChatMessage => ({ id, role, text: ``, ...fields });
const ASKED = row(1, `user`, { text: `Popraw logowanie` });
const DONE = row(2, `assistant`, { text: `Done.` });
const PERMISSION = row(3, `assistant`, { permission: { requestId: `p-1`, status: `pending`, toolName: `Bash`, displayName: `run the tests` } });

const talking = (settings: Partial<VoiceSettings> = {}) => {
    const spoken = { state: shallowRef<SpeechPlayerState>(`idle`), speaking: shallowRef<string>() };
    const say = jest.fn<SpeechPlayer[`say`]>((_text, { key }) => {
        spoken.speaking.value = key;
        spoken.state.value = `preparing`;
        return new Promise<SpeechEnd>(() => undefined);
    });
    const stop = jest.fn(() => {
        spoken.speaking.value = undefined;
        spoken.state.value = `idle`;
    });
    const [on, personTalks, listening, streaming, awaitingDecision] = [ref(true), ref(false), ref(false), ref(false), ref(false)];
    const messages = shallowRef<readonly ChatMessage[]>([ASKED, DONE]);
    const deaf = ref<boolean>();
    // The card whose answer is on its way.
    const replying = ref<string>();
    const reply = jest.fn<Asked[`requests`][`reply`]>(async (requestId) => {
        replying.value = requestId;
        return true;
    });
    // SAFETY: the few fields a card asked aloud reads of its conversation.
    const conversation = { conversationId: `c-1`, box: ref(undefined), transcript: { messages }, requests: { reply, isReplying: (id: string) => id === replying.value } } as unknown as Asked;
    const shown = ref(true);
    let talk!: ReturnType<typeof useVoiceTalk>;
    const Pane = defineComponent(() => {
        talk = useVoiceTalk({
            voice: {
                on: computed(() => on.value),
                speaking: personTalks,
                rest: (resting) => (deaf.value = resting),
                listening,
            },
            messages,
            streaming,
            awaitingDecision,
            cards: cardsAloud(() => conversation),
            conversationId: () => `c-1`,
            settings: ref({
                replies: true,
                interrupt: false,
                speed: 1,
                voices: {},
                ...settings,
            }),
            player: {
                ...spoken,
                progress: shallowRef(),
                notice: shallowRef(),
                say,
                stop,
            },
        });
        return () => null;
    });
    mount(defineComponent(() => () => (shown.value ? h(Pane) : null)));
    return {
        talk,
        say,
        stop,
        on,
        personTalks,
        listening,
        streaming,
        awaitingDecision,
        messages,
        deaf,
        reply,
        shown,
        /** The first sound of what is being said comes out. */
        heardAloud: async (): Promise<void> => {
            spoken.state.value = `speaking`;
            await nextTick();
        },
        turn: async (): Promise<void> => {
            streaming.value = true;
            await nextTick();
            streaming.value = false;
            await nextTick();
        },
    };
};

it(`says a finished turn's reply once, deaf while it is heard and not before, and lets go of both when the pane goes`, async () => {
    const { say, stop, deaf, shown, turn, heardAloud } = talking();
    await turn();
    // Still being made ready: there is nothing to mistake for the person yet.
    expect(deaf.value).toBe(false);
    await heardAloud();
    // A second end of the same turn (a reconnect re-reading it) says nothing again.
    await turn();
    expect(say.mock.calls).toEqual([[`Done.`, expect.objectContaining({ as: `reply`, asked: `Popraw logowanie`, conversationId: `c-1` })]]);
    expect(deaf.value).toBe(true);
    shown.value = false;
    await nextTick();
    expect([deaf.value, stop.mock.calls.length]).toEqual([false, 1]);
});

it(`says nothing with hands-free off, or with spoken replies off`, async () => {
    const [off, silent] = [talking(), talking({ replies: false })];
    off.on.value = false;
    await off.turn();
    await silent.turn();
    expect([off.say.mock.calls, silent.say.mock.calls]).toEqual([[], []]);
});

// Said at once, the mic would go deaf mid-sentence and lose the request being spoken.
it(`waits for a person mid-sentence to finish, and says nothing once the pane is gone`, async () => {
    const [stays, goes] = [talking(), talking()];
    for (const pane of [stays, goes]) {
        pane.listening.value = true;
        await pane.turn();
        expect([pane.say.mock.calls.length, pane.deaf.value]).toEqual([0, false]);
    }
    goes.shown.value = false;
    await nextTick();
    stays.listening.value = false;
    goes.listening.value = false;
    await nextTick();
    expect([stays.say.mock.calls.length, goes.say.mock.calls.length]).toEqual([1, 0]);
});

// 2026-12-31: a reply that took fourteen seconds to be put into words was said over the turn the person had started since.
it(`gives way to a person who speaks before it is heard, and says it after them only if they have not moved on`, async () => {
    const [waits, moved] = [talking(), talking()];
    for (const pane of [waits, moved]) {
        await pane.turn();
        pane.listening.value = true;
        await nextTick();
        expect([pane.say.mock.calls.length, pane.stop.mock.calls.length]).toEqual([1, 1]);
    }
    moved.streaming.value = true;
    waits.listening.value = false;
    moved.listening.value = false;
    await nextTick();
    expect([waits.say.mock.calls.length, moved.say.mock.calls.length]).toEqual([2, 1]);
});

it(`keeps the mic open where talking over the voice is how it is stopped`, async () => {
    const { deaf, personTalks, stop, turn } = talking({ interrupt: true });
    await turn();
    expect(deaf.value).toBe(false);
    personTalks.value = true;
    await nextTick();
    expect(stop).toHaveBeenCalledTimes(1);
});

it(`puts a waiting card to the person and takes their next words as its answer, asking again for words it cannot read`, async () => {
    const { talk, say, reply, messages, awaitingDecision } = talking();
    expect(talk.intercept(`hello`)).toBe(false);
    messages.value = [ASKED, PERMISSION];
    awaitingDecision.value = true;
    await nextTick();
    expect(say.mock.calls.map(([text]) => text)).toEqual([expect.stringContaining(`run the tests`)]);
    expect([talk.intercept(`what does it do`), say.mock.calls.length, reply.mock.calls.length]).toEqual([true, 2, 0]);
    expect(talk.intercept(`Yes please`)).toBe(true);
    expect(reply.mock.calls).toEqual([[`p-1`, { kind: `permission`, decision: `once` }]]);
    // Answered: the next words are a message again.
    expect(talk.intercept(`and add a test`)).toBe(false);
});

const choice = (question: string, ...labels: string[]) => ({ question, header: question, multiSelect: false, options: labels.map((label) => ({ label, description: `` })) });
const TWO = row(4, `assistant`, { question: { requestId: `q-1`, status: `pending`, questions: [choice(`What should I play?`, `A film`, `A song`), choice(`Where?`, `Here`, `On Jurek`)] } });

it(`asks two questions one after the other, each answered by voice, and sends the card once with both`, async () => {
    const { talk, say, stop, reply, messages, awaitingDecision } = talking();
    messages.value = [ASKED, TWO];
    awaitingDecision.value = true;
    await nextTick();
    expect(say.mock.calls.at(-1)?.[0]).toContain(`What should I play?`);
    expect(talk.intercept(`Something by VannDa`)).toBe(true);
    // The first is over, whatever was left of it to say.
    expect(stop).toHaveBeenCalledTimes(1);
    await nextTick();
    expect([say.mock.calls.length, say.mock.calls.at(-1)?.[0].startsWith(`Where?`), reply.mock.calls]).toEqual([2, true, []]);
    expect(talk.intercept(`on Jurek`)).toBe(true);
    expect(reply.mock.calls).toEqual([[`q-1`, { kind: `question`, answers: { "What should I play?": [`Something by VannDa`], "Where?": [`On Jurek`] } }]]);
});

it(`stops asking what a hand picks on screen, and leaves the rest of the card to that hand`, async () => {
    const { say, stop, messages, awaitingDecision } = talking();
    messages.value = [ASKED, { ...TWO, question: { ...TWO.question!, requestId: `q-2` } }];
    awaitingDecision.value = true;
    await nextTick();
    const drawn = openQuestion(`q-2`, TWO.question!.questions, undefined, undefined);
    drawn.selections.value = { 0: [`A song`] };
    await nextTick();
    expect([say.mock.calls.length, stop.mock.calls.length]).toEqual([1, 1]);
});
