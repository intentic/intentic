import type { LookupAddress } from "node:dns";
import { createServer, type Server } from "node:http";
import { z } from "zod";
import { createGuardedGet, createPublicFetch, hostProblem, publicLookup, txtOf } from "./public.js";

const publicHost = async (): Promise<undefined> => undefined;

describe(`the public-host guard`, () => {
    const resolvesTo = (address: string): Promise<boolean> =>
        new Promise((resolve) => {
            publicLookup(async () => [{ address, family: address.includes(`:`) ? 6 : 4 }])(`example.com`, { all: true }, (error) =>
                resolve(error === null),
            );
        });

    it.each([`1.1.1.1`, `8.8.8.8`, `172.32.0.1`, `100.128.0.1`, `2606:4700::1111`, `::ffff:1.1.1.1`, `198.20.0.1`, `192.0.1.1`])(
        `lets a name that resolves to %s be connected to`,
        async (address) => {
            expect(await resolvesTo(address)).toBe(true);
        },
    );

    it.each([
        `127.0.0.1`,
        `10.1.2.3`,
        `172.16.0.1`,
        `192.168.1.1`,
        `169.254.169.254`,
        `100.64.0.1`,
        `0.0.0.0`,
        `224.0.0.1`,
        `::1`,
        `fd00::1`,
        `fe80::1`,
        `::ffff:127.0.0.1`,
        `64:ff9b::7f00:1`, // NAT64 of 127.0.0.1
        `64:ff9b:1::a00:1`,
        `febf::1`, // the far end of fe80::/10
        `fec0::1`, // site-local
        `198.18.0.1`,
        `198.19.255.255`, // benchmarking, 198.18.0.0/15
        `192.0.0.8`, // IETF protocol assignments
        `::ffff:a00:1`, // 10.0.0.1, mapped in hex
        `::127.0.0.1`, // IPv4-compatible
        `2002:7f00:1::1`, // 6to4 of 127.0.0.1
        `2001:0:4136:e378::1`, // Teredo
        `ff02::1`,
        `not an address`,
    ])(`refuses a name that resolves to %s, which is or reaches a private address`, async (address) => {
        expect(await resolvesTo(address)).toBe(false);
    });

    it(`refuses local names and private literals without looking anything up`, async () => {
        expect(await hostProblem(`localhost`)).toContain(`not a public host`);
        expect(await hostProblem(`printer.local`)).toContain(`not a public host`);
        expect(await hostProblem(`intranet`)).toContain(`not a public host`);
        expect(await hostProblem(`127.0.0.1:8080`)).toContain(`private address`);
        expect(await hostProblem(`1.1.1.1`)).toBeUndefined();
    });

    it(`reads https from a public host without following redirects, bounded`, async () => {
        const calls: { url: string; init: RequestInit | undefined }[] = [];
        const get = createGuardedGet({
            fetcher: async (url, init) => {
                calls.push({ url: String(url), init });
                return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": `application/vnd.ipld.car` } });
            },
            hostCheck: publicHost,
        });
        const answer = await get(`https://pds.example.com/xrpc/x`, { accept: `application/vnd.ipld.car`, limit: 10 });
        expect(answer).toEqual({ status: 200, contentType: `application/vnd.ipld.car`, bytes: new Uint8Array([1, 2, 3]) });
        expect(calls[0]?.init?.redirect).toBe(`error`);
        expect(new Headers(calls[0]?.init?.headers).get(`accept`)).toBe(`application/vnd.ipld.car`);
    });

    it(`refuses plain http, credentials, private hosts and an oversized body`, async () => {
        let fetched = 0;
        const get = createGuardedGet({
            fetcher: async () => {
                fetched++;
                return new Response(new Uint8Array(64));
            },
        });
        await expect(get(`http://example.com/`, { accept: `*/*`, limit: 10 })).rejects.toThrow(`only https`);
        await expect(get(`https://user:pass@example.com/`, { accept: `*/*`, limit: 10 })).rejects.toThrow(`credentials`);
        await expect(get(`https://192.168.0.10/.well-known/did.json`, { accept: `*/*`, limit: 10 })).rejects.toThrow(`private address`);
        await expect(get(`https://metadata.internal/`, { accept: `*/*`, limit: 10 })).rejects.toThrow(`not a public host`);
        expect(fetched).toBe(0);
        const open = createGuardedGet({ fetcher: async () => new Response(new Uint8Array(64)), hostCheck: publicHost });
        await expect(open(`https://example.com/`, { accept: `*/*`, limit: 10 })).rejects.toThrow(`size limit`);
    });

    it(`holds a second read of one host for the gap, and lets go of it when its reader stops`, async () => {
        const read: string[] = [];
        const get = createGuardedGet({
            fetcher: async (url) => {
                read.push(url);
                return new Response(``);
            },
            hostCheck: publicHost,
            gapMs: 60_000,
        });
        const request = { accept: `*/*`, limit: 10 };
        await get(`https://a.example.com/1`, request);
        const reader = new AbortController();
        const second = get(`https://a.example.com/2`, { ...request, signal: reader.signal });
        await get(`https://b.example.com/1`, request);
        reader.abort();
        await expect(second).rejects.toThrow();
        expect(read).toEqual([`https://a.example.com/1`, `https://b.example.com/1`]);
    });
});

describe(`the public-only transport`, () => {
    let server: Server;
    let port = 0;
    let served = 0;
    beforeAll(async () => {
        server = createServer((_request, response) => {
            served++;
            response.end(`inside`);
        });
        await new Promise<void>((resolve) => server.listen(0, `127.0.0.1`, resolve));
        port = z.object({ port: z.number() }).parse(server.address()).port;
    });
    afterAll(() => {
        server.close();
    });
    const resolvingTo = (address: string) => async (): Promise<LookupAddress[]> => [{ address, family: 4 }];

    it(`refuses at the connect a name that resolves to a private address, whatever the check before it answered`, async () => {
        // The guard's own check was told the name is public; the connection's lookup now answers 127.0.0.1 (rebinding).
        const get = createGuardedGet({ fetcher: createPublicFetch(resolvingTo(`127.0.0.1`)), hostCheck: async () => undefined, gapMs: 0 });
        const before = served;
        delete process.env[`S2S_PRIVATE_HOSTS`];
        await expect(createPublicFetch(resolvingTo(`127.0.0.1`))(`http://rebind.example.com:${port}/`, {})).rejects.toThrow(`not public`);
        await expect(get(`https://rebind.example.com:${port}/`, { accept: `*/*`, limit: 100 })).rejects.toThrow(`not public`);
        await expect(createPublicFetch()(`http://127.0.0.1:${port}/`, {})).rejects.toThrow(`private address`);
        expect(served).toBe(before);
    });

    it(`connects to what its lookup found public, and reads the answer`, async () => {
        // With the dev switch on (local tests), a local address is reached and read through the same transport.
        process.env[`S2S_PRIVATE_HOSTS`] = `1`;
        try {
            const response = await createPublicFetch(resolvingTo(`127.0.0.1`))(`http://local.example.com:${port}/`, { headers: { accept: `text/plain` } });
            expect({ status: response.status, body: await response.text() }).toEqual({ status: 200, body: `inside` });
        } finally {
            delete process.env[`S2S_PRIVATE_HOSTS`];
        }
    });

    it(`stops a name lookup with its signal, before anything is asked`, async () => {
        await expect(hostProblem(`example.com`, AbortSignal.abort())).rejects.toThrow();
        expect(await txtOf(`_atproto.example.com`, AbortSignal.abort())).toEqual({ kind: `failed`, error: `the lookup was stopped` });
    });
});
