import { CLOUD_VOICES, CloudVoiceError, type HttpFetch, pcmChunks, type VoiceChunk } from "./cloud-voices.js";

/* The providers over a fake fetch: what each is asked, how its raw audio is read, and how a refusal is said. */

async function* pieces(...chunks: number[][]): AsyncGenerator<Uint8Array> {
    for (const chunk of chunks) {
        yield new Uint8Array(chunk);
    }
}

const collect = async (chunks: AsyncIterable<VoiceChunk>): Promise<number[]> => {
    const samples: number[] = [];
    for await (const chunk of chunks) {
        samples.push(...chunk.samples);
    }
    return samples;
};

test("raw s16le is read across chunk boundaries that split a sample", async () => {
    // 0x4000 (0.5) split over two chunks, then -0x8000 (-1).
    const samples = await collect(pcmChunks(pieces([0x00], [0x40, 0x00], [0x80]), 24_000));
    expect(samples).toEqual([0.5, -1]);
});

const speech = { text: "Cześć.", language: "pl", voice: "", model: "", speed: 1, key: "k-123", signal: new AbortController().signal };

test("Deepgram's voice follows the language, since each of its voices speaks one", async () => {
    const asked: string[] = [];
    const fetch: HttpFetch = async (url) => {
        asked.push(url);
        return new Response(new Uint8Array([0x00, 0x40, 0x00, 0xc0]));
    };
    expect(await collect(CLOUD_VOICES.deepgram.speak({ ...speech, language: "de", voice: "aura-2-thalia-en" }, fetch))).toEqual([0.5, -0.5]);
    expect(asked).toEqual([expect.stringContaining("model=aura-2-viktoria-de")]);
});

test.each([
    [401, "invalid api key", "ElevenLabs refused the API key (401): invalid api key"],
    [429, "", "ElevenLabs is out of credits or rate-limited (429)"],
    [500, "oops", "ElevenLabs answered 500: oops"],
])("a provider answering %d is said in the owner's terms", async (status, body, message) => {
    const fetch: HttpFetch = async () => new Response(body, { status });
    await expect(collect(CLOUD_VOICES.elevenlabs.speak(speech, fetch))).rejects.toThrow(new CloudVoiceError(message));
});
