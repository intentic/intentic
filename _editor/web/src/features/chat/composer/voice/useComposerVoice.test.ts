import type { SpeechStatus } from "@intentic/sandbox-contract/schemas/speech";
import { createApp, customRef, defineComponent, h, type Ref, ref, shallowRef } from "vue";
import type { Heard, VoiceError, VoiceInput, VoiceState } from "../../../../models/voice/useVoiceInput";

// Pins what the composer makes of voice: the words appear in the box while they are spoken and are replaced by what
// was heard, the pause sends only once nothing more is coming, words that land after a stop are written and not sent,
// the model's download is a progress row while the mic already listens, and a failure stays on screen with the one way
// past it, offered only to a reader who may take it.

jest.doMock(`../../../../client/sandbox/sandboxClient`, () => ({ sandboxJson: () => Promise.reject(new Error(`unmocked`)) }));
jest.doMock(`../../../../client/sandbox/streams/wsTicket`, () => ({ socketUrl: async () => undefined }));
jest.doMock(`../../../../app/analytics`, () => ({ track: jest.fn(), replaySessionId: () => undefined }));

const { useComposerVoice } = await import(`./useComposerVoice`);
const { dictationFor } = await import(`./dictation`);
const { voiceSend } = await import(`../../../../models/voice/voiceSend`);
const { activeSandboxId } = await import(`../../../../app/storage/activeSandbox`);
const { page, toInside } = await import(`../../../../lib/routes/links`);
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
const mounted = (
    options: {
        manages?: boolean;
        page?: Parameters<typeof useComposerVoice>[0][`page`];
        draft?: string;
        held?: Ref<string>;
        intercept?: (heard: string) => boolean;
    } = {},
) => {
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
                    page: options.page ?? capable,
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

afterEach(() => {
    jest.useRealTimers();
    voiceSend.value = `pause`;
});

describe(`a page that can never record`, () => {
    it(`disables the press and says why on the button, never starting the capture`, () => {
        const { voice, calls } = mounted({ page: { ...capable, document: { featurePolicy: { allowsFeature: () => false } } } });
        expect(voice.unsupported).toBe(`policy`);
        expect(voice.buttonHint.value).toEqual({
            title: `Talk hands-free`,
            note: `Unavailable here: this page isn't allowed to use the microphone.`,
        });
        voice.toggle();
        expect(calls).toEqual([]);
    });
});

// A watch holds the component whose setup made it, and this one belongs to the chat, which outlives every pane it is
// drawn in: made with the pane, it kept each open chat's first pane and all its rows.
it(`starts following the words as the mic is pressed, not as the pane is set up`, () => {
    const { input } = fakeInput();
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
    const link = dictationFor(ref(``), { ...input, interim });
    expect(followed).toBe(0);

    link.start(listener);
    link.start(listener);
    expect(followed).toBe(1);
});

describe(`words that answer a card said out loud`, () => {
    it(`are taken by the card, leaving the box as it was and sending nothing`, () => {
        jest.useFakeTimers();
        const taken: string[] = [];
        const { voice, input, draft, sent, say } = mounted({
            draft: `Note:`,
            intercept: (heard) => {
                taken.push(heard);
                return true;
            },
        });
        voice.toggle();
        input.interim.value = `the second`;
        say(`The second one.`);
        input.interim.value = ``;
        jest.advanceTimersByTime(2000);
        expect(taken).toEqual([`The second one.`]);
        expect(draft.value).toBe(`Note:`);
        expect(sent).toEqual([]);
    });

    it(`go to the box as ever when nothing takes them, and rest the mic only when asked`, () => {
        jest.useFakeTimers();
        const { voice, input, sent, say } = mounted({ intercept: () => false });
        voice.toggle();
        say(`Ship it.`);
        jest.advanceTimersByTime(1200);
        expect(sent).toEqual([`Ship it.`]);
        voice.rest(true);
        expect(input.resting.value).toBe(true);
        voice.rest(false);
        expect(input.resting.value).toBe(false);
    });
});

describe(`words as they are spoken`, () => {
    it(`show in the box while spoken, are replaced by what was heard, and go after the glance window`, () => {
        jest.useFakeTimers();
        const { voice, input, draft, sent, say } = mounted({ draft: `Note:` });
        voice.toggle();
        input.speaking.value = true;
        input.interim.value = `dodaj test`;
        expect(draft.value).toBe(`Note: dodaj test`);
        input.interim.value = `dodaj test dla segmentera`;
        expect(draft.value).toBe(`Note: dodaj test dla segmentera`);
        input.speaking.value = false;
        // The final lands, then its guess is let go (useVoiceInput's order): the words replace the guess in place.
        say(`Dodaj test dla segmentera.`);
        input.interim.value = ``;
        expect(draft.value).toBe(`Note: Dodaj test dla segmentera.`);
        expect(voice.armed.value).toBe(true);
        expect(voice.slotHint.value).toBe(`Sending: Esc to edit`);
        jest.advanceTimersByTime(1200);
        expect(sent).toEqual([`Note: Dodaj test dla segmentera.`]);
    });

    it(`hold the send while more is being said or heard, then give the glance window again`, () => {
        jest.useFakeTimers();
        const { voice, input, sent, say } = mounted();
        voice.toggle();
        say(`First part.`);
        input.speaking.value = true;
        jest.advanceTimersByTime(5000);
        expect(sent).toEqual([]);
        input.speaking.value = false;
        input.pending.value = 1;
        jest.advanceTimersByTime(5000);
        expect(sent).toEqual([]);
        input.pending.value = 0;
        say(`Second part.`);
        jest.advanceTimersByTime(1199);
        expect(sent).toEqual([]);
        jest.advanceTimersByTime(1);
        expect(sent).toEqual([`First part. Second part.`]);
    });

    it(`give the glance window from the moment the last words land, with no clock running while they come`, () => {
        jest.useFakeTimers();
        const { voice, input, sent, say } = mounted();
        voice.toggle();
        say(`Only part.`);
        input.speaking.value = true;
        jest.advanceTimersByTime(1200);
        expect(jest.getTimerCount()).toBe(0);
        input.speaking.value = false;
        jest.advanceTimersByTime(1199);
        expect(sent).toEqual([]);
        jest.advanceTimersByTime(1);
        expect(sent).toEqual([`Only part.`]);
    });

    it(`go into the box but are not sent when they land after the mic was stopped`, () => {
        jest.useFakeTimers();
        const { voice, draft, sent, say } = mounted();
        voice.toggle();
        voice.toggle();
        say(`late words`, false);
        jest.advanceTimersByTime(5000);
        expect([draft.value, sent]).toEqual([`late words`, []]);
    });

    it(`drains to the original draft after the pane leaves, without keeping the microphone or a send armed`, () => {
        jest.useFakeTimers();
        const first = mounted({ draft: `Note:` });
        first.voice.toggle();
        first.say(`One.`);
        first.input.pending.value = 2;
        first.input.interim.value = `tw`;
        first.unmount();
        expect(first.calls).toEqual([`start`, `stop`]);
        const other = mounted({ draft: `Other chat` });
        first.say(`Two.`, false);
        first.input.interim.value = ``;
        first.input.pending.value--;
        expect(first.draft.value).toBe(`Note: One. Two.`);
        const back = mounted({ held: first.draft });
        expect(back.voice.slotHint.value).toBe(`Transcribing…`);
        first.say(`Three.`, false);
        first.input.pending.value--;
        jest.advanceTimersByTime(5000);
        expect(back.draft.value).toBe(`Note: One. Two. Three.`);
        expect(other.draft.value).toBe(`Other chat`);
        expect([...first.sent, ...back.sent, ...other.sent]).toEqual([]);
        back.unmount();
        other.unmount();
    });

    it(`stay as written text when typing takes over mid-guess`, () => {
        const { voice, input, draft, calls } = mounted();
        voice.toggle();
        input.interim.value = `half a sent`;
        // composerKeys' input handler calls quit on every keystroke.
        voice.quit();
        expect(calls).toContain(`abandon`);
        expect(draft.value).toBe(`half a sent`);
    });
});

describe(`a person who sends their words themselves`, () => {
    it(`finds every phrase in the box, never sent, with the mic still listening for more`, () => {
        jest.useFakeTimers();
        voiceSend.value = `confirm`;
        const { voice, draft, sent, say } = mounted();
        expect(voice.buttonHint.value).toEqual({ title: `Talk hands-free`, note: `Your words wait for Send` });
        voice.toggle();
        expect(voice.slotHint.value).toBe(`Listening: your words wait for Send, Esc to stop`);
        say(`Fix the build.`);
        say(`Then rerun the tests.`);
        jest.advanceTimersByTime(10_000);
        expect(sent).toEqual([]);
        expect(voice.armed.value).toBe(false);
        expect(voice.on.value).toBe(true);
        expect(draft.value).toBe(`Fix the build. Then rerun the tests.`);
    });

    it(`keeps words already counting down in the box when the choice changes under them`, () => {
        jest.useFakeTimers();
        const { voice, draft, sent, say } = mounted();
        voice.toggle();
        say(`Ship it.`);
        expect(voice.armed.value).toBe(true);
        voiceSend.value = `confirm`;
        jest.advanceTimersByTime(5000);
        expect([draft.value, sent, voice.armed.value]).toEqual([`Ship it.`, [], false]);
    });
});

describe(`the model on its way`, () => {
    it(`is a progress row while the mic listens: how far, then how long, and that speech waits`, () => {
        jest.useFakeTimers();
        const { voice, input } = mounted();
        voice.toggle();
        input.model.value = { provisioned: true, model: `downloading`, engine: `parakeet`, received: 0, total: 640 * 1_048_576 };
        expect(voice.setup.value).toEqual({
            fraction: 0,
            line: `Setting up voice: 0 B of 640 MB · speak now, nothing is lost`,
            valuetext: `Setting up voice: 0 B of 640 MB`,
        });
        expect(voice.slotHint.value).toBe(`Listening: keep talking, your words appear as soon as voice is ready`);
        // Two seconds later, a fifth of it: the pace says how long the rest takes.
        jest.advanceTimersByTime(2000);
        input.pending.value = 2;
        input.model.value = { provisioned: true, model: `downloading`, engine: `parakeet`, received: 128 * 1_048_576, total: 640 * 1_048_576 };
        expect(voice.setup.value?.line).toBe(`Setting up voice: 128 MB of 640 MB · about 8 seconds left · 2 phrases waiting`);
        expect(voice.setup.value?.fraction).toBeCloseTo(0.2);

        input.bridged.value = true;
        expect(voice.setup.value?.line).toContain(`your browser is writing meanwhile`);
        expect(voice.slotHint.value).toBe(`Listening: your browser writes, on this device, until voice is ready`);

        input.model.value = { provisioned: true, model: `ready`, engine: `parakeet` };
        expect(voice.setup.value).toBeUndefined();
    });

    it(`is no row when the mic is off and nothing is waiting`, () => {
        const { voice, input } = mounted();
        input.model.value = { provisioned: true, model: `downloading`, engine: `parakeet`, received: 1, total: 10 };
        expect(voice.setup.value).toBeUndefined();
    });

    it(`is loaded ahead when the pointer reaches the mic`, () => {
        const { voice, calls } = mounted();
        voice.warm();
        expect(calls).toEqual([`warm`]);
    });
});

describe(`a failed press`, () => {
    it(`offers the update card's own button when the sandbox cannot hear, as a warning`, () => {
        // The sandbox the link is made in while no route names one (lib/routes/links.ts `here`).
        activeSandboxId.value = `sb-1`;
        const update = toInside(`sb-1`, page.sandboxSettings(undefined, { hash: `sandbox-update-action` }));
        const { voice, input } = mounted();
        input.error.value = `needs-rebuild`;
        expect(voice.failure.value).toMatchObject({
            code: `needs-rebuild`,
            message: `Voice isn't available on this version of the sandbox. Updating it adds it.`,
            tone: `warning`,
            action: { to: update },
            repeats: 0,
        });
        input.error.value = `unavailable`;
        expect(voice.failure.value?.action?.to).toBe(update);
    });

    it(`offers no page to a reader who could not act on it`, () => {
        const { voice, input } = mounted({ manages: false });
        input.error.value = `needs-rebuild`;
        expect(voice.failure.value?.action).toBeUndefined();
    });

    it(`offers a retry for a failed download to anyone, since retrying is no change to the sandbox`, () => {
        const { voice, input, calls } = mounted({ manages: false });
        input.error.value = `fetch-failed`;
        expect(voice.failure.value).toMatchObject({ code: `fetch-failed`, tone: `warning`, action: { label: `Retry` } });
        voice.failure.value?.action?.run?.();
        expect(calls).toEqual([`retry`]);
    });

    it(`goes when typing starts or the line is dismissed`, () => {
        const { voice, input } = mounted();
        input.error.value = `failed`;
        voice.quit();
        expect(voice.failure.value).toBeUndefined();
        input.error.value = `failed`;
        voice.dismiss();
        expect(voice.failure.value).toBeUndefined();
    });
});
