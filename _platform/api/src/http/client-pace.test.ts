import type { PrismaClient } from "@intentic/prisma";
import type { Logger } from "pino";
import { createApp } from "../app.js";
import { configSchema } from "../config.js";
import { testIngressConfig } from "../testing.js";

/* ONE CALLER'S PACE on the app as it is mounted: a flood from one address is refused before any route, everybody else is
 * served meanwhile, and nobody is counted whom no proxy named. Mode: no database; /favicon.ico answers without one. */

const WEB = `https://app.test`;
const configWith = (api: object = {}) =>
    configSchema.parse({
        database: { url: `postgres://x` },
        betterAuth: { secret: `s` },
        webOrigin: WEB,
        ingress: { ...testIngressConfig, platformToken: `the-edge` },
        api: { url: `https://api.test`, ...api },
        log: { level: `silent`, pretty: `false` },
    });

const served = (api: object = {}) => {
    const warn = jest.fn();
    // SAFETY: the app logs through these five methods and nothing else.
    const logger: Logger = { child: () => logger, info: jest.fn(), warn, error: jest.fn(), debug: jest.fn() } as never;
    // SAFETY: no request here reaches the database.
    const { app } = createApp(configWith(api), {} as PrismaClient, logger);
    const get = (headers: Record<string, string>) => app.request(`/favicon.ico`, { headers });
    // How each of `count` requests sent at once was answered, by status.
    const flood = async (count: number, headers: (index: number) => Record<string, string>): Promise<Record<string, number>> => {
        const statuses = (await Promise.all(Array.from({ length: count }, (_, index) => get(headers(index))))).map((response) => response.status);
        return Object.fromEntries([...new Set(statuses)].map((status) => [status, statuses.filter((one) => one === status).length]));
    };
    return { get, flood, warn };
};

beforeEach(() => jest.useFakeTimers({ now: Date.parse(`2026-12-24T09:00:00Z`) }));
afterEach(() => jest.useRealTimers());

test(`a flood from one address is refused past a thousand, and everybody else is served`, async () => {
    const { get, flood, warn } = served();
    expect(await flood(3000, () => ({ "cf-connecting-ip": `203.0.113.9` }))).toEqual({ 200: 1000, 429: 2000 });
    expect((await get({ "cf-connecting-ip": `198.51.100.4` })).status).toBe(200);
    const refused = await get({ "cf-connecting-ip": `203.0.113.9` });
    expect(refused.status).toBe(429);
    expect(refused.headers.get(`retry-after`)).toBe(`1`);
    expect(refused.headers.get(`access-control-allow-origin`)).toBe(WEB);
    expect(await refused.json()).toMatchObject({ code: `TOO_MANY_REQUESTS`, status: 429 });
    // One line for the flood, and no address in it.
    expect(warn.mock.calls).toEqual([[{ refused: 1 }, expect.any(String)]]);
    jest.setSystemTime(Date.now() + 1000);
    expect(await flood(150, () => ({ "cf-connecting-ip": `203.0.113.9` }))).toEqual({ 200: 100, 429: 50 });
});

test(`an IPv6 caller is its /64, however many of its addresses it uses`, async () => {
    const { get, flood } = served();
    expect(await flood(1500, (index) => ({ "cf-connecting-ip": `2001:db8:1:2::${(index + 1).toString(16)}` }))).toEqual({ 200: 1000, 429: 500 });
    expect((await get({ "cf-connecting-ip": `2001:db8:1:3::1` })).status).toBe(200);
});

test(`the edge is let through by its token, and a made-up one is not`, async () => {
    const { get, flood } = served();
    await flood(1000, () => ({ "cf-connecting-ip": `203.0.113.9` }));
    expect((await get({ "cf-connecting-ip": `203.0.113.9`, authorization: `Bearer the-edge` })).status).toBe(200);
    expect((await get({ "cf-connecting-ip": `203.0.113.9`, authorization: `Bearer made-up` })).status).toBe(429);
});

test(`a platform with no proxy in front limits nobody, whatever a caller writes`, async () => {
    const named = served({ trustedIpHeader: `` });
    expect(await named.flood(1500, () => ({ "cf-connecting-ip": `203.0.113.9` }))).toEqual({ 200: 1500 });
    const unnamed = served();
    expect(await unnamed.flood(1500, () => ({}))).toEqual({ 200: 1500 });
});
