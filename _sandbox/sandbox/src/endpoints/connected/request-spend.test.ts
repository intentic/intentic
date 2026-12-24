import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { priceOfAll, recordRequest } from "./request-spend.js";

// What the daemon's own requests to a provider cost: read back by id where the answer did not carry it, and written as
// rows no reader of turns counts.

const CONFIG: EndpointConfig = { baseUrl: "https://openrouter.ai/api/v1", protocol: "openai", apiKey: "key-1" };
const NOW = [0, 0];

const pricing = (prices: Readonly<Record<string, readonly (number | undefined)[]>>, asked: string[] = []): typeof fetch => {
    const tries = new Map<string, number>();
    return Object.assign(
        async (url: string | URL | Request): Promise<Response> => {
            asked.push(String(url));
            const id = new URL(String(url)).searchParams.get("id") ?? "";
            const at = tries.get(id) ?? 0;
            tries.set(id, at + 1);
            const price = prices[id]?.[at];
            return price === undefined ? new Response("not found", { status: 404 }) : Response.json({ data: { total_cost: price } });
        },
        { preconnect: () => undefined },
    );
};

test("what several requests cost is their sum, one priced a moment late asked again", async () => {
    const asked: string[] = [];
    const total = await priceOfAll(CONFIG, ["gen-1", "gen-2"], { fetchImpl: pricing({ "gen-1": [0.25], "gen-2": [undefined, 0.5] }, asked), waits: NOW });
    expect(total).toBe(0.75);
    expect(asked[0]).toBe("https://openrouter.ai/api/v1/generation?id=gen-1");
    expect(asked).toHaveLength(3);
});

test("one that never gets a price leaves the whole unknown rather than too small, and says so in the log", async () => {
    const said: string[] = [];
    expect(await priceOfAll(CONFIG, ["gen-1", "gen-2"], { fetchImpl: pricing({ "gen-1": [0.25] }), waits: NOW, log: (line) => said.push(line) })).toBeUndefined();
    expect(said).toEqual(["what request gen-2 cost could not be read: it answered 404"]);
    expect(await priceOfAll(CONFIG, [], { waits: NOW })).toBeUndefined();
});

test("a request is written as no turn, and an unknown price as unknown rather than free", async () => {
    const rows: unknown[] = [];
    const services = unstubbed<Pick<Services, "usage" | "logger">>("services", {
        usage: unstubbed<Services["usage"]>("usage", {
            record: async (turn) => {
                rows.push(turn);
            },
        }),
    });
    await recordRequest(services, { provider: "endpoint/router", model: "tts-1", job: "speech", conversationId: "c-1", durationMs: 40, costUsd: 0.01 });
    await recordRequest(services, { provider: "endpoint/router", model: "tts-1", job: "speech", durationMs: 40 });
    expect(rows).toEqual([
        expect.objectContaining({ purpose: "request", turns: 0, inputTokens: 0, conversationId: "c-1", costUsd: 0.01, costKnown: true }),
        expect.objectContaining({ purpose: "request", costUsd: 0, costKnown: false }),
    ]);
});
