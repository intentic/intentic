import { CloudVoiceError, type VoiceChunk } from "./cloud-voices.js";
import { type ConnectedSpeech, speakConnected, type VoiceServer } from "./connected-voice.js";

/* A connection's speech model over a fake server: what it is asked, and how each shape a server may answer in is read. */

interface Asked {
    readonly url: string;
    readonly body: Record<string, unknown>;
    readonly headers: Headers;
}

const serverAnswering = (...answers: Response[]): { readonly server: VoiceServer; readonly asked: Asked[] } => {
    const asked: Asked[] = [];
    return {
        asked,
        server: {
            label: "openrouter",
            base: "https://openrouter.ai/api/v1",
            headers: { authorization: "Bearer k" },
            fetch: async (url, init) => {
                asked.push({ url, body: JSON.parse(String(init.body)), headers: new Headers(init.headers) });
                return answers[asked.length - 1] ?? new Response("no more answers", { status: 500 });
            },
        },
    };
};

const speech = (fields: Partial<ConnectedSpeech> = {}): ConnectedSpeech => ({
    text: "Cześć.",
    model: "hexgrad/kokoro-82m",
    voice: "af_heart",
    speed: 1,
    signal: new AbortController().signal,
    ...fields,
});

const heard = async (chunks: AsyncIterable<VoiceChunk>): Promise<{ readonly samples: number[]; readonly rates: number[] }> => {
    const samples: number[] = [];
    const rates: number[] = [];
    for await (const chunk of chunks) {
        samples.push(...chunk.samples);
        rates.push(chunk.sampleRate);
    }
    return { samples, rates: [...new Set(rates)] };
};

const PCM = [0x00, 0x40, 0x00, 0xc0];
const answer = (bytes: readonly number[], type: string, headers: Record<string, string> = {}): Response =>
    new Response(new Uint8Array(bytes), { headers: { "content-type": type, ...headers } });

const le = (value: number, bytes: number): number[] => Array.from({ length: bytes }, (_, index) => (value >> (index * 8)) & 0xff);
const ascii = (text: string): number[] => [...text].map((letter) => letter.charCodeAt(0));
// A WAV as a server streams one: the sizes written before the sound existed, and a chunk nobody reads before the data.
const wav = (rate: number, bits = 16): number[] => [
    ...ascii("RIFF"), ...le(0xffffffff, 4), ...ascii("WAVE"),
    ...ascii("fmt "), ...le(16, 4), ...le(1, 2), ...le(1, 2), ...le(rate, 4), ...le(rate * 2, 4), ...le(2, 2), ...le(bits, 2),
    ...ascii("LIST"), ...le(4, 4), ...ascii("INFO"),
    ...ascii("data"), ...le(0xffffffff, 4),
    ...PCM,
];

test("the model, its voice and the text go to the connection's own address, with its key", async () => {
    const { server, asked } = serverAnswering(answer(PCM, "audio/pcm"));
    expect(await heard(speakConnected(server, speech()))).toEqual({ samples: [0.5, -0.5], rates: [24_000] });
    expect(asked[0]?.url).toBe("https://openrouter.ai/api/v1/audio/speech");
    expect(asked[0]?.headers.get("authorization")).toBe("Bearer k");
    expect(asked[0]?.body).toEqual({ model: "hexgrad/kokoro-82m", input: "Cześć.", voice: "af_heart", response_format: "pcm" });
});

test("sound is played at the rate the server names", async () => {
    const { server } = serverAnswering(answer(PCM, "audio/pcm;rate=44100"));
    expect((await heard(speakConnected(server, speech()))).rates).toEqual([44_100]);
});

test("a server that only makes WAV is still heard, at the file's own rate, whatever its chunks", async () => {
    const bytes = wav(22_050);
    const { server } = serverAnswering(
        new Response(
            new ReadableStream<Uint8Array>({
                start: (controller) => {
                    for (const at of [0, 3, 20, 47]) {
                        controller.enqueue(new Uint8Array(bytes.slice(at, [3, 20, 47, bytes.length][[0, 3, 20, 47].indexOf(at)])));
                    }
                    controller.close();
                },
            }),
            { headers: { "content-type": "audio/wav" } },
        ),
    );
    expect(await heard(speakConnected(server, speech()))).toEqual({ samples: [0.5, -0.5], rates: [22_050] });
});

test("a model with one pace of its own is asked again at it", async () => {
    const { server, asked } = serverAnswering(new Response("speed is not supported", { status: 400 }), answer(PCM, "audio/pcm"));
    expect((await heard(speakConnected(server, speech({ speed: 1.25 })))).samples).toEqual([0.5, -0.5]);
    expect(asked.map(({ body }) => body["speed"])).toEqual([1.25, undefined]);
});

test("the request's id is handed on, which is what its price is asked for by", async () => {
    const { server } = serverAnswering(answer(PCM, "audio/pcm", { "x-generation-id": "gen-1" }));
    const ids: string[] = [];
    await heard(speakConnected(server, speech({ onGeneration: (id) => ids.push(id) })));
    expect(ids).toEqual(["gen-1"]);
});

const failure = async (response: Response): Promise<string> => {
    try {
        await heard(speakConnected(serverAnswering(response).server, speech()));
        return "it spoke";
    } catch (error) {
        return error instanceof CloudVoiceError ? error.message : `not a refusal: ${String(error)}`;
    }
};

test("a refusal, an mp3 and a WAV of another depth are each said in words", async () => {
    expect(await failure(new Response("bad key", { status: 401 }))).toBe("openrouter refused the API key (401): bad key");
    expect(await failure(answer([1, 2, 3], "audio/mpeg"))).toBe("openrouter answered in audio/mpeg, which this can't play as it arrives");
    expect(await failure(answer(wav(24_000, 24), "audio/wav"))).toBe("openrouter answered in a WAV this can't play (format 1, 1 channels, 24 bits)");
});
