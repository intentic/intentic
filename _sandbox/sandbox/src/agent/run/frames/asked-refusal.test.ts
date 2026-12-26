import type { RoutedEndpoint } from "../../providers/routed-refusal.js";
import { retriedRefusal } from "./asked-refusal.js";

/* WHAT A REQUEST THE CLI KEEPS RETRYING WAS REFUSED FOR, once the endpoint is asked for it: a server that wants a key its
   card has none of says so, and is not read as a plan without the model. */

const refusing = (message: string, type = "authentication_error") =>
    (async () => Response.json({ type: "error", error: { type, message } }, { status: 401 })) as unknown as typeof fetch;
const endpoint = (authToken: string): RoutedEndpoint => ({ baseUrl: "http://relay.test", authToken, model: "qwen3" });

test.each([
    ["a server that wants a key, on a card without one", "", 401, "x-api-key header is required", { code: "key-refused", message: expect.stringContaining("No API key is set") }],
    ["a gateway that says it as a 403", "", 403, "missing credentials", { code: "key-refused", message: expect.stringContaining("missing credentials") }],
    ["a model that server does not have", "", 401, "Your plan does not have access to qwen3", { code: "model-unavailable" }],
    ["an outage wearing the envelope", "", 503, "no auth available", { code: "model-unavailable" }],
    ["a key the server turned down", "sk-1", 401, "invalid x-api-key", { code: "key-refused", message: expect.stringContaining("refused the API key") }],
])("%s", async (_case, authToken, status, said, frame) => {
    expect(await retriedRefusal(endpoint(authToken), { status, rateLimited: false }, { fetchFn: refusing(said) })).toMatchObject(frame);
});
