import { hearConnected } from "./connected-hearing.js";
import type { VoiceServer } from "./voice/connected-voice.js";
import { wavSamples } from "./wav.js";

/* A connection's transcription model over a fake server: what a phrase is sent as, and what is read back. */

interface Asked {
    readonly url: string;
    readonly form: FormData;
}

const serverAnswering = (response: Response): { readonly server: VoiceServer; readonly asked: Asked[] } => {
    const asked: Asked[] = [];
    return {
        asked,
        server: {
            label: "OpenRouter",
            base: "https://openrouter.ai/api/v1",
            headers: { authorization: "Bearer k" },
            fetch: async (url, init) => {
                if (!(init.body instanceof FormData)) {
                    throw new Error("not a form");
                }
                asked.push({ url, form: init.body });
                return response;
            },
        },
    };
};

const phrase = (model = "openai/gpt-4o-transcribe", locale: string | undefined = "pl-PL") => ({
    samples: new Float32Array([0, 0.5, -0.5]),
    model,
    locale,
    signal: new AbortController().signal,
});

test("a phrase goes as one WAV, with the model and the language it is in", async () => {
    const { server, asked } = serverAnswering(Response.json({ text: " Napraw build. ", usage: { cost: 0.0004, seconds: 3 } }));
    expect(await hearConnected(server, phrase())).toEqual({ text: "Napraw build.", costUsd: 0.0004 });
    expect(asked[0]?.url).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    expect(asked[0]?.form.get("model")).toBe("openai/gpt-4o-transcribe");
    expect(asked[0]?.form.get("language")).toBe("pl");
    const file = asked[0]?.form.get("file");
    const wav = file instanceof Blob ? Buffer.from(await file.arrayBuffer()) : Buffer.alloc(0);
    expect([...wavSamples(wav)].map((sample) => Math.round(sample * 100) / 100)).toEqual([0, 0.5, -0.5]);
});

test("Whisper's sign-off over silence is no word somebody said, wherever it runs", async () => {
    const { server } = serverAnswering(Response.json({ text: "Thank you for watching." }));
    expect(await hearConnected(server, phrase("openai/whisper-1", undefined))).toEqual({ text: "", costUsd: undefined });
});

test("a refusal and an answer without words are failures, for this sandbox's own model to take over", async () => {
    await expect(hearConnected(serverAnswering(new Response("no credits", { status: 402 })).server, phrase())).rejects.toThrow("out of credits");
    await expect(hearConnected(serverAnswering(Response.json({ ok: true })).server, phrase())).rejects.toThrow("without the words");
});
