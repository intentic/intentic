import { WebAPIPlatformError, WebAPIRequestError } from "@slack/web-api";
import { authFailure, closeSlackConnection, FatalSlackError, openSlackConnection } from "./client.js";

const refusal = (code: string): WebAPIPlatformError => new WebAPIPlatformError({ ok: false, error: code });

test("a refused start is fatal by the code Slack answered with, never by a sentence that only mentions one", () => {
    const reworded = refusal("token_revoked");
    reworded.message = "Slack said no";
    expect(authFailure(reworded, "appToken", "xapp-")).toBeInstanceOf(FatalSlackError);
    expect(authFailure(refusal("missing_scope"), "botToken", "xoxb-")).toBeInstanceOf(FatalSlackError);
    for (const passing of [new WebAPIRequestError(new Error("invalid_auth while connecting")), refusal("ratelimited")]) {
        expect(authFailure(passing, "botToken", "xoxb-")).toBe(passing);
    }
});

test("a connection knows what the app was granted, which Slack says in a header of auth.test's answer", async () => {
    const granted = jest.spyOn(globalThis, "fetch").mockImplementation(
        // SAFETY: the SDK calls fetch(url, init) and nothing else of it.
        (async () => Response.json({ ok: true, user_id: "U0BOT" }, { headers: { "x-oauth-scopes": "chat:write, im:history" } })) as unknown as typeof fetch,
    );
    try {
        const connection = await openSlackConnection("slack", "xoxb-1", { mode: "http", signingSecret: "s" });
        expect(connection.scopes).toEqual(["chat:write", "im:history"]);
    } finally {
        granted.mockRestore();
        await closeSlackConnection("slack");
    }
});
