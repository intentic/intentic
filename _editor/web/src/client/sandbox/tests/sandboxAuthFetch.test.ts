import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";

// The retry the authenticated fetch owes a refused bearer: once, with the bearer it actually sent blamed and a fresh
// one fetched. Both of the daemon's refusals (401: not taken; 428: taken but short of the passkey rule) earn it;
// nothing else does.

const state = {
    bearers: [`first`, `second`] as string[],
    rejected: [] as string[],
};

jest.doMock("../../session/sandboxSession", () => ({
    useSandboxSession: () => ({
        getSessionToken: async () => {
            const token = state.bearers.shift();
            return token === undefined ? undefined : { token, kind: `session` as const };
        },
        rejectSessionToken: (_target: unknown, bearer: { token: string }) => {
            state.rejected.push(bearer.token);
        },
    }),
}));
jest.doMock("../useSandbox", () => ({
    useSandbox: () => ({ active: { value: { token: `connect` } }, activeSandboxId: { value: `s1` }, daemonUrl: { value: `https://daemon.test` } }),
}));

const { sandboxAuthenticatedFetch, SandboxSignInError } = await import("../sandboxAuthFetch");
const { forecastWith } = await import("../access/forecast");

const fetchMock = jest.fn<(request: Request) => Promise<Response>>();
const bearerOf = (call: number): string | null => {
    const request = fetchMock.mock.calls[call]?.[0];
    return request === undefined ? null : request.headers.get(`authorization`);
};

beforeEach(() => {
    state.bearers = [`first`, `second`];
    state.rejected = [];
    fetchMock.mockReset();
    stubGlobal(`fetch`, fetchMock);
});
afterEach(() => unstubAllGlobals());

it.each([401, 428])(`a %i drops the bearer that was sent and retries once with the next`, async (status) => {
    fetchMock.mockResolvedValueOnce(new Response(`refused`, { status })).mockResolvedValueOnce(new Response(`{}`, { status: 200 }));
    const response = await sandboxAuthenticatedFetch(new Request(`https://daemon.test/settings`));
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(bearerOf(0)).toBe(`Bearer first`);
    expect(bearerOf(1)).toBe(`Bearer second`);
    expect(state.rejected).toEqual([`first`]);
});

it(`a 403 is a verdict on the identity, not the bearer: no retry, nothing blamed`, async () => {
    fetchMock.mockResolvedValueOnce(new Response(`forbidden`, { status: 403 }));
    const response = await sandboxAuthenticatedFetch(new Request(`https://daemon.test/settings`));
    expect(response.status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(state.rejected).toEqual([]);
});

// The connection reads the two apart: a reader who did not sign in is not a sandbox that is too busy to answer.
it(`says a sign-in is missing when the reader was asked and gave none, and nothing goes out`, async () => {
    state.bearers = [];
    await expect(sandboxAuthenticatedFetch(new Request(`https://daemon.test/settings`))).rejects.toBeInstanceOf(SandboxSignInError);
    // A background call asked nobody, so it says nothing of a sign-in.
    const background = await sandboxAuthenticatedFetch(new Request(`https://daemon.test/settings`), undefined, { background: true }).catch((error: unknown) => error);
    expect(background).toBeInstanceOf(Error);
    expect(background).not.toBeInstanceOf(SandboxSignInError);
    expect(fetchMock).toHaveBeenCalledTimes(0);
});

// A request the person's access already refuses is answered here, in the daemon's own words, and never sent: it would
// only be refused, logged and retried (access/forecast.ts). Only for the active sandbox, whose person the check knows.
describe(`a refusal the person's access foresees`, () => {
    const refused = jest.fn();
    beforeAll(() =>
        forecastWith(
            (sandboxId, method, path) =>
                sandboxId === `s1` && method === `GET` && path === `/secrets` ? { error: `maintainer access required`, floor: `maintainer`, reason: `floor` } : undefined,
            refused,
        ),
    );
    afterAll(() => forecastWith(() => undefined, () => undefined));

    it(`is answered with the daemon's refusal, marked as foreseen, and nothing goes out`, async () => {
        const response = await sandboxAuthenticatedFetch(new Request(`https://daemon.test/secrets`));
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ error: `maintainer access required`, floor: `maintainer`, reason: `floor`, predicted: true });
        expect(fetchMock).toHaveBeenCalledTimes(0);
        expect(refused).toHaveBeenCalledTimes(0);
    });
});
