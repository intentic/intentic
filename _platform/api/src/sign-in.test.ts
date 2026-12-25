import { mintIdentityAssertion, verifyIdentityAssertion } from "@intentic/sandbox-contract/identity-assertion";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { pino } from "pino";
import { z } from "zod";
import { emailCodes } from "./auth.js";
import { configSchema, type Config } from "./config.js";
import { memoryAllowances } from "./testing.js";
import {
    emailSignInEnabled,
    identityKeyOf,
    identitySigningKeyOf,
    SEND_CODE_PATH,
    signInMethodsOf,
    signInOptionsOf,
} from "./sign-in.js";

const logger = pino({ level: `silent` });

const configWith = (over: { email?: { apiKey: string; from: string }; signIn?: object; secret?: string } = {}): Config =>
    configSchema.parse({
        database: { url: `postgres://x` },
        betterAuth: { secret: over.secret ?? `s` },
        webOrigin: `https://app.test`,
        google: { clientId: `cid`, clientSecret: `cs` },
        email: over.email ?? { apiKey: `re_key`, from: `intentic <hi@intentic.test>` },
        signIn: over.signIn ?? { email: `true` },
        hosted: { canaryEmail: `canary@intentic.test` },
        log: { level: `silent`, pretty: `false` },
    });

describe(`email sign-in`, () => {
    it(`is offered wherever a code can be mailed, and in development where the log shows it; never in production without mail`, () => {
        expect(emailSignInEnabled(configWith(), { NODE_ENV: `production` })).toBe(true);
        expect(emailSignInEnabled(configWith({ email: { apiKey: ``, from: `` } }), { NODE_ENV: `production` })).toBe(false);
        expect(emailSignInEnabled(configWith({ email: { apiKey: ``, from: `` } }), { NODE_ENV: `development` })).toBe(true);
        expect(emailSignInEnabled(configWith({ signIn: { email: `false` } }), { NODE_ENV: `production` })).toBe(false);
        expect(signInOptionsOf(configWith())).toEqual({ google: true, email: true });
    });

    it(`names Google for an account with a Google account linked, and email wherever codes are mailed`, () => {
        expect(signInMethodsOf(true, configWith())).toEqual([`google`, `email`]);
        expect(signInMethodsOf(false, configWith())).toEqual([`email`]);
        expect(signInMethodsOf(true, configWith({ signIn: { email: `false` } }))).toEqual([`google`]);
    });

    // Production ran without IDENTITY_SIGNING_KEY (2026-10-26) and turned every invited email member away for good.
    it(`signs with a key derived from the session secret when none is configured: stable, and its own per secret`, () => {
        const derived = identitySigningKeyOf(configWith());
        const claim = { sandboxId: `0123456789ab`, email: `ada@example.org`, method: `email` as const, issuedAtMs: Date.now() };
        expect(verifyIdentityAssertion(identityKeyOf(configWith()), mintIdentityAssertion(derived, claim), Date.now())).toMatchObject({
            email: `ada@example.org`,
        });
        expect(identitySigningKeyOf(configWith())).toBe(derived);
        const other = configWith({ secret: `another` });
        expect(identitySigningKeyOf(other)).not.toBe(derived);
        expect(identityKeyOf(other)).not.toBe(identityKeyOf(configWith()));
    });
});

// The per-address allowance against a real Better Auth (its emailOTP plugin as auth.ts mounts it, on the memory
// adapter): Better Auth's send endpoint stores a new code before it asks for the mail, so the allowance is decided ahead
// of it. A send refused for the allowance must answer like a sent one, mail nothing, and leave the mailed code working.

const ORIGIN = `http://localhost:6480`;
const BASE = `${ORIGIN}/api/auth`;

// What Resend is asked to send, read back off the request the platform made.
const GateMailSchema = z.object({ to: z.string(), html: z.string() });
const mailed: Array<z.infer<typeof GateMailSchema>> = [];
// The code a mail carried, read off its confirm link.
const codeIn = (mail: z.infer<typeof GateMailSchema> | undefined): string => /code=(\d{6})/u.exec(mail?.html ?? ``)?.[1] ?? `none`;

const testAuth = (config = configWith()) => {
    const allowances = memoryAllowances();
    const auth = betterAuth({
        secret: `test-secret-of-at-least-thirty-two-characters`,
        baseURL: ORIGIN,
        basePath: `/api/auth`,
        database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
        emailAndPassword: { enabled: false },
        plugins: [...emailCodes(config, allowances, logger)],
    });
    const call = async (path: string, body: unknown): Promise<{ status: number; body: unknown }> => {
        const response = await auth.handler(
            new Request(`${BASE}${path}`, { method: `POST`, headers: { origin: ORIGIN, "content-type": `application/json` }, body: JSON.stringify(body) }),
        );
        const text = await response.text();
        return { status: response.status, body: text === `` ? null : JSON.parse(text) };
    };
    const send = (email: string, returnTo?: string) =>
        call(returnTo === undefined ? SEND_CODE_PATH : `${SEND_CODE_PATH}?${new URLSearchParams({ returnTo })}`, { email, type: `sign-in` });
    const signIn = (email: string, otp: string) => call(`/sign-in/email-otp`, { email, otp });
    return { send, signIn };
};

describe(`the per-address gate, ahead of Better Auth`, () => {
    beforeEach(() => {
        clock = Date.now();
        mailed.length = 0;
        jest.spyOn(globalThis, `fetch`).mockImplementation(
            Object.assign(
                async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> => {
                    mailed.push(GateMailSchema.parse(JSON.parse(String(init?.body))));
                    return new Response(`{}`, { status: 200 });
                },
                { preconnect: globalThis.fetch.preconnect },
            ),
        );
    });
    afterEach(() => {
        jest.restoreAllMocks();
        jest.setSystemTime();
    });

    // Time passing, for the allowance's windows and for which of two codes is the newer (Better Auth keeps both rows and
    // reads the latest, so two minted in the same millisecond would tie).
    let clock = Date.now();
    const later = (ms: number): void => {
        clock += ms;
        jest.setSystemTime(new Date(clock));
    };

    it(`leaves the mailed code working when a second send inside the minute is refused, and answers it alike`, async () => {
        const platform = testAuth();
        expect(await platform.send(`ada@example.org`)).toEqual({ status: 200, body: { success: true } });
        const first = codeIn(mailed[0]);
        // Still inside the minute, and late enough that a code minted now would be the newer one Better Auth reads.
        later(30_000);

        expect(await platform.send(`Ada@Example.org`)).toEqual({ status: 200, body: { success: true } });

        expect(mailed.map((mail) => mail.to)).toEqual([`ada@example.org`]);
        expect((await platform.signIn(`ada@example.org`, first)).status).toBe(200);
    });

    it(`changes nothing for an address past its hour's allowance, and still answers success`, async () => {
        const platform = testAuth();
        await platform.send(`ada@example.org`);
        for (let sent = 1; sent < 5; sent++) {
            later(61_000);
            await platform.send(`ada@example.org`);
        }
        const last = codeIn(mailed.at(-1));
        expect(mailed).toHaveLength(5);
        later(61_000);

        expect(await platform.send(`ada@example.org`)).toEqual({ status: 200, body: { success: true } });

        expect(mailed).toHaveLength(5);
        expect((await platform.signIn(`ada@example.org`, last)).status).toBe(200);
    });

    it(`mails a fresh code once the minute has passed, and that one replaces the last`, async () => {
        const platform = testAuth();
        await platform.send(`ada@example.org`);
        const first = codeIn(mailed[0]);
        later(61_000);

        expect(await platform.send(`ada@example.org`)).toEqual({ status: 200, body: { success: true } });

        expect(mailed.map((mail) => mail.to)).toEqual([`ada@example.org`, `ada@example.org`]);
        const second = codeIn(mailed[1]);
        expect(second).toMatch(/^\d{6}$/u);
        // Two fresh codes can only collide one time in a million; this run says which of them signs in.
        if (second !== first) {
            expect((await platform.signIn(`ada@example.org`, first)).status).toBe(400);
        }
        expect((await platform.signIn(`ada@example.org`, second)).status).toBe(200);
    });

    it(`mints and mails nothing for the canary's address, and answers it like any other`, async () => {
        const platform = testAuth();

        expect(await platform.send(`Canary@Intentic.test`)).toEqual({ status: 200, body: { success: true } });

        expect(mailed).toEqual([]);
        // Nothing was minted, so no six digits sign in as it.
        expect((await platform.signIn(`canary@intentic.test`, `000000`)).status).toBe(400);
    });

    // The store reviewer's account (review-code.ts): the same code every time, with no inbox and no minute to wait.
    describe(`with a review account`, () => {
        const reviewed = configWith({ signIn: { email: `true`, reviewEmail: `review@intentic.test`, reviewCode: `048213` } });

        it(`signs in with the standing code each time one is asked for, and mails nothing`, async () => {
            const platform = testAuth(reviewed);
            for (let visit = 0; visit < 3; visit++) {
                expect(await platform.send(`Review@Intentic.test`)).toEqual({ status: 200, body: { success: true } });
                expect((await platform.signIn(`review@intentic.test`, `048213`)).status).toBe(200);
                later(1_000);
            }
            expect(mailed).toEqual([]);
        });

        it(`opens nothing before a code is asked for, nor any other account`, async () => {
            const platform = testAuth(reviewed);
            expect((await platform.signIn(`review@intentic.test`, `048213`)).status).toBe(400);
            await platform.send(`ada@example.org`);
            // One run in a million mints ada the same six digits.
            if (codeIn(mailed[0]) !== `048213`) {
                expect((await platform.signIn(`ada@example.org`, `048213`)).status).toBe(400);
            }
        });

        // What bounds guessing at a code that never changes: five tries kill the one asked for, ten may be asked for an hour.
        it(`stops after five wrong tries a code and ten codes an hour`, async () => {
            const platform = testAuth(reviewed);
            for (let asked = 0; asked < 10; asked++) {
                await platform.send(`review@intentic.test`);
                for (let guess = 0; guess < 5; guess++) {
                    expect((await platform.signIn(`review@intentic.test`, `999999`)).status).toBe(400);
                }
                expect((await platform.signIn(`review@intentic.test`, `048213`)).status).not.toBe(200);
                later(61_000);
            }
            await platform.send(`review@intentic.test`);
            expect((await platform.signIn(`review@intentic.test`, `048213`)).status).not.toBe(200);
            later(60 * 60_000);
            await platform.send(`review@intentic.test`);
            expect((await platform.signIn(`review@intentic.test`, `048213`)).status).toBe(200);
        });
    });

    // What the editor's send names on its query is where a followed link lands (an invite, a desktop app's sign-in), and
    // the mail is never the place a foreign destination is written.
    it.each([
        [`/desktop-auth?state=nonce&challenge=chal`, `&amp;returnTo=%2Fdesktop-auth%3Fstate%3Dnonce%26challenge%3Dchal`],
        [`https://evil.example/invite/tok-1`, ``],
        [`//evil.example`, ``],
        [`/\\evil.example`, ``],
        [`/\t/evil.example`, ``],
        [`javascript:alert(1)`, ``],
    ])(`mails a link that carries on to %j only on this editor`, async (returnTo, carried) => {
        await testAuth().send(`ada+test@example.org`, returnTo);
        expect(mailed[0]?.html).toContain(
            `https://app.test/login/confirm?email=ada%2Btest%40example.org&amp;code=${codeIn(mailed[0])}${carried}"`,
        );
    });

    // Better Auth only logs a sender that threw: the form said a code was on its way, and so did the press after it,
    // which had no allowance left to send one.
    it(`says the mail did not go out, and lets the next press send one at once`, async () => {
        const platform = testAuth();
        jest.mocked(globalThis.fetch).mockImplementationOnce(
            Object.assign(async () => new Response(`{"message":"down"}`, { status: 500 }), { preconnect: globalThis.fetch.preconnect }),
        );

        const refused = await platform.send(`ada@example.org`);
        expect(refused).toEqual({ status: 502, body: expect.objectContaining({ code: `CODE_NOT_MAILED` }) });
        expect(mailed).toHaveLength(0);

        later(1000);
        expect(await platform.send(`ada@example.org`)).toEqual({ status: 200, body: { success: true } });
        expect((await platform.signIn(`ada@example.org`, codeIn(mailed[0]))).status).toBe(200);
    });

    it(`takes no allowance for a send the endpoint refuses`, async () => {
        const platform = testAuth();

        // The endpoint refuses an address with a space before it; the gate, which trims, must not have counted it as ada's.
        expect((await platform.send(` ada@example.org`)).status).toBe(400);
        expect((await platform.send(`ada@example.org`)).status).toBe(200);

        expect(mailed.map((mail) => mail.to)).toEqual([`ada@example.org`]);
    });
});
