import { CONNECT_TOKEN_HEADER } from "@intentic/api-contract";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { call, ORPCError } from "@orpc/server";
import type { Config } from "../config.js";
import type { OrpcContext } from "../context.js";
import { memoryDb, memoryTable } from "../memory-db.testing.js";
import type { Http } from "./google-connect.js";
import { googleConnectHttpRoutes, googleConnectRoutes } from "./google-connect.routes.js";

// Connect Google: the secret stays here, the consent asks for a lasting grant bound to the editor's PKCE verifier, and
// a refusal reaches the sandbox as Google's own code so its CLI can say what the owner does about it.

const user = { id: `u1`, email: `owner@example.com`, name: `Owner`, image: null };
// SAFETY: these routes read only webOrigin and googleWorkspace off the config.
const config = {
    webOrigin: `https://app.example`,
    googleWorkspace: { clientId: `client-1.apps.googleusercontent.com`, clientSecret: `shh` },
} as Config;

const context = (overrides?: Partial<OrpcContext>): OrpcContext =>
    // SAFETY: these routes read only the config and the user off the context.
    ({ config, user, logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() }, headers: new Headers(), ...overrides }) as OrpcContext;

const CHALLENGE = `E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM`;
const VERIFIER = `dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk`;
const begin = { access: `write` as const, state: `state-0123456789abcdef`, codeChallenge: CHALLENGE, loginHint: `owner@example.com` };

const idToken = (claims: object): string => `h.${Buffer.from(JSON.stringify(claims)).toString(`base64url`)}.sig`;

const googleAnswers = (status: number, body: object) =>
    jest.fn<Http>().mockResolvedValue(new Response(JSON.stringify(body), { status }));

describe(`begin`, () => {
    it(`asks for a lasting grant on the card's scopes, bound to the editor's PKCE challenge`, async () => {
        const { url } = await call(googleConnectRoutes().begin, begin, { context: context() });
        const asked = new URL(url);
        expect(asked.origin + asked.pathname).toBe(`https://accounts.google.com/o/oauth2/v2/auth`);
        expect(Object.fromEntries(asked.searchParams)).toMatchObject({
            client_id: `client-1.apps.googleusercontent.com`,
            redirect_uri: `https://app.example/oauth/google.html`,
            access_type: `offline`,
            prompt: `consent`,
            code_challenge: CHALLENGE,
            code_challenge_method: `S256`,
            state: begin.state,
            login_hint: `owner@example.com`,
        });
        expect(asked.searchParams.get(`scope`)?.split(` `)).toEqual(expect.arrayContaining([`openid`, `email`, `https://www.googleapis.com/auth/gmail.modify`]));
        const reading = await call(googleConnectRoutes().begin, { ...begin, access: `read` }, { context: context() });
        expect(new URL(reading.url).searchParams.get(`scope`)).not.toContain(`gmail.modify`);
        // The secret never rides a URL a browser holds.
        expect(url).not.toContain(`shh`);
    });

    it(`refuses without a session, and 404s on a platform with no client`, async () => {
        await expect(call(googleConnectRoutes().begin, begin, { context: context({ user: null }) })).rejects.toBeInstanceOf(ORPCError);
        const bare = context({ config: { ...config, googleWorkspace: { clientId: ``, clientSecret: `` } } });
        await expect(call(googleConnectRoutes().begin, begin, { context: bare })).rejects.toMatchObject({ code: `NOT_FOUND` });
    });
});

describe(`finish`, () => {
    it(`trades the code with the secret and the verifier, and answers the grant with the address it was made as`, async () => {
        const http = googleAnswers(200, {
            access_token: `at`,
            refresh_token: `rt-1`,
            scope: `openid https://www.googleapis.com/auth/gmail.modify`,
            id_token: idToken({ email: `owner@example.com` }),
        });
        const grant = await call(googleConnectRoutes(http).finish, { code: `c-1`, codeVerifier: VERIFIER }, { context: context() });
        expect(grant).toEqual({ refreshToken: `rt-1`, email: `owner@example.com`, scopes: [`openid`, `https://www.googleapis.com/auth/gmail.modify`] });
        const form = new URLSearchParams(String(http.mock.calls[0]?.[1].body));
        expect(Object.fromEntries(form)).toMatchObject({
            grant_type: `authorization_code`,
            client_secret: `shh`,
            code: `c-1`,
            code_verifier: VERIFIER,
            redirect_uri: `https://app.example/oauth/google.html`,
        });
    });

    it(`says to connect again when Google answers without a refresh token or refuses the code`, async () => {
        const none = googleAnswers(200, { access_token: `at` });
        await expect(call(googleConnectRoutes(none).finish, { code: `c`, codeVerifier: VERIFIER }, { context: context() })).rejects.toMatchObject({
            code: `BAD_REQUEST`,
            message: expect.stringContaining(`connect again`),
        });
        const used = googleAnswers(400, { error: `invalid_grant`, error_description: `Bad Request` });
        await expect(call(googleConnectRoutes(used).finish, { code: `c`, codeVerifier: VERIFIER }, { context: context() })).rejects.toMatchObject({
            code: `BAD_REQUEST`,
            message: expect.stringContaining(`expired or was already used`),
        });
    });
});

describe(`POST /google-connect/access-token`, () => {
    const ask = async (http: Http, token: string | undefined) => {
        const { prisma } = memoryDb({ sandbox: memoryTable([{ id: `s1`, tokenDigest: sha256Hex(`tok`) }]) });
        const res = await googleConnectHttpRoutes({ config, prisma, http }).request(`/access-token`, {
            method: `POST`,
            headers: { "content-type": `application/json`, ...(token !== undefined && { [CONNECT_TOKEN_HEADER]: token }) },
            body: JSON.stringify({ refreshToken: `rt-1` }),
        });
        return { status: res.status, body: await res.json() };
    };

    it(`trades a known sandbox's refresh token for an hour of access`, async () => {
        const http = googleAnswers(200, { access_token: `at-1`, expires_in: 3599 });
        expect(await ask(http, `tok`)).toEqual({ status: 200, body: { accessToken: `at-1`, expiresIn: 3599 } });
        expect(new URLSearchParams(String(http.mock.calls[0]?.[1].body)).get(`client_secret`)).toBe(`shh`);
    });

    it(`relays Google's own refusal code, and asks it nothing for a sandbox it does not know`, async () => {
        const revoked = googleAnswers(400, { error: `invalid_grant`, error_description: `Token has been expired or revoked.` });
        expect(await ask(revoked, `tok`)).toEqual({ status: 400, body: { error: `invalid_grant` } });

        const http = googleAnswers(200, { access_token: `at` });
        expect((await ask(http, `another`)).status).toBe(404);
        expect((await ask(http, undefined)).status).toBe(400);
        expect(http).not.toHaveBeenCalled();
    });
});
