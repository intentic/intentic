import { createServer, type Server } from "node:http";
import { once } from "node:events";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { VoiceSettings } from "@intentic/sandbox-contract/schemas/voice";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { z } from "zod";
import type { Services } from "../../composition.js";
import { createDictation } from "./dictation.js";

// Dictation on a model of the owner's connections, over a server on loopback that stands in for the provider: what it is
// sent, what it cost, and everything that leaves a phrase to this machine instead.

const MODEL = "openai/whisper-large-v3";
const PHRASE = new Float32Array(16_000).fill(0.1);

type Spent = Parameters<Services["usage"]["record"]>[0];

let server: Server;
let base = "";
let asked: { readonly path: string; readonly form: FormData }[] = [];
let answer: () => { readonly status: number; readonly body: unknown } = () => ({ status: 200, body: {} });

beforeAll(async () => {
    server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
            const read = async (): Promise<void> => {
                const form = await new Response(Buffer.concat(chunks), { headers: { "content-type": request.headers["content-type"] ?? "" } }).formData();
                asked.push({ path: request.url ?? "", form });
                const { status, body } = answer();
                response.writeHead(status, { "content-type": "application/json" });
                response.end(JSON.stringify(body));
            };
            void read();
        });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = `http://127.0.0.1:${z.object({ port: z.number() }).parse(server.address()).port}/v1`;
});
afterAll(() => {
    server.close();
});
beforeEach(() => {
    asked = [];
    answer = () => ({ status: 200, body: { text: "Uruchom testy.", usage: { cost: 0.0004 } } });
});

interface Stand {
    readonly verdict?: "pass" | "mask";
    readonly connected?: boolean;
    readonly lists?: boolean;
    readonly chosen?: VoiceSettings["dictation"] | null;
}

const stand = ({ verdict = "pass", connected = true, lists = true, chosen = { provider: "endpoint/router", model: MODEL } }: Stand = {}) => {
    const spent: Spent[] = [];
    const card = unstubbed<Capability>("capability", { id: "router", kind: "endpoint", config: { baseUrl: base, protocol: "openai" } } as Partial<Capability>);
    const services = unstubbed<Services>("services", {
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { get: async () => (connected ? card : undefined) }),
        endpointModels: unstubbed<Services["endpointModels"]>("endpointModels", {
            models: async () => ({ models: [], others: lists ? [{ id: MODEL, label: MODEL, produces: ["transcription"] }] : [], default: "" }),
        }),
        logger: unstubbed<Services["logger"]>("logger", { warn: () => undefined }),
        privacyShield: unstubbed<Services["privacyShield"]>("shield", {
            decide: async () => unstubbed("decision", { verdict: verdict === "pass" ? { kind: "pass" } : { kind: "mask" } } as never),
        }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("settings", {
            get: async () => unstubbed("settings", { voice: { voices: {}, ...(chosen === null ? {} : { dictation: chosen }) } } as never),
        }),
        usage: unstubbed<Services["usage"]>("usage", {
            record: async (turn) => {
                spent.push(turn);
            },
        }),
    });
    return { dictation: createDictation(() => services), spent };
};

test("a phrase is sent whole with its language, and what it cost is written down as a request, not a turn", async () => {
    const { dictation, spent } = stand();
    expect(await dictation.hear(PHRASE, "pl-PL")).toBe("Uruchom testy.");
    expect(asked.map(({ path }) => path)).toEqual(["/v1/audio/transcriptions"]);
    expect([asked[0]?.form.get("model"), asked[0]?.form.get("language")]).toEqual([MODEL, "pl"]);
    const file = asked[0]?.form.get("file");
    expect(file instanceof Blob ? file.size : 0).toBe(44 + PHRASE.length * 2);
    await waitFor(() =>
        expect(spent).toEqual([expect.objectContaining({ provider: "endpoint/router", model: MODEL, job: "dictation", purpose: "request", turns: 0, costUsd: 0.0004, costKnown: true })]),
    );
});

test("nothing is sent where no connection is chosen, it is gone, the phrase is a click, or the shield masks", async () => {
    const cases: readonly [Stand, Float32Array][] = [
        [{ chosen: null }, PHRASE],
        [{ connected: false }, PHRASE],
        [{}, PHRASE.subarray(0, 2_000)],
        [{ verdict: "mask" }, PHRASE],
    ];
    for (const [how, samples] of cases) {
        expect(await stand(how).dictation.hear(samples, "pl-PL")).toBeUndefined();
    }
    expect(asked).toEqual([]);
});

test("a provider that fails leaves the phrase to this machine, and the settings page says why until one is heard", async () => {
    const { dictation, spent } = stand();
    answer = () => ({ status: 402, body: { error: { message: "Insufficient credits" } } });
    expect(await dictation.hear(PHRASE, "en")).toBeUndefined();
    expect(spent).toEqual([]);
    expect((await dictation.view()).dictation).toMatchObject({ state: "ready", error: expect.stringContaining("Insufficient credits") });
    answer = () => ({ status: 200, body: { text: "Run the tests." } });
    expect(await dictation.hear(PHRASE, "en")).toBe("Run the tests.");
    expect((await dictation.view()).dictation).toEqual({ provider: "endpoint/router", model: MODEL, label: "router", state: "ready" });
    // It named no price, which the page then says of the total.
    await waitFor(() => expect(spent).toEqual([expect.objectContaining({ costUsd: 0, costKnown: false })]));
});

test("the settings page is told where the choice stands", async () => {
    expect(await stand({ chosen: null }).dictation.view()).toEqual({});
    expect((await stand({ verdict: "mask" }).dictation.view()).dictation).toMatchObject({ state: "kept" });
    expect((await stand({ lists: false }).dictation.view()).dictation).toMatchObject({ state: "gone" });
    expect((await stand({ connected: false }).dictation.view()).dictation).toMatchObject({ state: "gone", label: "endpoint/router" });
});
