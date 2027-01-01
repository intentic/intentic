import { PC_QUESTIONS } from "@intentic/api-contract/pc-compat";
import { pcSummaryResponse } from "../worker/pc-summary";
import { pcLanguage, pcWords } from "./pc-words";

const generatedAt = "2027-01-01T00:00:00.000Z";
const model = { maker: "ASUS", model: "ROG G731GV", lastReported: generatedAt, reports: 2, results: { sound: { yes: 1, no: 1 } } };

test("only the public PC summary is requested, with no visitor data or redirects", async () => {
    for (const models of [[], [model]]) {
        const response = await pcSummaryResponse("GET", async (url, init) => {
            expect(url).toBe("https://api.intentic.dev/compat/pcs/summary");
            expect(init).toEqual({ redirect: "error", signal: expect.any(AbortSignal) });
            return Response.json({ generatedAt, models }, { headers: { "set-cookie": "private=value" } });
        });
        expect(response.status).toBe(200);
        expect(response.headers.has("set-cookie")).toBe(false);
        expect(response.headers.get("cache-control")).toBe("public, max-age=300");
        expect(await response.json()).toEqual({ generatedAt, models });
    }
});

test("errors and unexpected fields never turn into public reports or an empty result", async () => {
    expect((await pcSummaryResponse("POST")).status).toBe(405);
    for (const get of [
        async () => {
            throw new Error("offline");
        },
        async () => new Response(null, { status: 500 }),
        async () => Response.json({ generatedAt, models: [{ ...model, devices: [] }] }),
        async () => Response.json({ generatedAt, models: [{ ...model, results: { address: "private" } }] }),
    ]) {
        const response = await pcSummaryResponse("GET", get);
        expect(response.status).toBe(503);
        expect(response.headers.get("cache-control")).toBe("no-store");
    }
});

test("all web languages name every check and regional preferences are respected", () => {
    expect(pcLanguage(["ja", "pl-PL", "de"])).toBe("pl");
    expect(pcLanguage([])).toBe("en");
    for (const [language, words] of Object.entries(pcWords)) {
        expect<string>(pcLanguage([language])).toBe(language);
        expect(Object.keys(words.tests)).toEqual([...PC_QUESTIONS]);
    }
});
