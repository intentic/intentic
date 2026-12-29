import timers from "node:timers/promises";

// What a gateway under test loads before its own code (testing.ts): the chat service's addresses answered on this
// machine and no other address reachable, and the waits its SDK keeps between two connects cut short. A process without
// the variable is left as it is, so a test can import `localOnly` for a client of its own.

export const REDIRECTS_ENV = "GATEWAY_TEST_REDIRECTS";

const LONGEST_WAIT_MS = 20;

// `fetch` with each origin of `redirects` answered at the one beside it, and anything else off this machine refused.
export const localOnly = (redirects: Readonly<Record<string, string>>): typeof fetch => {
    const real = globalThis.fetch;
    return Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const asked = new URL(input instanceof Request ? input.url : String(input));
            const origin = redirects[asked.origin] ?? asked.origin;
            if (new URL(origin).hostname !== "127.0.0.1") {
                throw new Error(`a test asked for ${asked.origin}, which is not on this machine`);
            }
            const url = `${origin}${asked.pathname}${asked.search}`;
            return real(input instanceof Request ? new Request(url, input) : url, init);
        },
        { preconnect: real.preconnect },
    );
};

const given = process.env[REDIRECTS_ENV];
if (given !== undefined) {
    // SAFETY: written by testing.ts from the same type.
    globalThis.fetch = localOnly(JSON.parse(given) as Record<string, string>);
    const wait = timers.setTimeout;
    Object.assign(timers, {
        setTimeout: <T>(ms?: number, value?: T, options?: Parameters<typeof wait>[2]) => wait(Math.min(ms ?? 0, LONGEST_WAIT_MS), value, options),
    });
}
