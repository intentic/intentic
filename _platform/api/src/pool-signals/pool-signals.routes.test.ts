import type { ProviderPoolKey, ProviderPoolSignal } from "@intentic/prisma";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { memoryDb, memoryTable } from "../memory-db.testing.js";
import { machineClient } from "../testing.js";
import { poolSignalsHttpRoutes } from "./pool-signals.routes.js";

// The platform's half of run-outs shared across sandboxes: it keeps the latest run-out per owner, account hash and pool,
// and answers a sandbox the live ones its owner's other sandboxes reported for the hashes it names, never its own and
// never another owner's.

const BOXES = [
    { id: `s1`, tokenDigest: sha256Hex(`tok-one`), ownerId: `ada` },
    { id: `s2`, tokenDigest: sha256Hex(`tok-two`), ownerId: `ada` },
    // Another person's sandbox, signed in to the same provider seat as Ada's.
    { id: `s3`, tokenDigest: sha256Hex(`tok-three`), ownerId: `bob` },
];
const FP = `a`.repeat(64);
const OTHER = `b`.repeat(64);
const ranOutAt = Date.now() - 60_000;
const resetsAt = Math.floor(Date.now() / 1000) + 3600;

const world = () => {
    const signals: Omit<ProviderPoolSignal, `id`>[] = [];
    const keys: Pick<ProviderPoolKey, `ownerId` | `key`>[] = [];
    const { prisma } = memoryDb({
        sandbox: memoryTable(BOXES),
        providerPoolKey: memoryTable(keys, { uniques: [[`ownerId`]] }),
        providerPoolSignal: memoryTable(signals, { uniques: [[`ownerId`, `fingerprint`, `pool`]], touch: true }),
    });
    const call = machineClient(`/pool-signals`, poolSignalsHttpRoutes({ prisma }));
    const heard = async (token: string, ...fingerprints: string[]) => (await call(`/read`, token, { fingerprints })).body[`signals`];
    return { signals, keys, call, heard };
};

describe(`shared run-outs`, () => {
    it(`answers the owner's other sandboxes what one reported, never the reporter or another owner's under the same fingerprint`, async () => {
        const { signals, call, heard } = world();
        expect((await call(`/report`, `tok-one`, { fingerprint: FP, pool: `five_hour`, ranOutAt, resetsAt })).status).toBe(200);
        expect(await heard(`tok-two`, FP, OTHER)).toEqual([{ fingerprint: FP, pool: `five_hour`, ranOutAt, resetsAt }]);
        expect(await heard(`tok-one`, FP)).toEqual([]);
        expect(await heard(`tok-three`, FP)).toEqual([]);
        // Each owner's report is its own row, whichever is later.
        await call(`/report`, `tok-three`, { fingerprint: FP, pool: `five_hour`, ranOutAt: ranOutAt + 30_000 });
        expect(signals.map((row) => row.ownerId)).toEqual([`ada`, `bob`]);
        expect(await heard(`tok-two`, FP)).toEqual([{ fingerprint: FP, pool: `five_hour`, ranOutAt, resetsAt }]);
    });

    it(`keeps the latest run-out of a pool, whichever report arrives last`, async () => {
        const { signals, call } = world();
        for (const [token, at] of [
            [`tok-two`, ranOutAt - 30_000],
            [`tok-one`, ranOutAt],
            [`tok-two`, ranOutAt - 10_000],
        ] as const) {
            await call(`/report`, token, { fingerprint: FP, pool: `*`, ranOutAt: at });
        }
        expect(signals).toMatchObject([{ ownerId: `ada`, sandboxId: `s1`, ranOutAt: new Date(ranOutAt), resetsAt: null }]);
    });

    it(`hands every sandbox of one owner the same key, minted once even when they ask together, and another owner a different one`, async () => {
        const { keys, call } = world();
        const [first, second, other] = await Promise.all([`tok-one`, `tok-two`, `tok-three`].map((token) => call(`/key`, token)));
        expect(first?.body[`key`]).toMatch(/^[0-9a-f]{64}$/u);
        expect(second?.body).toEqual(first?.body ?? {});
        expect(other?.body[`key`]).not.toBe(first?.body[`key`]);
        expect(keys).toHaveLength(2);
    });

    it(`serves no run-out past its reset, and prunes one older than eight days as it writes`, async () => {
        const { signals, call, heard } = world();
        const stale = new Date(Date.now() - 8 * 24 * 60 * 60_000 - 1);
        const held = { ownerId: `ada`, sandboxId: `s1`, pool: `five_hour` };
        signals.push(
            { ...held, fingerprint: FP, ranOutAt: stale, resetsAt: null, updatedAt: stale },
            { ...held, fingerprint: OTHER, ranOutAt: new Date(ranOutAt), resetsAt: new Date(Date.now() - 1000), updatedAt: new Date() },
        );
        expect(await heard(`tok-two`, FP, OTHER)).toEqual([]);
        await call(`/report`, `tok-one`, { fingerprint: OTHER, pool: `seven_day`, ranOutAt });
        expect(signals.map((row) => row.fingerprint)).toEqual([OTHER, OTHER]);
    });

    it(`refuses an unknown token, a raw account id, a run-out in the future, and too many fingerprints`, async () => {
        const { call } = world();
        for (const [path, token, body, status] of [
            [`/key`, `tok-nobody`, {}, 404],
            [`/report`, undefined, { fingerprint: FP, pool: `*`, ranOutAt }, 404],
            [`/read`, `tok-nobody`, { fingerprints: [FP] }, 404],
            [`/report`, `tok-one`, { fingerprint: `user@example.com`, pool: `*`, ranOutAt }, 400],
            [`/report`, `tok-one`, { fingerprint: FP, pool: `*`, ranOutAt: Date.now() + 3_600_000 }, 400],
            [`/read`, `tok-one`, { fingerprints: Array.from({ length: 33 }, () => FP) }, 400],
        ] as const) {
            expect((await call(path, token, body)).status).toBe(status);
        }
    });
});
