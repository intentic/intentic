import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { acmeChallengeHolds, CloudflareTokenError, listZoneNames, reapOrphanDnsRecords } from "./cloudflare.js";

// The two things this platform still asks Cloudflare for: the zone list, and the DNS behind the loopback cert.

// Canned Cloudflare success envelope.
const ok = (result: unknown) => Response.json({ success: true, errors: [], result });

// Routes the stubbed fetch by method + URL substring, recording the calls.
const stubFetch = (routes: { match: (method: string, url: string) => boolean; respond: () => Response }[]) => {
    const calls: { method: string; url: string }[] = [];
    stubGlobal(`fetch`, (url: string, init?: RequestInit): Promise<Response> => {
        const method = init?.method ?? `GET`;
        calls.push({ method, url });
        const route = routes.find((candidate) => candidate.match(method, url));
        if (!route) {
            throw new Error(`unexpected fetch: ${method} ${url}`);
        }
        return Promise.resolve(route.respond());
    });
    return calls;
};

afterEach(() => {
    unstubAllGlobals();
});

it(`says a refused token apart from any other Cloudflare error`, async () => {
    stubFetch([{ match: () => true, respond: () => new Response(``, { status: 403 }) }]);
    await expect(listZoneNames(`bad`)).rejects.toBeInstanceOf(CloudflareTokenError);
    unstubAllGlobals();
    stubFetch([
        {
            match: () => true,
            respond: () => Response.json({ success: false, errors: [{ code: 9109, message: `nope` }], result: null }, { status: 400 }),
        },
    ]);
    await expect(listZoneNames(`token`)).rejects.toThrow(`9109 nope`);
});

it.each([
    { held: `digest`, name: `the challenge value`, holds: true },
    { held: `"digest"`, name: `the value in the quotes Cloudflare may add`, holds: true },
    { held: `previous-order`, name: `a stale value`, holds: false },
])(`reads a challenge record holding $name`, async ({ held, holds }) => {
    const calls = stubFetch([
        { match: (_, url) => url.includes(`/zones?name=`), respond: () => ok([{ id: `zone-1` }]) },
        {
            match: (method, url) => method === `GET` && url.includes(`/zones/zone-1/dns_records?type=TXT`),
            respond: () => ok([{ content: `other` }, { content: held }]),
        },
    ]);
    await expect(acmeChallengeHolds(`token`, `example.com`, `_acme-challenge.sbx.example.com`, `digest`)).resolves.toBe(holds);
    expect(calls.at(-1)?.url).toContain(`name=_acme-challenge.sbx.example.com`);
});

describe(`reapOrphanDnsRecords`, () => {
    const tunnel = (digit: string): string => `${`11111111-1111-4111-8111-111111111111`.replaceAll(`1`, digit)}.cfargotunnel.com`;
    // A churned zone: aaaa is live, bbbb and cccc are deleted. The two tunnel CNAMEs matter most: same shape, opposite in
    // meaning. The hand-made one carries no sandbox id, so it cannot be attributed either way.
    const records = [
        { id: `r-tunnel-a`, type: `CNAME`, name: `sandbox-aaaaaaaaaaaa.example.com`, content: tunnel(`1`) },
        { id: `r-tunnel-b`, type: `CNAME`, name: `p0rt5l0t4bcd-bbbbbbbbbbbb.example.com`, content: tunnel(`2`) },
        { id: `r-hand-made`, type: `CNAME`, name: `staging.example.com`, content: tunnel(`3`) },
        { id: `r-wildcard`, type: `A`, name: `*.local.example.com`, content: `127.0.0.1` },
        { id: `r-local-live`, type: `A`, name: `aaaaaaaaaaaa.local.example.com`, content: `127.0.0.1` },
        { id: `r-local-old`, type: `A`, name: `local-cccccccccccc.example.com`, content: `127.0.0.1` },
        { id: `r-acme-live`, type: `TXT`, name: `_acme-challenge.aaaaaaaaaaaa.local.example.com`, content: `order-in-flight` },
        { id: `r-acme-gone`, type: `TXT`, name: `_acme-challenge.cccccccccccc.local.example.com`, content: `stale-order` },
        { id: `r-acme-old`, type: `TXT`, name: `_acme-challenge.local-cccccccccccc.example.com`, content: `stale-order` },
        { id: `r-apex`, type: `A`, name: `example.com`, content: `203.0.113.7` },
        { id: `r-mail`, type: `MX`, name: `example.com`, content: `mail.example.com` },
    ];

    // One pass over the zone; answers what it reported and which records it deleted.
    const reap = async (over: { deleted?: readonly string[]; dryRun?: boolean; perPass?: number } = {}) => {
        const { deleted = [`bbbbbbbbbbbb`, `cccccccccccc`], ...options } = over;
        const calls = stubFetch([
            { match: (method, url) => method === `GET` && url.includes(`/zones?name=`), respond: () => ok([{ id: `z1` }]) },
            { match: (method, url) => method === `GET` && url.includes(`/dns_records?per_page=`), respond: () => ok(records) },
            { match: (method) => method === `DELETE`, respond: () => ok({}) },
        ]);
        const result = await reapOrphanDnsRecords({
            apiToken: `api`,
            zone: `example.com`,
            liveSandboxIds: new Set([`aaaaaaaaaaaa`]),
            deletedAmong: async (ids) => new Set(ids.filter((id) => deleted.includes(id))),
            dryRun: false,
            log: () => {},
            onError: () => {},
            ...options,
        });
        return { result, deletes: calls.filter((call) => call.method === `DELETE`).map((call) => call.url.split(`/dns_records/`)[1]) };
    };

    it(`deletes a deleted sandbox's records and what the wildcard replaced, never a live sandbox's or one it cannot attribute`, async () => {
        const { result, deletes } = await reap();
        expect(deletes.toSorted()).toEqual([`r-acme-gone`, `r-acme-old`, `r-local-live`, `r-local-old`, `r-tunnel-b`]);
        expect(result).toEqual({ total: 11, orphaned: 5, reaped: 5, failed: 0, deferred: 0, forgotten: 0 });
    });

    // A restore from an older backup has neither a row nor a deletion record for every sandbox made since: their
    // records are forgotten, not gone. The per-sandbox A records still go, since the wildcard answers the same names.
    it(`deletes tunnel and challenge records only on a deletion record, and counts the rest as forgotten`, async () => {
        const { result, deletes } = await reap({ deleted: [] });
        expect(deletes.toSorted()).toEqual([`r-local-live`, `r-local-old`]);
        expect(result).toMatchObject({ orphaned: 2, reaped: 2, forgotten: 3 });
    });

    it(`deletes no more than its cap in one pass, and nothing on a dry run`, async () => {
        const capped = await reap({ perPass: 3 });
        expect(capped.deletes).toHaveLength(3);
        expect(capped.result).toMatchObject({ orphaned: 5, reaped: 3, deferred: 2 });
        const dry = await reap({ dryRun: true });
        expect(dry.deletes).toEqual([]);
        expect(dry.result).toMatchObject({ orphaned: 5, reaped: 0 });
    });
});
