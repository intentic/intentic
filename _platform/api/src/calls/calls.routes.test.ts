import { createHmac } from "node:crypto";
import { CallRelaySchema } from "@intentic/api-contract/ingress";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { memoryDb, memoryTable } from "../memory-db.testing.js";
import { machineClient, memoryAllowances } from "../testing.js";
import { callsHttpRoutes } from "./calls.routes.js";
import type { CallsConfig, RelayFetch } from "./relay-passes.js";

// A relay's pass for a sandbox that shows its connect token: Cloudflare's, asked for with this platform's key, or one made
// here for a TURN server under a shared secret. A platform with neither says so with an empty list, not an error.

const NOW = new Date(`2026-12-27T12:00:00Z`);
const NONE: CallsConfig = { turnKeyId: ``, turnKeySecret: ``, turnUrls: ``, turnSecret: `` };
const DAY = 24 * 60 * 60;

const nobody: RelayFetch = async () => {
    throw new Error(`nobody to ask`);
};
const world = (calls: Partial<CallsConfig>, ask: RelayFetch = nobody) => {
    const { prisma } = memoryDb({ sandbox: memoryTable([{ id: `s1`, tokenDigest: sha256Hex(`tok-one`) }]) });
    return machineClient(`/calls`, callsHttpRoutes({ prisma, calls: { ...NONE, ...calls }, allowances: memoryAllowances(), fetch: ask, now: () => NOW }));
};

describe(`a relay's pass`, () => {
    it(`is an empty list where the platform has no relay, and nothing at all for a stranger`, async () => {
        const call = world({});
        expect(await call(`/relay`, `tok-one`, {})).toMatchObject({ status: 200, body: { iceServers: [] } });
        expect((await call(`/relay`, `tok-nobody`, {})).status).toBe(404);
        expect((await call(`/relay`, undefined, {})).status).toBe(404);
    });

    it(`is Cloudflare's, for a day, with the few addresses worth a browser's time`, async () => {
        const asked: { url: string; init: RequestInit }[] = [];
        const call = world({ turnKeyId: `key`, turnKeySecret: `secret` }, async (url, init) => {
            asked.push({ url, init });
            return Response.json(
                {
                    iceServers: [
                        { urls: [`stun:stun.cloudflare.com:3478`, `stun:stun.cloudflare.com:443`] },
                        {
                            urls: [
                                `turn:turn.cloudflare.com:3478?transport=udp`,
                                `turn:turn.cloudflare.com:3478?transport=tcp`,
                                `turns:turn.cloudflare.com:5349?transport=tcp`,
                                `turn:turn.cloudflare.com:443?transport=udp`,
                                `turn:turn.cloudflare.com:80?transport=tcp`,
                                `turns:turn.cloudflare.com:443?transport=tcp`,
                            ],
                            username: `u`,
                            credential: `c`,
                        },
                    ],
                },
                { status: 201 },
            );
        });
        const answer = await call(`/relay`, `tok-one`, {});
        expect(CallRelaySchema.parse(answer.body)).toEqual({
            iceServers: [
                { urls: [`stun:stun.cloudflare.com:3478`] },
                { urls: [`turn:turn.cloudflare.com:3478?transport=udp`, `turn:turn.cloudflare.com:80?transport=tcp`, `turns:turn.cloudflare.com:443?transport=tcp`], username: `u`, credential: `c` },
            ],
            until: NOW.getTime() + DAY * 1000,
        });
        expect(asked).toHaveLength(1);
        expect(asked[0]?.url).toBe(`https://rtc.live.cloudflare.com/v1/turn/keys/key/credentials/generate-ice-servers`);
        expect(asked[0]?.init.headers).toMatchObject({ authorization: `Bearer secret` });
        expect(JSON.parse(String(asked[0]?.init.body))).toEqual({ ttl: DAY, customIdentifier: `s1` });
    });

    it(`is refused as the relay's fault when Cloudflare gives none, without its words`, async () => {
        const call = world({ turnKeyId: `key`, turnKeySecret: `secret` }, async () => new Response(`bad key`, { status: 403 }));
        expect(await call(`/relay`, `tok-one`, {})).toMatchObject({ status: 502, body: { error: `the relay gave no pass` } });
    });

    it(`is made here for a TURN server under a shared secret, as coturn reads it`, async () => {
        const answer = CallRelaySchema.parse((await world({ turnUrls: `turn:relay.test:3478?transport=udp, turns:relay.test:443?transport=tcp`, turnSecret: `shared` })(`/relay`, `tok-one`, {})).body);
        const username = `${NOW.getTime() / 1000 + DAY}:s1`;
        expect(answer.iceServers).toEqual([
            {
                urls: [`turn:relay.test:3478?transport=udp`, `turns:relay.test:443?transport=tcp`],
                username,
                credential: createHmac(`sha1`, `shared`).update(username).digest(`base64`),
            },
        ]);
    });

    it(`is given out so many times an hour`, async () => {
        const call = world({});
        for (let ask = 0; ask < 30; ask += 1) {
            expect((await call(`/relay`, `tok-one`, {})).status).toBe(200);
        }
        expect((await call(`/relay`, `tok-one`, {})).status).toBe(429);
    });
});
