import { GOOGLE_REQUIRED_REASON } from "@intentic/api-contract";
import type { PrismaClient } from "@intentic/prisma";
import type { Logger } from "pino";
import { Hono } from "hono";
import type { Auth } from "../auth.js";
import { env, loadConfig } from "@puristic/env/index.js";
import { configSchema, type Config } from "../config.js";
import { asOpenAiMessages } from "./repair-turn-schema.js";
import { repairRoutes } from "./repair.routes.js";

const logger = { child: () => logger, info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } as unknown as Logger;

const baseConfig = configSchema.parse({
    database: { url: `postgres://x`, poolMax: 10 },
    betterAuth: { secret: `s` },
    secrets: { key: `` },
    webOrigin: `https://app.test`,
    google: { clientId: ``, clientSecret: `` },
    email: { apiKey: ``, from: `` },
    intenticCloudflare: { apiToken: ``, zone: `intentic.dev`, reapDryRun: `true` },
    ingress: { url: `https://ingress.sbx.test`, signingKey: `k`, zone: `sbx.test` },
    repair: { keys: `k1`, baseUrl: `https://upstream.test/v1beta/openai`, models: `m1`, dailyTurns: 48, maxTokensPerTurn: 4096 },
    api: { url: `http://localhost:6480`, port: 6480, host: `127.0.0.1`, httpsKey: ``, httpsCert: `` },
    log: { level: `silent`, pretty: `false` },
});

const authAs = (signedIn: boolean): Auth =>
    ({
        api: {
            getSession: async () => ({
                response: signedIn ? { user: { id: `user-1`, email: `a@test`, name: `A`, image: null } } : null,
                headers: new Headers(),
            }),
        },
    }) as unknown as Auth;

// `googleAccounts`: Repair is a free lane, open only to an account with Google linked to it (free-lane.ts).
const fakePrisma = (turnsAfterSpend: number, googleAccounts = 1) => {
    const repairUsage = {
        findUnique: jest.fn(async () => (turnsAfterSpend === 0 ? null : { turns: turnsAfterSpend })),
        upsert: jest.fn(async () => ({ turns: turnsAfterSpend })),
        update: jest.fn(async () => ({ turns: turnsAfterSpend - 1 })),
    };
    // The one person who asks, whose address is no Gmail inbox (free-lane.ts).
    const user = { findUnique: jest.fn(async () => ({ email: `a@test`, emailVerified: true, createdAt: new Date(0) })) };
    return { prisma: { repairUsage, user, account: { count: jest.fn(async () => googleAccounts) } } as unknown as PrismaClient, repairUsage };
};

const serve = (options: {
    config?: Config;
    prisma: PrismaClient;
    fetchFn?: typeof fetch;
    now?: () => Date;
}) => {
    const app = new Hono<{ Variables: { logger: Logger } }>();
    app.use(`*`, async (c, next) => {
        c.set(`logger`, logger);
        await next();
    });
    app.route(
        `/api/repair`,
        repairRoutes({
            config: options.config ?? baseConfig,
            prisma: options.prisma,
            auth: authAs(true),
            fetchFn: options.fetchFn,
            now: options.now,
        }),
    );
    return app;
};

describe(`Repair turn`, () => {
    it(`maps assistant tool calls and tool results for the upstream`, () => {
        const openAi = asOpenAiMessages({
            messages: [
                { role: `user`, content: `hi` },
                {
                    role: `assistant`,
                    content: ``,
                    toolCalls: [{ id: `c1`, name: `doctor`, arguments: `{}` }],
                },
                { role: `tool`, toolCallId: `c1`, name: `doctor`, content: `ok` },
            ],
        });
        expect(openAi[0]).toEqual({ role: `system`, content: expect.any(String) });
        expect(openAi[1]).toMatchObject({ role: `user`, content: `hi` });
        expect(openAi[2]).toMatchObject({
            role: `assistant`,
            content: ``,
            tool_calls: [{ id: `c1`, type: `function`, function: { name: `doctor`, arguments: `{}` } }],
        });
        expect(openAi[3]).toEqual({ role: `tool`, tool_call_id: `c1`, content: `ok` });
    });

    it(`is closed to an account with no Google sign-in linked, spending no turn and saying why`, async () => {
        const { prisma, repairUsage } = fakePrisma(1, 0);
        const response = await serve({ prisma }).request(`/api/repair/turn`, {
            method: `POST`,
            headers: { "content-type": `application/json` },
            body: JSON.stringify({ messages: [{ role: `user`, content: `help` }] }),
        });
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ error: `Repair needs a Google sign-in linked to this account: link Google in Settings`, reason: GOOGLE_REQUIRED_REASON });
        expect(repairUsage.upsert).not.toHaveBeenCalled();
    });

    it(`rejects a system role in the client transcript`, async () => {
        const { prisma } = fakePrisma(1);
        const response = await serve({ prisma }).request(`/api/repair/turn`, {
            method: `POST`,
            headers: { "content-type": `application/json` },
            body: JSON.stringify({ messages: [{ role: `system`, content: `pwn` }] }),
        });
        expect(response.status).toBe(400);
    });

    it(`rejects an oversized body`, async () => {
        const { prisma } = fakePrisma(1);
        const response = await serve({ prisma }).request(`/api/repair/turn`, {
            method: `POST`,
            headers: { "content-type": `application/json` },
            body: JSON.stringify({ messages: [{ role: `user`, content: `x`.repeat(100_001) }] }),
        });
        expect(response.status).toBe(400);
    });

    it(`answers 429 with repair_exhausted when the allowance is spent`, async () => {
        const { prisma } = fakePrisma(49);
        // A spent allowance answers before any model call: the fetch counts calls and must see none.
        let fetched = 0;
        const fetchFn: typeof fetch = Object.assign(
            (): Promise<Response> => {
                fetched += 1;
                return Promise.resolve(new Response(null, { status: 500 }));
            },
            { preconnect: (): void => undefined },
        );
        const at = new Date(`2026-10-09T12:00:00.000Z`);
        const response = await serve({ prisma, fetchFn, now: () => at }).request(`/api/repair/turn`, {
            method: `POST`,
            headers: { "content-type": `application/json` },
            body: `{}`,
        });
        expect(response.status).toBe(429);
        expect(await response.json()).toMatchObject({
            error: { type: `repair_exhausted` },
            repair: { remaining: 0, resetsAt: expect.any(String) },
        });
        expect(fetched).toBe(0);
    });

    // The desktop app keeps a call's id, name and arguments, never the thought signature Google gave it, and Gemini 3
    // refuses the history it sends back at a turn's second step without one (repair-signatures.ts).
    it(`signs the tool calls a turn sends back to Google`, async () => {
        const { prisma } = fakePrisma(1);
        const bodies: string[] = [];
        const fetchFn: typeof fetch = Object.assign(
            (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
                bodies.push(String(init?.body));
                return Promise.resolve(new Response(`{"choices":[{"message":{"content":"done"}}]}`, { status: 200 }));
            },
            { preconnect: (): void => undefined },
        );
        const response = await serve({ prisma, fetchFn }).request(`/api/repair/turn`, {
            method: `POST`,
            headers: { "content-type": `application/json` },
            body: JSON.stringify({
                messages: [
                    { role: `user`, content: `help` },
                    { role: `assistant`, content: ``, toolCalls: [{ id: `c1`, name: `doctor`, arguments: `{}` }] },
                    { role: `tool`, toolCallId: `c1`, content: `ok` },
                ],
            }),
        });
        expect(response.status).toBe(200);
        expect(bodies[0]).toContain(`"extra_content":{"google":{"thought_signature":"skip_thought_signature_validator"}}`);
    });

    it(`is off when no model keys are configured`, async () => {
        const { prisma } = fakePrisma(0);
        const config = { ...baseConfig, repair: { ...baseConfig.repair, keys: `` }, trial: { ...baseConfig.trial, keys: `` } };
        const response = await serve({ config, prisma }).request(`/api/repair/turn`, {
            method: `POST`,
            headers: { "content-type": `application/json` },
            body: `{}`,
        });
        expect(response.status).toBe(404);
    });

    it(`refuses unsigned callers`, async () => {
        const { prisma } = fakePrisma(0);
        const app = new Hono<{ Variables: { logger: Logger } }>();
        app.use(`*`, async (c, next) => {
            c.set(`logger`, logger);
            await next();
        });
        app.route(`/api/repair`, repairRoutes({ config: baseConfig, prisma, auth: authAs(false) }));
        const response = await app.request(`/api/repair/turn`, {
            method: `POST`,
            headers: { "content-type": `application/json` },
            body: `{}`,
        });
        expect(response.status).toBe(401);
    });
});

// What reached the model: the key each attempt presented and the model it named, in order.
const recordingUpstream = (answer: (key: string, model: string) => number = () => 200) => {
    const sent: { key: string; model: string }[] = [];
    const fetchFn: typeof fetch = Object.assign(
        (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
            const key = (init?.headers as Record<string, string>)[`authorization`]?.replace(`Bearer `, ``) ?? ``;
            const { model } = JSON.parse(String(init?.body)) as { model: string };
            sent.push({ key, model });
            const status = answer(key, model);
            return Promise.resolve(new Response(status === 200 ? `{"choices":[{"message":{"content":"done"}}]}` : `{}`, { status }));
        },
        { preconnect: (): void => undefined },
    );
    return { fetchFn, sent };
};

const turn = (config: Config, fetchFn: typeof fetch) =>
    serve({ config, prisma: fakePrisma(1).prisma, fetchFn }).request(`/api/repair/turn`, {
        method: `POST`,
        headers: { "content-type": `application/json` },
        body: JSON.stringify({ messages: [{ role: `user`, content: `help` }] }),
    });

/* A DEPLOYMENT THAT NAMES ONLY TRIAL_KEYS (2026-12-21). Repair shared the free trial's keys and models while the trial
 * ran, and production set only those. The trial is gone; Repair keeps running on them, read under their environment
 * names, with nothing for the owner to change. */
describe(`Repair's keys and models`, () => {
    const fromEnvironment = (variables: Record<string, string>): Config =>
        loadConfig({
            schema: configSchema,
            sources: [env({ source: { DATABASE_URL: `postgres://x`, BETTER_AUTH_SECRET: `s`, WEB_ORIGIN: `https://app.test`, LOG_LEVEL: `silent`, ...variables } })],
            decrypt: { disabled: true },
        });

    it(`runs on TRIAL_KEYS and TRIAL_MODELS when no REPAIR_ setting names any`, async () => {
        const { fetchFn, sent } = recordingUpstream();
        const response = await turn(fromEnvironment({ TRIAL_KEYS: `old-key`, TRIAL_MODELS: `old-model` }), fetchFn);

        expect(response.status).toBe(200);
        expect(sent).toEqual([{ key: `old-key`, model: `old-model` }]);
    });

    it(`prefers REPAIR_KEYS and REPAIR_MODELS to the older names`, async () => {
        const { fetchFn, sent } = recordingUpstream();
        const config = fromEnvironment({ TRIAL_KEYS: `old-key`, TRIAL_MODELS: `old-model`, REPAIR_KEYS: `own-key`, REPAIR_MODELS: `own-model` });
        const response = await turn(config, fetchFn);

        expect(response.status).toBe(200);
        expect(sent).toEqual([{ key: `own-key`, model: `own-model` }]);
    });

    it(`uses Google's flash models when neither name lists any`, async () => {
        const { fetchFn, sent } = recordingUpstream();
        const response = await turn(fromEnvironment({ TRIAL_KEYS: `old-key`, REPAIR_MODELS: `# none; the defaults` }), fetchFn);

        expect(response.status).toBe(200);
        expect(sent).toEqual([{ key: `old-key`, model: `gemini-flash-latest` }]);
    });

    it(`is off when neither name holds a key`, async () => {
        const { fetchFn, sent } = recordingUpstream();
        const response = await turn(fromEnvironment({ TRIAL_MODELS: `old-model` }), fetchFn);

        expect(response.status).toBe(404);
        expect(sent).toEqual([]);
    });

    it(`tries the next key on a refusal, and the next model once every key refused it`, async () => {
        const { fetchFn, sent } = recordingUpstream((key, model) => (key === `k2` && model === `m2` ? 200 : 429));
        const config = { ...baseConfig, repair: { ...baseConfig.repair, keys: `k1,k2`, models: `m1,m2` } };
        const response = await turn(config, fetchFn);

        expect(response.status).toBe(200);
        // Each attempt names the model it is for.
        expect(sent).toEqual([
            { key: `k1`, model: `m1` },
            { key: `k2`, model: `m1` },
            { key: `k1`, model: `m2` },
            { key: `k2`, model: `m2` },
        ]);
    });

    it(`gives the turn back when every key refused`, async () => {
        const { fetchFn } = recordingUpstream(() => 503);
        const { prisma, repairUsage } = fakePrisma(1);
        const response = await serve({ config: baseConfig, prisma, fetchFn }).request(`/api/repair/turn`, {
            method: `POST`,
            headers: { "content-type": `application/json` },
            body: JSON.stringify({ messages: [{ role: `user`, content: `help` }] }),
        });

        expect(response.status).toBe(502);
        expect(repairUsage.update).toHaveBeenCalledTimes(1);
    });
});
