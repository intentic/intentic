import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import type { Config } from "../../config.js";
import { hostedFleet, stampHostedOwners } from "./hosted-fleet.js";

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

const taken = (appName: string, sandboxId = `s1`) => ({
    appName,
    sandboxId,
    machineId: `m-${sandboxId}`,
    region: `iad`,
    wokeAt: new Date(),
    sandbox: { owner: { email: `owner@example.com` } },
});
const warm = (appName: string, state = `ready`) => ({ appName, region: `arn`, state });

afterEach(() => {
    unstubAllGlobals();
});

/* WHOSE MACHINE IS THIS, asked of the Fly console rather than of the database. Warm stock is nobody's, which is how the
 * console tells it from a person's sandbox; a row whose app Fly no longer lists has nothing to stamp. */
it(`stamps each taken machine's owner into its Fly metadata, and one refusal does not cost the rest theirs`, async () => {
    const writes: string[] = [];
    stubGlobal(`fetch`, async (url: URL | string, init?: RequestInit) => {
        const target = new URL(String(url)).pathname;
        if (target.includes(`/metadata/`)) {
            writes.push(`${target} ${String(init?.body)}`);
            return target.includes(`/m-s1/`) ? new Response(`nope`, { status: 500 }) : new Response(null, { status: 204 });
        }
        return Response.json({ apps: [`intentic-sbx-a`, `intentic-sbx-b`, `intentic-sbx-warm`].map((name) => ({ name })) });
    });
    const rows = [taken(`intentic-sbx-a`), taken(`intentic-sbx-b`, `s2`), taken(`intentic-sbx-gone`, `s3`)];
    expect(await stampHostedOwners(fakePrisma(rows, [warm(`intentic-sbx-warm`)]), config())).toEqual({ stamped: 1, failed: 1 });
    expect(writes).toEqual([
        `/v1/apps/intentic-sbx-a/machines/m-s1/metadata/intentic_owner {"value":"owner@example.com"}`,
        `/v1/apps/intentic-sbx-b/machines/m-s2/metadata/intentic_owner {"value":"owner@example.com"}`,
    ]);
});

/* Apps are named the same whoever they serve, so the role is read off the rows: a hand-off in flight is nobody's to
 * destroy, an app with no row is the reaper's, a row whose app is gone is a fault, and an app outside the prefix is not ours. */
it(`names what each app is, and both disagreements between the rows and the provider`, async () => {
    const listed = [`intentic-sbx-a`, `intentic-sbx-warm`, `intentic-sbx-mid`, `intentic-sbx-stray`, `someone-elses-app`];
    stubGlobal(`fetch`, async () => Response.json({ apps: listed.map((name) => ({ name })) }));
    const fleet = await hostedFleet(
        fakePrisma([taken(`intentic-sbx-a`), taken(`intentic-sbx-gone`, `s2`)], [warm(`intentic-sbx-warm`), warm(`intentic-sbx-mid`, `claimed`)]),
        config(),
    );
    expect(fleet.map((entry) => [entry.appName, entry.role, entry.missing]).toSorted()).toEqual([
        [`intentic-sbx-a`, `taken`, false],
        [`intentic-sbx-gone`, `taken`, true],
        [`intentic-sbx-mid`, `claiming`, false],
        [`intentic-sbx-stray`, `orphan`, false],
        [`intentic-sbx-warm`, `warm`, false],
    ]);
    expect(fleet.find((entry) => entry.appName === `intentic-sbx-a`)).toMatchObject({ owner: `owner@example.com`, sandboxId: `s1`, awake: true });
});
