import { refusedFetchError } from "@intentic/testing/real-failures";
import { unreachable } from "./gateway-route.js";

// Only a provider never reached may read as an outage (a 502 the runtimes retry and file as "provider-outage"); a fault
// of the gateway's own must not (2026-12-15: a locked stream's TypeError ended ~50 turns as outages).

const coded = (error: Error, code: string): Error => Object.assign(error, { code });

test("fetch's network failures, deadlines and socket errors are a provider never reached", async () => {
    expect(unreachable(await refusedFetchError())).toBe(true);
    expect(unreachable(coded(new Error("getaddrinfo EAI_AGAIN"), "EAI_AGAIN"))).toBe(true);
    expect(unreachable(coded(new Error("other side closed"), "UND_ERR_SOCKET"))).toBe(true);
    expect(unreachable(coded(new Error("read ECONNRESET"), "ECONNRESET"))).toBe(true);
    expect(unreachable(new DOMException("The operation timed out.", "TimeoutError"))).toBe(true);
});

test("the gateway's own faults are not", () => {
    expect(unreachable(coded(new TypeError("Invalid state: The ReadableStream is locked"), "ERR_INVALID_STATE"))).toBe(false);
    expect(unreachable(new TypeError("Cannot read properties of undefined (reading 'body')"))).toBe(false);
    expect(unreachable(new Error("masking failed"))).toBe(false);
    expect(unreachable(coded(new Error("bad header"), "ERR_INVALID_HTTP_TOKEN"))).toBe(false);
});
