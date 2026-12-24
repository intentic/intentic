import { pino } from "pino";
import { createAuth } from "../auth.js";
import { configSchema } from "../config.js";

// A return from Google that Better Auth can match to no sign-in, through its own handler: the reader has to land on a page
// of the editor's, never on this API's origin, which has none.

const API = `https://api.test`;

const auth = createAuth(
    configSchema.parse({
        database: { url: `postgres://x` },
        betterAuth: { secret: `s`.repeat(32) },
        api: { url: API },
        webOrigin: `https://app.test`,
        google: { clientId: `cid`, clientSecret: `cs` },
        log: { level: `silent`, pretty: `false` },
    }),
    // SAFETY: the one table such a return is looked up in, holding no sign-in.
    { verification: { findMany: async () => [], findFirst: async () => null, deleteMany: async () => ({ count: 0 }) } } as never,
    pino({ level: `silent` }),
);

const landsOn = async (path: string): Promise<string | null> => (await auth.handler(new Request(`${API}/api/auth${path}`))).headers.get(`location`);

describe(`a return from Google with no sign-in waiting for it`, () => {
    it(`lands on the editor's sign-in page, which says it didn't finish`, async () => {
        // Back, or a reload, after the sign-in was used.
        expect(await landsOn(`/callback/google?state=spent&code=x`)).toBe(`https://app.test/login?error=state_mismatch`);
        expect(await landsOn(`/callback/google?error=access_denied`)).toBe(`https://app.test/login?error=state_not_found`);
    });

    it(`goes on to the same page from Better Auth's own error address`, async () => {
        expect(await landsOn(`/error?error=state_mismatch`)).toBe(`https://app.test/login?error=state_mismatch`);
    });
});
