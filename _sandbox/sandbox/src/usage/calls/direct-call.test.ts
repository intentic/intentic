import { refusedFetchError } from "@intentic/testing/real-failures";
import { directCall, RATE_LIMIT_PARK_MS } from "./direct-call.js";

// SAFETY: the reader calls fetch with a URL string and reads only the answer's status, headers and body.
const answering = (body: string, init?: ResponseInit) => (async () => new Response(body, init)) as unknown as typeof fetch;

const asked = (fetchFn: typeof fetch, signal?: AbortSignal) => directCall("https://vendor.test/usage", {}, fetchFn, signal);

test("an answer is its JSON", async () => {
    expect(await asked(answering(`{"used":3}`))).toEqual({ payload: { used: 3 } });
});

test("a refusal is the provider's own sentence, and an answer that is not JSON is said to be that", async () => {
    expect(await asked(answering(`{"title":"restricted","detail":"Invalid access token","status":401}`, { status: 401 }))).toEqual({ failure: "Invalid access token" });
    expect(await asked(answering("<html>", { status: 502 }))).toEqual({ failure: "HTTP 502" });
    expect(await asked(answering("<html>"))).toEqual({ failure: "the provider answered something that is not JSON" });
});

test("a 429 carries how long to stay away, for as long as it asked or the park's own length", async () => {
    const limited = (after?: string) => asked(answering("{}", { status: 429, headers: after === undefined ? {} : { "retry-after": after } }));
    expect(await limited("90")).toEqual({ failure: "the provider is rate-limiting reads", retryAfterMs: 90_000 });
    expect(await limited()).toEqual({ failure: "the provider is rate-limiting reads", retryAfterMs: RATE_LIMIT_PARK_MS });
    expect(await limited("0")).toEqual({ failure: "the provider is rate-limiting reads", retryAfterMs: RATE_LIMIT_PARK_MS });
});

test("a call that never got through says so instead of throwing, and tells a silence from a dead line", async () => {
    const refused = await refusedFetchError();
    // SAFETY: as above; this one only rejects.
    const failing = (async () => {
        throw refused;
    }) as unknown as typeof fetch;
    expect(await asked(failing)).toEqual({ failure: "the provider could not be reached" });
    expect(await asked(failing, AbortSignal.abort())).toEqual({ failure: "the provider did not answer in time" });
});
