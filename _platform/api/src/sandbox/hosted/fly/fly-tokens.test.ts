import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { mintAppDeployToken, revokeDeployToken } from "./fly-tokens.js";

afterEach(() => {
    unstubAllGlobals();
});

// Org deploy credentials can create this token through Machines, but GraphQL refuses createLimitedAccessToken.
it(`mints through the app's Machines endpoint, short-lived, and keeps the returned token intact`, async () => {
    const fetch = jest.fn(async (_url: URL | string, _init?: RequestInit) => Response.json({ token: `FlyV1 fm2_app` }));
    stubGlobal(`fetch`, fetch);
    expect(await mintAppDeployToken(`org-token`, { app: `intentic-sbx-abc`, expiryMinutes: 45 })).toBe(`FlyV1 fm2_app`);
    const [[url, init] = []] = fetch.mock.calls;
    expect(String(url)).toBe(`https://api.machines.dev/v1/apps/intentic-sbx-abc/deploy_token`);
    expect(JSON.parse(String(init?.body))).toEqual({ expiry: `45m` });
});

it.each([
    [403, { error: `refused` }],
    [503, { error: `refused` }],
    [200, {}],
    [200, { token: `` }],
])(`mints nothing from an HTTP %s answering %j`, async (status, body) => {
    stubGlobal(`fetch`, async () => Response.json(body, { status }));
    await expect(mintAppDeployToken(`fly`, { app: `app`, expiryMinutes: 45 })).rejects.toThrow();
});

it(`still revokes legacy GraphQL tokens by id`, async () => {
    const sent: unknown[] = [];
    stubGlobal(`fetch`, async (_url: URL | string, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)));
        return Response.json({ data: { deleteLimitedAccessToken: { token: `x` } } });
    });
    await revokeDeployToken(`fly`, `lat-1`);
    expect(sent).toEqual([{ query: expect.stringContaining(`deleteLimitedAccessToken`), variables: { input: { id: `lat-1` } } }]);
});
