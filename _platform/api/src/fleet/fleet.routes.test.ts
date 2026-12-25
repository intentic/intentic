import { createHash } from "node:crypto";
import { Hono } from "hono";
import type { Logger } from "pino";
import { z } from "zod";
import { decryptSecret } from "../crypto.js";
import { memoryDb, memoryTable } from "../memory-db.testing.js";
import { testConfig, testIngressConfig } from "../testing.js";
import { fleetHttpRoutes } from "./fleet.routes.js";

// The provisioning door is the only way into this account that is not a browser, so what it refuses matters more than
// what it does: a revoked token, a runaway loop, and the hosted lane it must never reach.

const SEEN = new Date(`2026-09-21T12:00:00Z`);
// Set, because minting a claim encrypts its payload with it and signs a grant.
const config = testConfig({ secrets: { key: `0`.repeat(64) }, ingress: testIngressConfig });

const digestOf = (token: string) => createHash(`sha256`).update(token).digest(`hex`);
const tokenRow = (id: string, over: object = {}) => ({
    id,
    userId: `user-1`,
    label: `fleet`,
    hash: digestOf(`itk_${id}`),
    scope: `provision`,
    revokedAt: null as Date | null,
    lastUsedAt: null as Date | null,
    ...over,
});
const sandboxRow = (id: string, over: object = {}) => ({
    id,
    ownerId: `user-1`,
    name: id,
    orgId: null as string | null,
    daemonUrl: null as string | null,
    lastSeenAt: null as Date | null,
    removedAt: null as Date | null,
    createdAt: new Date(0),
    setupCode: null as string | null,
    setupPayload: null as string | null,
    ...over,
});

const world = (over: Parameters<typeof testConfig>[0] = {}) => {
    const tokens = [
        tokenRow(`live`),
        tokenRow(`other`),
        tokenRow(`revoked`, { revokedAt: SEEN }),
        tokenRow(`elsewhere`, { scope: `something-else` }),
    ];
    const sandboxes = [
        sandboxRow(`storefront`, { daemonUrl: `https://storefront.sbx.test`, lastSeenAt: SEEN }),
        sandboxRow(`never-came-up`),
        sandboxRow(`cloud`),
        sandboxRow(`held`, { orgId: `org-1` }),
        sandboxRow(`someone-elses`, { ownerId: `user-2` }),
    ];
    const trash: { name: string; purgeAfter: Date }[] = [];
    const { prisma } = memoryDb({
        apiToken: memoryTable(tokens, { relations: { user: () => ({ email: `owner@example.test` }) } }),
        sandbox: memoryTable(sandboxes, {
            defaults: () => sandboxRow(`new`, { createdAt: new Date() }),
            relations: { hosted: (row) => (row.id === `cloud` ? { appName: `fly-app` } : null), org: (row) => (row.orgId === null ? null : { name: `Acme` }) },
        }),
        sandboxTrash: memoryTable(trash),
        share: memoryTable([]),
        sharePurge: memoryTable([]),
    });
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as unknown as Logger;
    const host = new Hono<{ Variables: { logger: Logger } }>();
    host.use(`*`, async (c, next) => {
        c.set(`logger`, logger);
        await next();
    });
    host.route(`/`, fleetHttpRoutes({ config: { ...config, ...over } as typeof config, prisma }));
    const ask = async (path: string, body?: object, token = `itk_live`) => {
        const response = await host.request(path, {
            method: body === undefined ? `GET` : `POST`,
            headers: { "content-type": `application/json`, authorization: `Bearer ${token}` },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: response.status, body: z.record(z.string(), z.unknown()).parse(await response.json()) };
    };
    return { ask, tokens, sandboxes, trash };
};

it(`refuses a revoked token, a token of another scope and an unknown one, on every route, changing nothing`, async () => {
    const { ask, tokens, sandboxes, trash } = world();
    const before = structuredClone({ tokens, sandboxes });
    for (const token of [`itk_revoked`, `itk_elsewhere`, `itk_never_existed`, ``]) {
        for (const [path, body] of [
            [`/whoami`],
            [`/sandboxes`],
            [`/provision`, { name: `x` }],
            [`/remove`, { sandboxId: `never-came-up` }],
            [`/release`, {}],
        ] as const) {
            expect(await ask(path, body, token)).toMatchObject({ status: 401 });
        }
    }
    expect({ tokens, sandboxes }).toEqual(before);
    expect(trash).toEqual([]);
});

it(`names the account and lists its sandboxes, one that never announced without an address`, async () => {
    const { ask } = world();
    expect(await ask(`/whoami`)).toEqual({ status: 200, body: { email: `owner@example.test`, label: `fleet` } });
    expect((await ask(`/sandboxes`)).body[`sandboxes`]).toEqual([
        { id: `storefront`, name: `storefront`, url: `https://storefront.sbx.test`, lastSeenAt: SEEN.toISOString() },
        { id: `never-came-up`, name: `never-came-up` },
        { id: `cloud`, name: `cloud` },
        { id: `held`, name: `held` },
    ]);
});

it(`provisions a row and a claim, the definition only inside its encrypted payload and as the base64 the daemon decodes`, async () => {
    const { ask, sandboxes } = world();
    const definition = `[workspace]\nremote = "git@x:y.git"\n`;
    const { status, body } = await ask(`/provision`, { name: `  reviewer  `, definition });
    const made = sandboxes.at(-1);
    expect({ status, body }).toMatchObject({ status: 200, body: { sandboxId: `new`, name: `reviewer`, setupCode: made?.setupCode } });
    expect(made).toMatchObject({ ownerId: `user-1`, name: `reviewer`, setupCode: expect.any(String) });
    expect(JSON.stringify(made)).not.toContain(`git@x:y.git`);
    const payload = z.record(z.string(), z.string()).parse(JSON.parse(decryptSecret(config, made?.setupPayload ?? ``)));
    expect(Buffer.from(payload[`SANDBOX_DEFINITION_SEED`] ?? ``, `base64`).toString(`utf8`)).toBe(definition);
});

it(`refuses an eleventh sandbox in an hour, and a body with no name`, async () => {
    const { ask, sandboxes } = world();
    expect((await ask(`/provision`, { name: `` })).status).toBe(400);
    sandboxes.push(...Array.from({ length: 10 }, (_, at) => sandboxRow(`recent-${at}`, { createdAt: new Date() })));
    expect((await ask(`/provision`, { name: `one-more` })).status).toBe(429);
    expect(sandboxes).toHaveLength(15);
});

it(`takes the row back out when no claim can be minted for it`, async () => {
    // No reachability fabric: the row would exist under a name nothing could ever connect to.
    const { ask, sandboxes } = world({ ingress: { ...config.ingress, signingKey: `` } });
    expect((await ask(`/provision`, { name: `orphan` })).status).toBe(503);
    expect(sandboxes).toHaveLength(5);
});

it(`moves one of the account's own-machine sandboxes to the trash, and no hosted, held or foreign one`, async () => {
    const { ask, sandboxes, trash } = world();
    for (const [sandboxId, status] of [
        [`cloud`, 403],
        [`held`, 403],
        [`someone-elses`, 404],
        [undefined, 400],
    ] as const) {
        expect((await ask(`/remove`, { sandboxId })).status).toBe(status);
    }
    expect(trash).toEqual([]);

    const { status, body } = await ask(`/remove`, { sandboxId: `never-came-up` });
    expect(trash).toEqual([expect.objectContaining({ name: `never-came-up` })]);
    expect({ status, body }).toEqual({ status: 200, body: { name: `never-came-up`, recoverableUntil: trash[0]?.purgeAfter.toISOString() } });
    expect(sandboxes.map((row) => row.id)).toEqual([`storefront`, `cloud`, `held`, `someone-elses`]);
});

it(`lets a token revoke itself, and only itself, when the card holding it is removed`, async () => {
    const { ask, tokens } = world();
    expect(await ask(`/release`, {})).toEqual({ status: 200, body: { revoked: true } });
    expect(tokens.map((row) => row.revokedAt !== null)).toEqual([true, false, true, false]);
    expect((await ask(`/whoami`)).status).toBe(401);
});
