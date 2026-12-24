import type { SpeechStatus } from "@intentic/sandbox-contract/schemas/speech";
import { createApp, customRef, defineComponent, h, type Ref, ref, shallowRef } from "vue";
import type { Heard, VoiceError, VoiceInput, VoiceState } from "../../../../models/voice/useVoiceInput";

// What the composer makes of voice: words appear in the box while spoken and are replaced by what was heard, the pause
// sends only once nothing more is coming, and words that land after a stop are written and never sent.

jest.doMock(`../../../../client/sandbox/sandboxClient`, () => ({ sandboxJson: () => Promise.reject(new Error(`unmocked`)) }));
jest.doMock(`../../../../client/sandbox/streams/wsTicket`, () => ({ socketUrl: async () => undefined }));
jest.doMock(`../../../../app/analytics`, () => ({ track: jest.fn(), replaySessionId: () => undefined }));

const { useComposerVoice } = await import(`./useComposerVoice`);
const { dictationFor } = await import(`./dictation`);
const { voiceSend } = await import(`../../../../models/voice/voiceSend`);
type Voice = ReturnType<typeof useComposerVoice>;

const capable = {
    isSecureContext: true,
    navigator: { mediaDevices: { getUserMedia: () => Promise.reject(new Error(`not this test's`)) } },
    AudioWorkletNode: () => {},
    document: {},
};

// The voice input as the composer sees it, driven by the test: `say` delivers a phrase's words, the refs are set directly.
const fakeInput = () => {
    let onTranscript: ((text: string, heard: Heard) => void) | undefined;
    const calls: string[] = [];
    const input: VoiceInput = {
        state: ref<VoiceState>(`idle`),
        level: ref(0),
        pending: ref(0),
        speaking: ref(false),
        interim: ref(``),
        model: shallowRef<SpeechStatus>(),
        bridged: ref(false),
        error: ref<VoiceError>(),
        repeats: ref(0),
        resting: ref(false),
        start: (transcript) => {
            onTranscript = transcript;
            input.state.value = `listening`;
            calls.push(`start`);
        },
        stop: () => {
            input.state.value = `idle`;
            calls.push(`stop`);
        },
        abandon: () => {
            input.state.value = `idle`;
            input.interim.value = ``;
            calls.push(`abandon`);
        },
        dismiss: () => {
            input.error.value = undefined;
        },
        retry: () => calls.push(`retry`),
        warm: () => calls.push(`warm`),
    };
    return { input, calls, say: (text: string, live = true) => onTranscript?.(text, { live }) };
};

// Mounted, since the composable lets go of the mic on unmount.
const mounted = (options: { manages?: boolean; page?: object; draft?: string; held?: Ref<string>; intercept?: (heard: string) => boolean } = {}) => {
    const fake = fakeInput();
    const draft = options.held ?? ref(options.draft ?? ``);
    const sent: string[] = [];
    let voice!: Voice;
    const app = createApp(
        defineComponent({
            setup() {
                voice = useComposerVoice({
                    draft,
                    reachable: ref(true),
                    manages: ref(options.manages ?? true),
                    grew: () => {},
                    send: () => {
                        sent.push(draft.value);
                        draft.value = ``;
                    },
                    page: { ...capable, ...options.page },
                    input: fake.input,
                    intercept: options.intercept ?? (() => false),
                });
                return () => h(`div`);
            },
        }),
    );
    app.mount(document.createElement(`div`));
    return { voice, draft, sent, unmount: () => app.unmount(), ...fake };
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
    jest.useRealTimers();
    voiceSend.value = `pause`;
});

it(`never starts the capture on a page that can never record`, () => {
    const { voice, calls } = mounted({ page: { document: { featurePolicy: { allowsFeature: () => false } } } });
    expect(voice.unsupported).toBe(`policy`);
    voice.toggle();
    expect(calls).toEqual([]);
});

// A watch holds the component whose setup made it, and this one belongs to the chat, which outlives every pane it is
// drawn in: made with the pane, it kept each open chat's first pane and all its rows.
it(`starts following the words as the mic is pressed, not as the pane is set up`, () => {
    let followed = 0;
    const interim = customRef<string>((track) => ({
        get: () => {
            track();
            followed += 1;
            return ``;
        },
        set: () => undefined,
    }));
    const listener = { grew: () => undefined, intercept: () => false, heard: () => undefined };
    const link = dictationFor(ref(``), { ...fakeInput().input, interim });
    expect(followed).toBe(0);

    link.start(listener);
    link.start(listener);
    expect(followed).toBe(1);
});

it(`shows words as they are spoken, replaces the guess with what was heard, and sends after the glance window`, () => {
    const { voice, input, draft, sent, say } = mounted({ draft: `Note:` });
    voice.toggle();
    input.speaking.value = true;
    for (const guess of [`dodaj test`, `dodaj test dla segmentera`]) {
        input.interim.value = guess;
        expect(draft.value).toBe(`Note: ${guess}`);
    }
    input.speaking.value = false;
    // The final lands, then its guess is let go (useVoiceInput's order).
    say(`Dodaj test dla segmentera.`);
    input.interim.value = ``;
    expect([draft.value, voice.armed.value]).toEqual([`Note: Dodaj test dla segmentera.`, true]);
    jest.advanceTimersByTime(1200);
    expect(sent).toEqual([`Note: Dodaj test dla segmentera.`]);
});

it(`holds the send while more is being said or heard, then gives the glance window again`, () => {
    const { voice, input, sent, say } = mounted();
    voice.toggle();
    say(`First part.`);
    input.speaking.value = true;
    jest.advanceTimersByTime(5000);
    // No clock runs while they come: the wait is on the words, not a poll.
    expect(jest.getTimerCount()).toBe(0);
    input.pending.value = 1;
    input.speaking.value = false;
    jest.advanceTimersByTime(5000);
    say(`Second part.`);
    input.pending.value = 0;
    jest.advanceTimersByTime(1199);
    expect(sent).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(sent).toEqual([`First part. Second part.`]);
});

it(`lets a card waiting for an answer take the words, leaving the box as it was and sending nothing`, () => {
    const intercept = jest.fn(() => true);
    const { voice, input, draft, sent, say } = mounted({ draft: `Note:`, intercept });
    voice.toggle();
    input.interim.value = `the second`;
    say(`The second one.`);
    input.interim.value = ``;
    jest.advanceTimersByTime(2000);
    expect(intercept.mock.calls).toEqual([[`The second one.`]] as never);
    expect([draft.value, sent]).toEqual([`Note:`, []]);
});

it(`writes words that land after the mic was stopped, and does not send them`, () => {
    const { voice, draft, sent, say } = mounted();
    voice.toggle();
    voice.toggle();
    say(`late words`, false);
    jest.advanceTimersByTime(5000);
    expect([draft.value, sent]).toEqual([`late words`, []]);
});

it(`drains to the original draft after the pane leaves, without keeping the microphone or a send armed`, () => {
    const first = mounted({ draft: `Note:` });
    first.voice.toggle();
    first.say(`One.`);
    first.input.pending.value = 1;
    first.input.interim.value = `tw`;
    first.unmount();
    expect(first.calls).toEqual([`start`, `stop`]);
    const other = mounted({ draft: `Other chat` });
    const back = mounted({ held: first.draft });
    first.say(`Two.`, false);
    first.input.interim.value = ``;
    first.input.pending.value = 0;
    jest.advanceTimersByTime(5000);
    expect([back.draft.value, other.draft.value]).toEqual([`Note: One. Two.`, `Other chat`]);
    expect([...first.sent, ...back.sent, ...other.sent]).toEqual([]);
});

it(`keeps the guess as written text, and the mic off, when typing takes over`, () => {
    const { voice, input, draft, calls } = mounted();
    voice.toggle();
    input.interim.value = `half a sent`;
    // composerKeys' input handler calls quit on every keystroke.
    voice.quit();
    expect([calls.at(-1), draft.value]).toEqual([`abandon`, `half a sent`]);
});

it(`sends nothing by itself for a person who sends their own words, even one already counting down`, () => {
    const { voice, draft, sent, say } = mounted();
    voice.toggle();
    say(`Fix the build.`);
    expect(voice.armed.value).toBe(true);
    voiceSend.value = `confirm`;
    say(`Then rerun the tests.`);
    jest.advanceTimersByTime(10_000);
    expect([draft.value, sent, voice.armed.value, voice.on.value]).toEqual([`Fix the build. Then rerun the tests.`, [], false, true]);
});

it(`reads the model's download as a fraction and, once its pace is known, the time left`, () => {
    const { voice, input } = mounted();
    const downloading = (received: number): void => {
        input.model.value = { provisioned: true, model: `downloading`, engine: `parakeet`, received, total: 640 * 1_048_576 };
    };
    downloading(0);
    expect(voice.setup.value).toBeUndefined();
    voice.toggle();
    expect(voice.setup.value?.fraction).toBe(0);
    jest.advanceTimersByTime(2000);
    downloading(128 * 1_048_576);
    expect(voice.setup.value?.fraction).toBeCloseTo(0.2);
    expect(voice.setup.value?.line).toContain(`about 8 seconds left`);
});

// Updating is the owner's; retrying a download changes nothing in the sandbox.
it.each([
    [`needs-rebuild`, true, true],
    [`needs-rebuild`, false, false],
    [`fetch-failed`, false, true],
] as const)(`offers a way past %s to a reader who manages the sandbox (%s): %s`, (code, manages, offered) => {
    const { voice, input } = mounted({ manages });
    input.error.value = code;
    expect(voice.failure.value?.action !== undefined).toBe(offered);
    voice.quit();
    expect(voice.failure.value).toBeUndefined();
});
