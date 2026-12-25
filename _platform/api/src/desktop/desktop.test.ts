import type { DesktopHandoff } from "@intentic/prisma";
import { call } from "@orpc/server";
import { createHash } from "node:crypto";
import type { OrpcContext } from "../context.js";
import { memoryDb, memoryTable } from "../memory-db.testing.js";
import { testConfig } from "../testing.js";
import { desktopRoutes } from "./desktop.routes.js";

/* A sign-in carried from the browser into the desktop app's webview, over the hand-off table in memory. */

const verifier = `v`.repeat(64);
const challenge = createHash(`sha256`).update(verifier).digest(`base64url`);
const headers = new Headers({ cookie: `session=abc` });

const world = () => {
    const handoffs: DesktopHandoff[] = [];
    let made = 0;
    const defaults = () => {
        made += 1;
        return { id: `h${made}`, createdAt: new Date(Date.now() + made) };
    };
    const api = { generateOneTimeToken: jest.fn(async () => ({ token: `ott-1` })), getAccessToken: jest.fn() };
    const accounts = [{ id: `acct-google`, userId: `u1`, providerId: `google` }];
    const { prisma } = memoryDb({ desktopHandoff: memoryTable(handoffs, { defaults }), account: memoryTable(accounts) });
    const as = (user: object | null) =>
        // SAFETY: these routes read only these parts of the context.
        ({ context: { prisma, config: testConfig({ secrets: { key: `0`.repeat(64) } }), auth: { api }, headers, user } as unknown as OrpcContext });
    return { handoffs, accounts, api, browser: as({ id: `u1`, email: `owner@example.com` }), app: as(null) };
};

describe(`desktop hand-off`, () => {
    // An account that signs in by email has no Google token to carry.
    it.each([[`google-jwt`], [undefined]])(`carries one session across once, to the app holding the verifier (Google token: %s)`, async (idToken) => {
        const { handoffs, api, browser, app } = world();
        await expect(call(desktopRoutes.pending, { verifier }, app)).resolves.toEqual({});

        await call(desktopRoutes.handoff, { challenge, ...(idToken && { idToken }) }, browser);
        const { handoff } = await call(desktopRoutes.handoff, { challenge, ...(idToken && { idToken }) }, browser);
        // The caller's own headers: the token has to belong to the session that asked. Neither credential rests readable.
        expect(api.generateOneTimeToken).toHaveBeenCalledWith({ headers });
        expect(JSON.stringify(handoffs)).not.toMatch(/ott-1|google-jwt/u);

        // The app's own road when its intentic://auth link never arrives: the newest row's id, still unspent.
        await expect(call(desktopRoutes.pending, { verifier }, app)).resolves.toEqual({ handoff });
        await expect(call(desktopRoutes.redeem, { handoff, verifier: `wrong-${verifier}` }, app)).rejects.toMatchObject({ code: `NOT_FOUND` });
        await expect(call(desktopRoutes.redeem, { handoff, verifier }, app)).resolves.toEqual({ ott: `ott-1`, ...(idToken && { idToken }) });
        await expect(call(desktopRoutes.redeem, { handoff, verifier }, app)).rejects.toMatchObject({ code: `NOT_FOUND` });
    });

    it(`refuses an expired hand-off, and finds none`, async () => {
        const { handoffs, browser, app } = world();
        const { handoff } = await call(desktopRoutes.handoff, { challenge }, browser);
        Object.assign(handoffs[0] ?? {}, { expiresAt: new Date(Date.now() - 1) });
        await expect(call(desktopRoutes.pending, { verifier }, app)).resolves.toEqual({});
        await expect(call(desktopRoutes.redeem, { handoff, verifier }, app)).rejects.toMatchObject({ code: `NOT_FOUND` });
    });

    it(`mints and hands back nothing without a session`, async () => {
        const { app, handoffs } = world();
        await expect(call(desktopRoutes.handoff, { challenge }, app)).rejects.toMatchObject({ code: `UNAUTHORIZED` });
        await expect(call(desktopRoutes.googleIdToken, {}, app)).rejects.toMatchObject({ code: `UNAUTHORIZED` });
        expect(handoffs).toEqual([]);
    });
});

it(`hands back the Google token on file, and nothing rather than a failure when there is none`, async () => {
    const { accounts, api, browser } = world();
    api.getAccessToken.mockResolvedValueOnce({ accessToken: `at`, idToken: `google-jwt` });
    await expect(call(desktopRoutes.googleIdToken, {}, browser)).resolves.toEqual({ idToken: `google-jwt` });
    expect(api.getAccessToken).toHaveBeenCalledWith({ body: { accountId: `acct-google` }, headers });

    api.getAccessToken.mockRejectedValueOnce(new Error(`no refresh token`));
    await expect(call(desktopRoutes.googleIdToken, {}, browser)).resolves.toEqual({});
    accounts.length = 0;
    await expect(call(desktopRoutes.googleIdToken, {}, browser)).resolves.toEqual({});
});
