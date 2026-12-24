import "@intentic/testing/dom";
import type { VoiceSettings } from "@intentic/sandbox-contract/schemas/voice";
import { computed, defineComponent, h, nextTick, ref, shallowRef } from "vue";
import type { ChatMessage } from "../../../models/conversations/transcript/transcript";
import type { SpeechEnd, SpeechPlayer, SpeechPlayerState } from "../../../models/voice/speechPlayer";
import { mounting } from "../../../testing/mounting";

jest.doMock(`../../../client/sandbox/streams/wsTicket`, () => ({ socketUrl: async () => undefined }));
const { useVoiceTalk } = await import(`./useVoiceTalk`);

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
        return new Promise<SpeechEnd>(() => undefined);
    });
    const stop = jest.fn(() => {
        spoken.speaking.value = undefined;
    });
    const [on, personTalks, listening, streaming, awaitingDecision] = [ref(true), ref(false), ref(false), ref(false), ref(false)];
    const messages = shallowRef<readonly ChatMessage[]>([ASKED, DONE]);
    const deaf = ref<boolean>();
    const reply = jest.fn<Parameters<typeof useVoiceTalk>[0][`reply`]>(async () => true);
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
            reply,
            conversationId: () => `c-1`,
            settings: ref({
                replies: true,
                interrupt: false,
                speed: 1,
                voices: {},
                wake: { word: `Leon` },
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
        awaitingDecision,
        messages,
        deaf,
        reply,
        shown,
        turn: async (): Promise<void> => {
            streaming.value = true;
            await nextTick();
            streaming.value = false;
            await nextTick();
        },
    };
};

it(`says a finished turn's reply once, deaf while it speaks, and lets go of both when the pane goes`, async () => {
    const { say, stop, deaf, shown, turn } = talking();
    await turn();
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
