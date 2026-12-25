import { WebAPIPlatformError, WebAPIRequestError } from "@slack/web-api";
import { authFailure, FatalSlackError } from "./client.js";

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
