import { createFailureRing } from "./window-failures.js";

// The owner window's own record: the launch line it writes, and what it keeps of the failures inside it until it
// closes.

const request = (url: string, resourceType: string, errorText?: string) => ({
    method: () => "POST",
    url: () => url,
    resourceType: () => resourceType,
    failure: () => (errorText === undefined ? null : { errorText }),
});

const response = (url: string, status: number, resourceType = "xhr") => ({
    status: () => status,
    url: () => url,
    request: () => request(url, resourceType),
});

const consoleMessage = (type: string, text: string) => ({ type: () => type, text: () => text });

test("failed pages and API calls are kept with their query values masked; images and successes are not", () => {
    const ring = createFailureRing(() => new Date("2026-10-11T00:00:00Z"));
    ring.response(response("https://x.com/i/api/onboarding?flow_token=abc123&lang=de#frag", 403));
    ring.response(response("https://x.com/ok", 200));
    ring.response(response("https://x.com/pixel.gif", 404, "image"));
    ring.requestFailed(request("https://accounts.google.com/signin?code=secret", "document", "net::ERR_CONNECTION_RESET"));
    ring.console(consoleMessage("warning", "just a warning"));
    ring.console(consoleMessage("error", "refresh failed: token=AbC9xY2kLmN0pQrS7tUvWxYz12345678"));
    const summary = ring.summary();
    expect(summary).toMatchObject({ total: 3, responses: 1, requestsFailed: 1, consoleErrors: 1 });
    expect(summary.recent[0]).toEqual({
        at: "2026-10-11T00:00:00.000Z",
        kind: "response",
        method: "POST",
        url: "https://x.com/i/api/onboarding?flow_token=***&lang=***",
        status: 403,
    });
    expect(summary.recent[1]).toMatchObject({ kind: "requestfailed", url: "https://accounts.google.com/signin?code=***", error: "net::ERR_CONNECTION_RESET" });
    // Only the newest twenty are kept, while the totals count all of them.
    for (let index = 0; index < 25; index += 1) {
        ring.response(response(`https://site.test/${String(index)}`, 500));
    }
    expect(ring.summary()).toMatchObject({ total: 28, recent: expect.objectContaining({ length: 20 }) });
    expect(ring.summary().recent[0]?.url).toBe("https://site.test/5");
    expect(summary.recent[2]?.text).toBe("refresh failed: token=***");
});
