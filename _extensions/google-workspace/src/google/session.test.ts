import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import type { Connection } from "./accounts.js";
import { openSession, sessionPool } from "./session.js";

// One account's bearer token: minted once for its hour, again when it runs out, and never from a sign-in the card no
// longer holds.

const connection = (refreshToken: string, email = "ana@example.com"): Connection => ({
    name: "google",
    email,
    access: "write",
    mode: "user",
    credential: { mode: "user", clientId: "id", clientSecret: "client-secret", refreshToken },
    problem: undefined,
});

const noPlatform = async (): Promise<never> => {
    throw new Error("not a Connect Google card");
};

const fetchMock = jest.fn();
const minting = (token: string): void => void fetchMock.mockResolvedValue({ ok: true, json: async () => ({ access_token: token, expires_in: 3600 }) });

beforeEach(() => {
    fetchMock.mockReset();
    minting("minted-token");
    stubGlobal("fetch", fetchMock);
});
afterEach(() => {
    unstubAllGlobals();
});

let now = 0;
const clock = (): number => now;
beforeEach(() => {
    now = Date.parse("2026-08-09T12:00:00Z");
});

describe("openSession", () => {
    it("mints once for its hour, however many ask at once", async () => {
        const session = openSession(connection("refresh-1"), noPlatform, clock);
        expect(await Promise.all([session.token(), session.token()])).toEqual(["minted-token", "minted-token"]);
        now += 3000_000;
        expect(await session.token()).toBe("minted-token");
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("mints again for a token inside its expiry skew", async () => {
        const session = openSession(connection("refresh-1"), noPlatform, clock);
        await session.token();
        minting("fresh-token");
        now += 3600_000 - 30_000;
        expect(await session.token()).toBe("fresh-token");
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("refuses on Google's terms, with the fix, when the refresh token is dead, and asks again next time", async () => {
        const session = openSession(connection("refresh-1"), noPlatform, clock);
        fetchMock.mockResolvedValue({ ok: false, json: async () => ({ error: "invalid_grant", error_description: "Bad Request" }) });
        await expect(session.token()).rejects.toThrow(/die after 7 days/);
        minting("minted-token");
        expect(await session.token()).toBe("minted-token");
    });

    it("refresh() replaces the held token rather than returning it", async () => {
        const session = openSession(connection("refresh-1"), noPlatform, clock);
        expect(await session.token()).toBe("minted-token");
        minting("after-401");
        expect(await session.refresh()).toBe("after-401");
        expect(await session.token()).toBe("after-401");
    });
});

describe("sessionPool", () => {
    it("shares one session per account and person, and opens another once the card's sign-in changed", () => {
        const sessionFor = sessionPool(noPlatform);
        const first = sessionFor(connection("refresh-1"));
        expect(sessionFor(connection("refresh-1"))).toBe(first);
        expect(sessionFor(connection("refresh-1", "bo@example.com"))).not.toBe(first);
        expect(sessionFor(connection("refresh-2"))).not.toBe(first);
        expect(sessionFor({ ...connection("refresh-2"), access: "read" })).not.toBe(sessionFor(connection("refresh-2")));
    });
});
