// A whole spoken exchange, second by second, through the shell's own wiring (WakeListener.vue): a microphone, the sandbox's
// ear, its voice and an agent are made up; the listener, the delivery, the talking half and the surface are the real ones.
// What it pins is what a person in the room sees and what the agent is told: the surface comes up when there is something to
// show and goes when there is not, nothing in the room moves it, and what is said to a question is that question's answer.
//
// It began as a recording of 2026-12-31: a card of two questions nothing said could answer, a surface that blinked at every
// key pressed and song playing, and seconds of talking to a microphone that rested while the voice was still being made.
import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { AskQuestion } from "@intentic/sandbox-contract/events/requests";
import PrimeVue from "primevue/config";
import { computed, nextTick, ref, shallowReactive, shallowRef } from "vue";
import type { CardAnswer } from "../../../models/conversations/session/cardReplies";
import type { Conversation } from "../../../models/conversations/session/conversation";
import type { ChatMessage } from "../../../models/conversations/transcript/transcript";
import type { SpeechLink, SpeechLinkEvents } from "../../../models/voice/speechLink";
import type { SayOptions, SpeechEnd, SpeechPlayer, SpeechPlayerState } from "../../../models/voice/speechPlayer";
import type { WakeListener as Listener, WakeDeps } from "../../../models/voice/useWakeListener";
import { mounting } from "../../../testing/mounting";

const FRAME_MS = 100;
/** How long the voice gives way to somebody speaking as it is about to (speechPlayer.ts). */
const YIELD_MS = 1200;
/** How long the voice takes from being asked to its first sound, and how long one utterance is. */
const PREPARES_MS = 600;
const SPEAKS_MS = 2000;

/* ---- the sandbox's ear: words come back for what was said, and nothing for what was only a sound ---- */

let ear: SpeechLinkEvents;
let saying: string | undefined;
const heardBack = new Map<number, string | undefined>();
const link: SpeechLink = {
    begin: (id) => {
        heardBack.set(id, saying);
        // The running guess, once there is enough of the phrase to guess at.
        const words = saying;
        if (words !== undefined) {
            setTimeout(() => ear.partial(id, words.split(` `).slice(0, 2).join(` `)), 700);
        }
    },
    audio: () => undefined,
    end: (id) => void setTimeout(() => ear.final(id, heardBack.get(id) ?? ``, 10), 200),
    drop: () => undefined,
    close: () => undefined,
};
let frame: (samples: Float32Array) => void = () => undefined;
const deps: WakeDeps = {
    openMic: async (onFrame) => {
        frame = onFrame;
        return { label: `Mic`, running: () => true, resume: () => Promise.resolve(), onLost: () => undefined, close: () => undefined };
    },
    openLink: (_lang, _names, events) => {
        ear = events;
        return link;
    },
    claim: async () => true,
    lock: (held) => held(),
    storage: { getItem: (key) => (key === `intentic.wake.on` ? `1` : null), setItem: () => undefined, removeItem: () => undefined },
    now: () => Date.now(),
    lang: () => `pl-PL`,
    supported: () => true,
    sound: () => undefined,
    onGesture: () => () => undefined,
    onMics: () => () => undefined,
    poll: () => ({ start: () => undefined, stop: () => undefined }),
};

/* ---- its voice ---- */

const said: string[] = [];
const voice = { state: shallowRef<SpeechPlayerState>(`idle`), speaking: shallowRef<string>() };
let over: ((end: SpeechEnd) => void) | undefined;
const hush = (end: SpeechEnd = `stopped`): void => {
    const settle = over;
    over = undefined;
    voice.state.value = `idle`;
    voice.speaking.value = undefined;
    settle?.(end);
};
const player: SpeechPlayer = {
    ...voice,
    progress: shallowRef(),
    notice: shallowRef(),
    say: (text: string, { key, yields }: SayOptions) => {
        hush();
        voice.state.value = `preparing`;
        voice.speaking.value = key;
        return new Promise<SpeechEnd>((resolve) => {
            over = resolve;
            const mine = (then: () => void) => (): void => {
                if (over === resolve) {
                    then();
                }
            };
            const aloud = (): void => {
                said.push(text);
                voice.state.value = `speaking`;
                setTimeout(mine(() => hush(`done`)), SPEAKS_MS);
            };
            setTimeout(mine(() => (yields?.() === true ? setTimeout(mine(aloud), YIELD_MS) : aloud())), PREPARES_MS);
        });
    },
    stop: () => hush(),
};

/* ---- the agent: one conversation, whose turns and cards the test moves ---- */

const agent = () => {
    const messages = shallowRef<readonly ChatMessage[]>([]);
    const streaming = ref(true);
    const replying = ref<string>();
    const answers: (CardAnswer & { readonly requestId: string })[] = [];
    const queued: string[] = [];
    const row = (fields: Partial<ChatMessage>): void => {
        messages.value = [...messages.value, { id: messages.value.length + 1, role: `assistant`, text: ``, ...fields }];
    };
    const settle = (requestId: string): void => {
        messages.value = messages.value.map((message) => (message.question?.requestId === requestId ? { ...message, question: { ...message.question, status: `answered` } } : message));
    };
    const conversation = {
        conversationId: `c-1`,
        title: ref(`Play a song`),
        box: ref(undefined),
        selection: { actsAs: ref(`gato`) },
        turn: { streaming, say: async (text: string) => {
            queued.push(text);
            streaming.value = true;
        } },
        transcript: { messages, awaitingDecision: computed(() => messages.value.some((message) => message.question?.status === `pending`)) },
        requests: {
            isReplying: (id: string) => id === replying.value,
            reply: async (requestId: string, answer: CardAnswer) => {
                answers.push({ ...answer, requestId });
                replying.value = requestId;
                setTimeout(() => settle(requestId), 100);
                return true;
            },
        },
    };
    return {
        // SAFETY: the few fields the wiring under test reads of a conversation.
        conversation: conversation as unknown as Conversation,
        answers,
        queued,
        asks: (requestId: string, ...questions: AskQuestion[]): void => row({ question: { requestId, status: `pending`, questions } }),
        answeredByHand: settle,
        says: (text: string): void => {
            row({ text });
            streaming.value = false;
        },
    };
};

/* ---- the shell, less what is no part of this ---- */

const conversations = shallowRef<readonly Conversation[]>([]);
let starts: Conversation;
const started: string[] = [];
const settings = ref({ voice: { replies: true, interrupt: false, speed: 1, voices: {} } });
jest.doMock(`vue-router`, () => ({ ...jest.requireActual(`vue-router`), useRoute: () => ({ path: `/`, query: {}, meta: {} }), useRouter: () => ({ push: () => undefined }) }));
jest.doMock(`../../../app/analytics`, () => ({ track: jest.fn(), replaySessionId: () => undefined }));
jest.doMock(`../../../app/environments/desktopNotices`, () => ({ postDesktopNotice: () => undefined }));
jest.doMock(`../../../models/sandbox/useSandboxSettings`, () => ({ useSandboxSettings: () => ({ settings, loaded: ref({ state: `idle` }) }) }));
jest.doMock(`../../../models/providers/useWornModel`, () => ({ useWornModel: () => ({ modelOf: () => undefined }) }));
jest.doMock(`../../../models/fleet/agentActions`, () => ({
    startAgent: (text: string) => {
        started.push(text);
        conversations.value = [starts];
        return starts.conversationId;
    },
}));
jest.doMock(`../../../models/conversations/run/summon`, () => ({ summonChat: () => undefined, summonTurn: (conversation: Conversation, text: string) => void conversation.turn.say(text) }));
jest.doMock(`../../../models/conversations/tabs/useChat-tabs`, () => ({
    conversations,
    active: computed(() => conversations.value[0] ?? { conversationId: `other`, title: ref(null), selection: { actsAs: ref(undefined) }, transcript: { messages: ref([]), awaitingDecision: ref(false) }, turn: { streaming: ref(false) } }),
}));
jest.doMock(`../../../models/conversations/panel/useChat-view`, () => ({
    conversationView: ({ value }: { readonly value: Conversation }) => ({ messages: value.transcript.messages, streaming: value.turn.streaming, awaitingDecision: value.transcript.awaitingDecision }),
}));
jest.doMock(`../../../models/home/homeChat`, () => ({ homeConversation: shallowRef() }));
jest.doMock(`../../../models/conversations/accounts/shellModelPicking`, () => ({ namedChoice: () => undefined }));
jest.doMock(`../../../models/voice/wakeNames`, () => ({ useWakeNames: () => ({ names: ref([{ word: `Gato`, role: undefined }, { word: `Leon`, role: undefined }]), answersTo: () => `Gato` }), wornBy: () => `gato` }));
jest.doMock(`../../../models/voice/speechPlayer`, () => ({ useSpeechPlayer: () => player }));
jest.doMock(`../composer/voice/useComposerVoice`, () => ({ handsFreeOn: ref(false) }));
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ activeSandboxId: ref(`sb`), reachable: ref(true) }) }));
jest.doMock(`./wakeDesktop`, () => ({ startWakeDesktop: () => () => undefined }));

const actual = await import(`../../../models/voice/useWakeListener`);
let listener: Listener;
jest.doMock(`../../../models/voice/useWakeListener`, () => ({ ...actual, useWakeListener: () => listener }));
const { default: WakeListener } = await import(`./WakeListener.vue`);

const mount = mounting();

const choice = (question: string, ...labels: string[]): AskQuestion => ({ question, header: question, multiSelect: false, options: labels.map((label) => ({ label, description: `` })) });
// The card of that evening, as its agent wrote it.
const WHAT = choice(`Co mam puścić na maszynie jurek-intentic?`, `Film/piosenka z YouTube`, `Otwórz stronę w przeglądarce`, `Plik lokalny na Jurku`);
const WHO = choice(`Czym jest „Van Dakmerski artista”?`, `Mam link`, `To coś, co znasz`, `Źle usłyszałeś`);

/** Everything the surface was, in order, each once for as long as it stayed; "" while there was none. */
let seen: string[] = [];
const look = (): void => {
    const now = document.querySelector(`section[data-wake]`)?.getAttribute(`data-wake`) ?? ``;
    if (seen.at(-1) !== now) {
        seen.push(now);
    }
};
const shown = (): string => document.querySelector(`section[data-wake] [data-wake="words"]`)?.textContent?.replaceAll(/\u200B|\s+/gu, ` `).trim() ?? ``;
const lit = (): boolean => document.querySelector(`[data-wake="glow"]`) !== null;

const room = async (ms: number, level: number): Promise<void> => {
    for (let at = 0; at < ms; at += FRAME_MS) {
        await advanceTimersByTimeAsync(FRAME_MS);
        frame(new Float32Array(1600).fill(level));
        await nextTick();
        look();
    }
};
const quiet = (ms: number): Promise<void> => room(ms, 0);
const say = async (words: string, ms = 1400): Promise<void> => {
    saying = words;
    await room(ms, 0.1);
    saying = undefined;
    await quiet(1500);
};
/** A key, a chair, a bar of music: loud enough to open a phrase, and nobody in it. */
const noise = async (): Promise<void> => {
    await room(300, 0.1);
    await quiet(900);
};

const exchange = async () => {
    const made = agent();
    starts = made.conversation;
    listener = shallowReactive(actual.createWakeListener(deps)) as Listener;
    mount(WakeListener, {}, { plugins: [(app) => app.use(PrimeVue)] });
    await quiet(500);
    ear.status({ provisioned: true, model: `ready`, loaded: true });
    await quiet(500);
    seen = [];
    look();
    return made;
};

beforeEach(() => {
    jest.useFakeTimers();
    conversations.value = [];
    said.length = started.length = 0;
    saying = undefined;
    settings.value.voice.replies = true;
});
afterEach(() => {
    hush();
    jest.useRealTimers();
});

test(`a card of two questions is asked, answered and sent by voice alone, the surface up without a gap from the question to the answer`, async () => {
    const { asks, answers, queued } = await exchange();
    await say(`Gato, puść na Jurku Wandę`);
    await quiet(8000);
    expect(started).toEqual([`puść na Jurku Wandę`]);
    asks(`q-1`, WHAT, WHO);
    seen = [];
    await quiet(PREPARES_MS + 500);
    expect([shown(), lit()]).toEqual([WHAT.question, false]);
    await quiet(SPEAKS_MS);
    // Its turn over, the question stands where it was, and no name is needed.
    expect(seen).toEqual([``, `speaking`, `following`]);
    expect(shown()).toBe(WHAT.question);
    await say(`Na YouTube Music`);
    await quiet(5500);
    expect([said.length, said.at(-1)?.startsWith(WHO.question), answers]).toEqual([2, true, []]);
    expect(shown()).toBe(WHO.question);
    await say(`Khmerski artysta, VannDa`);
    await quiet(2500);
    expect(answers).toEqual([{ kind: `question`, requestId: `q-1`, answers: { [WHAT.question]: [`Na YouTube Music`], [WHO.question]: [`Khmerski artysta, VannDa`] } }]);
    expect(queued).toEqual([]);
    expect(seen).toEqual([``, `speaking`, `following`, `hearing`, `writing`, `going`, `sent`, `speaking`, `following`, `hearing`, `writing`, `going`, `sent`]);
    await quiet(6000);
    expect(seen.at(-1)).toBe(``);
});

test(`keys, chairs and music in the room neither light the window nor move the surface, whatever is expected of the person`, async () => {
    const { asks } = await exchange();
    for (let index = 0; index < 4; index += 1) {
        await noise();
    }
    expect(seen).toEqual([``]);
    await say(`Gato, puść na Jurku Wandę`);
    await quiet(8000);
    asks(`q-1`, WHAT);
    await quiet(PREPARES_MS + SPEAKS_MS + 500);
    seen = [];
    for (let index = 0; index < 8; index += 1) {
        await noise();
        expect(lit()).toBe(false);
    }
    expect(seen).toEqual([`following`]);
    // And it does not keep the window open for good.
    for (let index = 0; index < 20; index += 1) {
        await noise();
    }
    expect(seen).toEqual([`following`, ``]);
});

test(`noise over words about to go neither hides them nor holds them back for good`, async () => {
    await exchange();
    await say(`Gato, puść na Jurku Wandę`);
    seen = [];
    for (let index = 0; index < 5; index += 1) {
        await noise();
    }
    expect(started).toEqual([`puść na Jurku Wandę`]);
    expect(seen).toEqual([`going`, `sent`]);
});

test(`own words said by name to a question asked aloud answer it, long after the window for them closed`, async () => {
    const { asks, answers, queued } = await exchange();
    await say(`Gato, puść na Jurku Wandę`);
    await quiet(8000);
    asks(`q-1`, WHAT);
    await quiet(40_000);
    expect(seen.at(-1)).toBe(``);
    await say(`Gato, na YouTube Music`);
    await quiet(3000);
    expect(answers).toEqual([{ kind: `question`, requestId: `q-1`, answers: { [WHAT.question]: [`na YouTube Music`] } }]);
    expect(queued).toEqual([]);
});

test(`a person who speaks while the voice is still being made ready is heard, and not spoken over`, async () => {
    const { says, queued } = await exchange();
    await say(`Gato, puść na Jurku Wandę`);
    await quiet(8000);
    says(`Gra na Jurku.`);
    await quiet(200);
    // Still being made ready, and the microphone is not deaf for it.
    await say(`Gato, i zrób głośniej`);
    await quiet(5000);
    // What they said started the next turn, so what there was to say of the one before it is no longer worth saying.
    expect([queued, said]).toEqual([[`i zrób głośniej`], []]);
});

test(`a question answered by hand stops being asked, and leaves nothing up behind it`, async () => {
    const { asks, answeredByHand } = await exchange();
    await say(`Gato, puść na Jurku Wandę`);
    await quiet(8000);
    asks(`q-1`, WHAT);
    await quiet(PREPARES_MS + 500);
    expect(voice.state.value).toBe(`speaking`);
    answeredByHand(`q-1`);
    seen = [];
    await quiet(3000);
    expect([voice.state.value, seen]).toEqual([`idle`, [``]]);
});

test(`somebody thinking aloud is not answering`, async () => {
    const { asks, answers } = await exchange();
    await say(`Gato, puść na Jurku Wandę`);
    await quiet(8000);
    asks(`q-1`, WHAT);
    await quiet(PREPARES_MS + SPEAKS_MS + 500);
    seen = [];
    await say(`Hmm, yyy...`);
    expect([seen, answers]).toEqual([[`following`], []]);
    await say(`Ta trzecia`);
    await quiet(2500);
    expect(answers.map((answer) => answer.kind === `question` && answer.answers)).toEqual([{ [WHAT.question]: [`Plik lokalny na Jurku`] }]);
});

test(`with spoken replies off, a card opens the way to answer it aloud all the same`, async () => {
    settings.value.voice.replies = false;
    const { asks, answers } = await exchange();
    await say(`Gato, puść na Jurku Wandę`);
    await quiet(8000);
    asks(`q-1`, WHAT);
    await quiet(500);
    expect([said, seen.at(-1), shown()]).toEqual([[], `following`, WHAT.question]);
    await say(`ta pierwsza`);
    await quiet(2500);
    expect(answers).toHaveLength(1);
});
