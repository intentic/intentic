import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import type { Config } from "../../config.js";
import { hostedFleet, renderHostedFleet, stampHostedOwners, type HostedFleetRole } from "./hosted-fleet.js";

/* WHAT THE FLY CONSOLE CANNOT SAY. */

const config = (): Config =>
    ({
        ingress: { url: `https://ingress.sbx.test`, signingKey: `k`, zone: `sbx.test` },
        hosted: { flyApiToken: `fly`, flyOrg: `intentic`, appPrefix: `intentic-sbx` },
    }) as unknown as Config;

const fakePrisma = (machines: unknown[], pooled: unknown[]) =>
    ({
        hostedMachine: { findMany: jest.fn().mockResolvedValue(machines) },
        hostedPoolMachine: { findMany: jest.fn().mockResolvedValue(pooled) },
    }) as never;

const taken = (over?: Record<string, unknown>) => ({
    appName: `intentic-sbx-pool-claimed1`,
    sandboxId: `s1`,
    region: `iad`,
    wokeAt: new Date(),
    sandbox: { owner: { email: `owner@example.com` } },
    ...over,
});

const stubApps = (names: string[]) =>
    stubGlobal(`fetch`, () => Promise.resolve(new Response(JSON.stringify({ apps: names.map((name) => ({ name })) }), { status: 200 })));

afterEach(() => {
    unstubAllGlobals();
});

/* WHOSE MACHINE IS THIS, asked of the Fly console rather than of the database. */
describe(`stampHostedOwners`, () => {
    // Records every Fly write so the test can assert what was stamped, and on which machines.
    const stubFleetAndWrites = (names: string[]) => {
        const writes: { url: string; body: unknown }[] = [];
        stubGlobal(`fetch`, (url: URL | string, init?: RequestInit) => {
            const target = String(url);
            if (target.includes(`/metadata/`)) {
                writes.push({ url: target, body: typeof init?.body === `string` ? JSON.parse(init.body) : undefined });
                return Promise.resolve(new Response(null, { status: 204 }));
            }
            return Promise.resolve(new Response(JSON.stringify({ apps: names.map((name) => ({ name })) }), { status: 200 }));
        });
        return writes;
    };

    it(`writes each taken machine's owner email into its Fly metadata`, async () => {
        const writes = stubFleetAndWrites([`intentic-sbx-pool-claimed1`]);
        const prisma = fakePrisma([taken({ machineId: `m1` })], []);
        const result = await stampHostedOwners(prisma, config());
        expect(result).toEqual({ stamped: 1, failed: 0 });
        expect(writes).toHaveLength(1);
        expect(writes[0]?.url).toContain(`/apps/intentic-sbx-pool-claimed1/machines/m1/metadata/intentic_owner`);
        expect(writes[0]?.body).toEqual({ value: `owner@example.com` });
    });

    // Warm stock is nobody's, and that absence is how the console tells stock from a person's sandbox.
    it(`stamps no warm machine, because stock has no owner to name`, async () => {
        const writes = stubFleetAndWrites([`intentic-sbx-pool-warm1`]);
        const prisma = fakePrisma([], [{ appName: `intentic-sbx-pool-warm1`, region: `arn`, state: `ready` }]);
        expect(await stampHostedOwners(prisma, config())).toEqual({ stamped: 0, failed: 0 });
        expect(writes).toEqual([]);
    });

    // A row whose app Fly no longer lists has nothing to stamp; writing would only earn a 404 per tick.
    it(`skips a row whose machine is gone from the provider`, async () => {
        const writes = stubFleetAndWrites([]);
        const prisma = fakePrisma([taken({ machineId: `m1` })], []);
        expect(await stampHostedOwners(prisma, config())).toEqual({ stamped: 0, failed: 0 });
        expect(writes).toEqual([]);
    });

    // Best effort per machine: one refusal must not cost the rest of the fleet its stamp.
    it(`keeps stamping the rest when Fly refuses one machine`, async () => {
        stubGlobal(`fetch`, (url: URL | string) => {
            const target = String(url);
            if (target.includes(`/machines/m1/metadata/`)) {
                return Promise.resolve(new Response(`nope`, { status: 500 }));
            }
            if (target.includes(`/metadata/`)) {
                return Promise.resolve(new Response(null, { status: 204 }));
            }
            return Promise.resolve(new Response(JSON.stringify({ apps: [{ name: `intentic-sbx-a` }, { name: `intentic-sbx-b` }] }), { status: 200 }));
        });
        const prisma = fakePrisma(
            [taken({ appName: `intentic-sbx-a`, machineId: `m1` }), taken({ appName: `intentic-sbx-b`, machineId: `m2`, sandboxId: `s2` })],
            [],
        );
        expect(await stampHostedOwners(prisma, config())).toEqual({ stamped: 1, failed: 1 });
    });
});

describe(`hostedFleet`, () => {
    it(`names a claimed pool app for what it is: the console only ever sees the word "pool"`, async () => {
        stubApps([`intentic-sbx-pool-claimed1`, `intentic-sbx-pool-warm1`]);
        const fleet = await hostedFleet(fakePrisma([taken()], [{ appName: `intentic-sbx-pool-warm1`, region: `arn`, state: `ready` }]), config());
        expect(fleet).toEqual([
            {
                appName: `intentic-sbx-pool-claimed1`,
                role: `taken`,
                region: `iad`,
                owner: `owner@example.com`,
                sandboxId: `s1`,
                awake: true,
                missing: false,
            },
            { appName: `intentic-sbx-pool-warm1`, role: `warm`, region: `arn`, missing: false },
        ]);
    });

    // It reads every machine there is on each health tick, and a sandbox's row carries a logo, reports and a payload.
    it(`asks the database for the columns it names and no whole row`, async () => {
        stubApps([]);
        const machines = jest.fn(async (_args: { select?: { sandbox?: unknown }; include?: unknown }) => []);
        const pooled = jest.fn(async (_args: { select?: unknown }) => []);
        const prisma = { hostedMachine: { findMany: machines }, hostedPoolMachine: { findMany: pooled } } as never;
        await hostedFleet(prisma, config());
        expect(machines.mock.calls[0]?.[0]?.include).toBeUndefined();
        expect(machines.mock.calls[0]?.[0]?.select?.sandbox).toEqual({ select: { owner: { select: { email: true } } } });
        expect(pooled.mock.calls[0]?.[0]?.select).toEqual({ appName: true, region: true, state: true });
    });

    it(`separates a hand-off in flight from standing stock: a claiming row is nobody's to destroy`, async () => {
        stubApps([`intentic-sbx-pool-mid`]);
        const fleet = await hostedFleet(fakePrisma([], [{ appName: `intentic-sbx-pool-mid`, region: `iad`, state: `claimed` }]), config());
        expect(fleet[0]?.role).toBe(`claiming`);
    });

    it(`surfaces both disagreements: an app with no row, and a row whose app is gone`, async () => {
        // `intentic-sbx-stray` exists on Fly with nothing behind it (reaper food); the taken row's app does not
        // exist at all. Apps outside the prefix are not ours and must never appear.
        stubApps([`intentic-sbx-stray`, `someone-elses-app`]);
        const fleet = await hostedFleet(fakePrisma([taken()], []), config());
        expect(fleet.map((entry) => [entry.appName, entry.role, entry.missing])).toEqual([
            [`intentic-sbx-pool-claimed1`, `taken`, true],
            [`intentic-sbx-stray`, `orphan`, false],
        ]);
    });
});

describe(`renderHostedFleet`, () => {
    it(`puts people's machines first and ends with the tally an operator actually reads`, () => {
        const entries = [
            {
                appName: `intentic-sbx-pool-a`,
                role: `taken` as const,
                region: `iad`,
                owner: `owner@example.com`,
                sandboxId: `s1`,
                awake: false,
                missing: false,
            },
            { appName: `intentic-sbx-pool-b`, role: `warm` as const, region: `arn`, missing: false },
        ];
        const text = renderHostedFleet(entries);
        const lines = text.split(`\n`);
        const tally = (role: HostedFleetRole) => entries.filter((entry) => entry.role === role).length;
        expect(lines[0]).toMatch(/^ROLE\s+REGION\s+APP\s+OWNER\s+POWER$/);
        expect(lines[1]).toContain(`owner@example.com`);
        expect(lines[1]).toContain(`asleep`);
        expect(lines.at(-1)).toBe(`${tally(`taken`)} taken · ${tally(`warm`)} warm · ${tally(`claiming`)} claiming · ${tally(`orphan`)} orphaned`);
    });
});
