import { type VoicePicks, type VoiceSettings, VoiceSettingsSchema, type VoiceStatus } from "@intentic/sandbox-contract/schemas/voice";
import type { HttpFetch, VoiceChunk } from "./cloud-voices.js";
import type { ModelState } from "../model-store.js";
import type { VoiceModelStore } from "./voice-model-store.js";
import type { VoiceProcess } from "./voice-process.js";
import type { SynthAsk, SynthSpec } from "./voice-synth.js";
import {
    createVoice,
    type SpeakEvents,
    type SpeakRequest,
    speakerFor,
    type SpeechEgress,
    type SpokenReplyAsk,
    type SpokenWords,
    type VoiceConnection,
    type VoiceDeps,
    type VoiceSpend,
    VoiceUnprovisionedError,
} from "./voice.js";

/* The voice facade over its seams: a fake voice process standing in for the models, a fake model store, a fake
   provider. What it pins is who speaks which language, what words a reply becomes, and that a provider failing part
   way through hands the rest to this sandbox's own voice rather than going quiet. */

const settingsOf = (fields: Partial<VoiceSettings> = {}): VoiceSettings => ({ ...VoiceSettingsSchema.parse({}), ...fields });

const connection = { provider: "endpoint/openrouter", model: "x-ai/grok-voice", voice: "" };
const cloudOf = (provider: "deepgram" | "elevenlabs" | "cartesia") => ({ provider, secret: "KEY", model: "", voice: "" });

test.each([
    ["a language nobody chose for is Kokoro's where Kokoro speaks it", {}, "en", "kokoro/af_heart"],
    ["and Piper's elsewhere", {}, "pl", "piper/pl_PL-gosia-medium"],
    ["a language no voice speaks is said in English", {}, "tlh", "kokoro/af_heart"],
    ["the owner's pick for a language wins", { voices: { pl: "piper/pl_PL-darkman-medium" }, connection }, "pl", "piper/pl_PL-darkman-medium"],
    ["a connected provider speaks the languages it knows", { cloud: cloudOf("deepgram") }, "de", "deepgram"],
    ["and only those", { cloud: cloudOf("deepgram") }, "pl", "piper/pl_PL-gosia-medium"],
    ["a pick of a provider no longer connected is passed over", { voices: { en: "elevenlabs/abc" } }, "en", "kokoro/af_heart"],
    ["a pick of a connection no longer set is passed over", { voices: { en: "connected/default" } }, "en", "kokoro/af_heart"],
    ["a model on a connection speaks every language, before a service set beside it", { connection, cloud: cloudOf("elevenlabs") }, "ka", "connected"],
] satisfies [string, Partial<VoiceSettings>, string, string][])("%s", (_name, settings, language, expected) => {
    const speaker = speakerFor(settingsOf(settings), language);
    expect(speaker.kind === "local" ? speaker.voice.id : speaker.kind === "cloud" ? speaker.provider : speaker.kind).toBe(expected);
});

test("a role speaks a language in its own voice before the owner's pick for it, where that voice can still speak", () => {
    const settings = settingsOf({ voices: { pl: "piper/pl_PL-gosia-medium" }, connection });
    const idOf = (language: string, role: VoicePicks): string => {
        const speaker = speakerFor(settings, language, { role });
        return speaker.kind === "local" ? speaker.voice.id : speaker.kind;
    };
    expect(idOf("pl", { pl: "piper/pl_PL-darkman-medium" })).toBe("piper/pl_PL-darkman-medium");
    expect(idOf("pl", { en: "kokoro/am_adam" })).toBe("piper/pl_PL-gosia-medium");
    expect(idOf("pl", { pl: "elevenlabs/abc" })).toBe("piper/pl_PL-gosia-medium");
    // Over a connection that would speak it, as a pick of the owner's is.
    expect(idOf("en", { en: "kokoro/am_adam" })).toBe("kokoro/am_adam");
});

test("`<provider>/default` is the provider's own voice, whatever voice its settings name", () => {
    const settings = settingsOf({ cloud: { ...cloudOf("elevenlabs"), voice: "v" }, voices: { en: "elevenlabs/default" } });
    expect(speakerFor(settings, "en")).toMatchObject({ kind: "cloud", voice: "" });
});

// A process that "speaks" a tenth of a second per character, and records each sentence it was asked.
const fakeProcess = () => {
    const said: { readonly spec: SynthSpec; readonly ask: SynthAsk }[] = [];
    const process: VoiceProcess = {
        say: async (spec, ask) => {
            said.push({ spec, ask });
            return { samples: new Float32Array(ask.text.length * 2_400), sampleRate: 24_000 };
        },
        loaded: () => true,
        close: () => {},
    };
    return { said, process };
};

const readyStore = (states: Partial<Record<string, ModelState>> = {}): VoiceModelStore => ({
    state: async (model) => states[model.id] ?? { state: "ready", dir: `/models/${model.id}` },
    ensure: async (model) => `/models/${model.id}`,
    remove: async () => {},
});

const voiceWith = (overrides: Partial<VoiceDeps>) =>
    createVoice({
        cacheDir: "/tmp/voice-test",
        log: () => {},
        settings: async () => settingsOf(),
        secret: async () => undefined,
        store: readyStore(),
        provisioned: () => true,
        ...overrides,
    });

interface Heard {
    readonly chunks: VoiceChunk[];
    readonly spoken: SpokenWords[];
    readonly notices: string[];
    readonly statuses: VoiceStatus[];
}

const listen = async (voice: ReturnType<typeof createVoice>, request: SpeakRequest, signal = new AbortController().signal): Promise<Heard> => {
    const heard: Heard = { chunks: [], spoken: [], notices: [], statuses: [] };
    const events: SpeakEvents = {
        spoken: (words) => heard.spoken.push(words),
        notice: (message) => heard.notices.push(message),
        status: (status) => heard.statuses.push(status),
    };
    for await (const chunk of voice.speak(request, signal, events)) {
        heard.chunks.push(chunk);
    }
    return heard;
};

describe("createVoice", () => {
    test("reads a reply aloud a sentence at a time, in the voice of its own language", async () => {
        const { said, process } = fakeProcess();
        const heard = await listen(voiceWith({ process }), {
            text: "Gotowe. Formularz logowania odrzuca teraz puste hasło.\n\n```\nkod\n```\n\nCzy to ma zostać tak jak jest?",
            as: "read",
            lang: "en-US",
        });
        expect(heard.spoken).toEqual([
            {
                text: "Gotowe. Formularz logowania odrzuca teraz puste hasło. Kod, 1 linia. Czy to ma zostać tak jak jest?",
                lang: "pl",
                voice: "piper/pl_PL-gosia-medium",
            },
        ]);
        expect(said.map(({ ask }) => ask.text)).toEqual(["Gotowe. Formularz logowania odrzuca teraz puste hasło.", "Kod, 1 linia. Czy to ma zostać tak jak jest?"]);
        expect(said.every(({ spec }) => spec.kind === "piper" && spec.dir === "/models/vits-piper-pl_PL-gosia-medium")).toBe(true);
        expect(heard.chunks).toHaveLength(2);
    });

    test("a reply is the spoken-reply job's words, in the language the person asked in", async () => {
        const { said, process } = fakeProcess();
        const asked: SpokenReplyAsk[] = [];
        const voice = voiceWith({
            process,
            spokenReply: async (ask) => {
                asked.push(ask);
                return "Formularz już odrzuca puste hasło. Czy zablokowane konto ma mieć osobny komunikat?";
            },
        });
        const heard = await listen(voice, {
            text: "Done. The login form now rejects an empty password.",
            as: "reply",
            asked: "Popraw formularz logowania, żeby nie wysyłał pustego hasła",
            conversationId: "c-1",
        });
        expect(asked).toEqual([
            {
                reply: "Done. The login form now rejects an empty password.",
                asked: "Popraw formularz logowania, żeby nie wysyłał pustego hasła",
                conversationId: "c-1",
                language: "pl",
            },
        ]);
        expect(heard.spoken[0]).toMatchObject({ lang: "pl", voice: "piper/pl_PL-gosia-medium" });
        expect(said.map(({ ask }) => ask.text).join(" ")).toBe("Formularz już odrzuca puste hasło. Czy zablokowane konto ma mieć osobny komunikat?");
    });

    test("a reply short and plain enough already is said as it is, with nobody asked to shorten it", async () => {
        const asked: string[] = [];
        const saying = async (text: string, question: string): Promise<string> => {
            const { said, process } = fakeProcess();
            const spokenReply = async ({ reply }: SpokenReplyAsk): Promise<undefined> => {
                asked.push(reply);
            };
            await listen(voiceWith({ process, spokenReply }), { text, as: "reply", asked: question });
            return said.map(({ ask }) => ask.text).join(" ");
        };
        expect(await saying("Co chcesz doprecyzować w tym pytaniu?", "Puść na Jurku VannDę, to jest artysta")).toBe("Co chcesz doprecyzować w tym pytaniu?");
        expect(asked).toEqual([]);
        // Anything a voice cannot say as it stands, and anything in another language than was asked in, still goes to it.
        await saying("Fixed in `LoginForm.vue`.", "Fix the login form for me please");
        await saying("The song is playing on the other computer now.", "Puść na Jurku VannDę, to jest artysta");
        expect(asked).toHaveLength(2);
    });

    test("with no model for the job, or one that fails, a reply is its own opening words", async () => {
        for (const spokenReply of [async () => undefined, async () => { throw new Error("spent"); }]) {
            const { said, process } = fakeProcess();
            await listen(voiceWith({ process, spokenReply }), { text: "Done, the tests pass.\n\n- detail one\n- detail two", as: "reply" });
            expect(said.map(({ ask }) => ask.text)).toEqual(["Done, the tests pass."]);
        }
    });

    test("a provider that fails part way through hands the rest to this sandbox's voice, and says so", async () => {
        const { said, process } = fakeProcess();
        let requests = 0;
        const fetch: HttpFetch = async () => {
            requests += 1;
            return requests === 1 ? new Response(new Uint8Array(4_800), { status: 200 }) : new Response("no credits", { status: 402 });
        };
        const long = Array.from({ length: 24 }, (_, index) => `This is a sentence numbered ${index} of a long reply, with words in it to fill the request up.`).join(" ");
        const heard = await listen(
            voiceWith({
                process,
                fetch,
                settings: async () => settingsOf({ cloud: cloudOf("elevenlabs") }),
                secret: async (name) => (name === "KEY" ? "key" : undefined),
            }),
            { text: long, as: "plain" },
        );
        expect(requests).toBe(2);
        expect(heard.spoken[0]?.voice).toBe("elevenlabs/default");
        expect(heard.notices).toHaveLength(1);
        expect(heard.notices[0]).toContain("ElevenLabs");
        // The first request's sentences were heard from the provider; only the rest are spoken here.
        expect(said.length).toBeGreaterThan(0);
        expect(said[0]!.ask.text).not.toContain("numbered 0 ");
        expect(said.at(-1)!.ask.text).toContain("numbered 23 ");
    });

    test("a provider whose key is not stored never leaves the listener in silence", async () => {
        const { said, process } = fakeProcess();
        const heard = await listen(
            voiceWith({ process, settings: async () => settingsOf({ cloud: { provider: "cartesia", secret: "MISSING", model: "", voice: "" } }) }),
            { text: "The tests pass now.", as: "plain" },
        );
        expect(heard.notices[0]).toContain("MISSING");
        expect(said.map(({ ask }) => ask.text)).toEqual(["The tests pass now."]);
    });

    describe("on a connection", () => {
        const bodies: Record<string, unknown>[] = [];
        const held = (): VoiceConnection => ({
            server: {
                label: "openrouter",
                base: "https://openrouter.ai/api/v1",
                headers: {},
                fetch: async (_url, init) => {
                    bodies.push(JSON.parse(String(init.body)));
                    return new Response(new Uint8Array(4_800), { headers: { "content-type": "audio/pcm", "x-generation-id": `gen-${bodies.length}` } });
                },
            },
            listed: true,
            voices: ["Ara", "Rex"],
        });
        beforeEach(() => {
            bodies.length = 0;
        });

        test("the model speaks in its first published voice, and what it cost can be asked for", async () => {
            const { said, process } = fakeProcess();
            const spent: VoiceSpend[] = [];
            const heard = await listen(
                voiceWith({ process, settings: async () => settingsOf({ connection }), connection: async () => held(), spent: (spend) => void spent.push(spend) }),
                { text: "The tests pass now.", as: "plain", conversationId: "c-1" },
            );
            expect(bodies).toEqual([{ model: "x-ai/grok-voice", input: "The tests pass now.", voice: "Ara", response_format: "pcm" }]);
            expect(heard.spoken[0]?.voice).toBe("connected/default");
            expect(heard.notices).toEqual([]);
            expect(said).toEqual([]);
            expect(spent).toEqual([
                { provider: "endpoint/openrouter", model: "x-ai/grok-voice", conversationId: "c-1", durationMs: expect.any(Number), generations: ["gen-1"] },
            ]);
        });

        test.each([
            ["the privacy shield keeps here", async () => false, "privacy shield"],
            ["the privacy shield can't answer for", () => Promise.reject(new Error("the policy could not be read")), "the policy could not be read"],
        ])("text %s is spoken here, and nothing is sent", async (_name, answer, notice) => {
            const { said, process } = fakeProcess();
            const asked: SpeechEgress[] = [];
            const mayLeave = (egress: SpeechEgress): Promise<boolean> => {
                asked.push(egress);
                return answer();
            };
            const heard = await listen(voiceWith({ process, settings: async () => settingsOf({ connection }), connection: async () => held(), mayLeave }), {
                text: "I wrote to Anna Nowak.",
                as: "plain",
                conversationId: "c-1",
            });
            expect(asked).toEqual([{ provider: "endpoint/openrouter", text: "I wrote to Anna Nowak.", conversationId: "c-1" }]);
            expect(bodies).toEqual([]);
            expect(said.map(({ ask }) => ask.text)).toEqual(["I wrote to Anna Nowak."]);
            expect(heard.notices[0]).toContain(notice);
        });

        test("a connection taken off the sandbox leaves its own voice speaking, and the settings page saying so", async () => {
            const { said, process } = fakeProcess();
            const voice = voiceWith({ process, settings: async () => settingsOf({ connection }), connection: async () => undefined });
            const heard = await listen(voice, { text: "The tests pass now.", as: "plain" });
            expect(heard.notices[0]).toContain("its connection is gone");
            expect(said).toHaveLength(1);
            expect((await voice.voices()).connection).toEqual({ provider: "endpoint/openrouter", model: "x-ai/grok-voice", label: "endpoint/openrouter", ready: false, voices: [] });
        });
    });

    test("a preview speaks with the voice it names, whatever the text's language", async () => {
        const { said, process } = fakeProcess();
        await listen(voiceWith({ process }), { text: "Hello there, this is how I sound.", as: "plain", voice: "piper/de_DE-thorsten-medium" });
        expect(said[0]?.spec.model).toBe("vits-piper-de_DE-thorsten-medium");
    });

    test("a voice whose model is still on its way says how far it got before the first word", async () => {
        const { process } = fakeProcess();
        const store = readyStore({ "kokoro-multi-lang-v1_0": { state: "absent" } });
        const heard = await listen(voiceWith({ process, store }), { text: "Ready when you are.", as: "plain" });
        expect(heard.statuses[0]).toMatchObject({ voice: "kokoro/af_heart", model: "downloading", received: 0 });
        expect(heard.chunks).toHaveLength(1);
    });

    test("a stop ends it between sentences", async () => {
        const { said, process } = fakeProcess();
        const stop = new AbortController();
        const voice = voiceWith({ process });
        let chunks = 0;
        for await (const _ of voice.speak({ text: "One sentence here, said first. Then another one after it. And a third one too.", as: "plain" }, stop.signal)) {
            chunks += 1;
            stop.abort();
        }
        expect(chunks).toBe(1);
        expect(said).toHaveLength(1);
    });

    test("a machine with no runtime refuses rather than pretending to speak", async () => {
        const { process } = fakeProcess();
        const failure = await listen(voiceWith({ process, provisioned: () => false }), { text: "Hello.", as: "plain" }).catch((error: Error) => error);
        expect(failure).toBeInstanceOf(VoiceUnprovisionedError);
    });
});
