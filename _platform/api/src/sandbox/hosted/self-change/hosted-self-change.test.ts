import { CONNECT_TOKEN_HEADER, type HostedBuildState } from "@intentic/api-contract";
import type { HostedMachine, PrismaClient } from "@intentic/prisma";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { unstubbed } from "@intentic/testing";
import { pino } from "pino";
import { HostedSuspended } from "../abuse/hosted-standing.js";
import { HostedBuildRefused } from "../build/hosted-build.js";
import type { HostedBudget } from "../hosted-usage.js";
import { type HostedSelfChangeDeps, hostedSelfChangeRoutes } from "./hosted-self-change.js";
import { hostedWakeConfig, hostedWakeSandbox } from "../wake/hosted-wake.testing.js";

const logger = pino({ level: "silent" });
const HASH = "a".repeat(64);
const BUILDING: HostedBuildState = { state: "building", hash: HASH, startedAt: "2026-12-19T10:00:00.000Z" };
const SPARE: HostedBudget = { kind: "free", tier: "free", metered: true, allowanceMinutes: 600, remainingMinutes: 300, usedMinutes: 300 };

// One hosted sandbox under the token `connect-s1`, found only by that token's digest.
const world = (over: Partial<HostedMachine> = {}) => {
    const sandbox = hostedWakeSandbox("s1");
    const row = { ...sandbox, hosted: { ...sandbox.hosted, ...over }, owner: { id: "u1", email: "Owner@Example.com" } };
    const findFirst = jest.fn(async ({ where }: { where: { tokenDigest: string } }) => (where.tokenDigest === sha256Hex(sandbox.token) ? row : null));
    // SAFETY: the route reads only sandbox.findFirst, answering the row with its machine and owner as included above.
    return { row, prisma: unstubbed<PrismaClient>("prisma", { sandbox: { findFirst } as never }) };
};

const routes = (prisma: PrismaClient, over: Partial<HostedSelfChangeDeps> = {}) => {
    const restart = jest.fn(async () => {});
    const scheduled: (() => void)[] = [];
    const deps: HostedSelfChangeDeps = {
        prisma,
        config: hostedWakeConfig(),
        logger,
        build: jest.fn(async () => BUILDING),
        rebuildOnBase: jest.fn(async () => BUILDING),
        standing: jest.fn(async () => {}),
        budget: jest.fn(async () => SPARE),
        onNewest: jest.fn(async () => false),
        restart,
        later: (task) => scheduled.push(task),
        ...over,
    };
    return { app: hostedSelfChangeRoutes(deps), deps, restart, scheduled };
};

const post = (app: ReturnType<typeof hostedSelfChangeRoutes>, body: unknown, token: string | null = "connect-s1") => {
    const headers = new Headers({ "content-type": "application/json" });
    if (token !== null) {
        headers.set(CONNECT_TOKEN_HEADER, token);
    }
    return app.request("/sandbox/hosted/self-change", { method: "POST", headers, body: JSON.stringify(body) });
};

test("a stock machine's update is answered first, then restarted onto today's image", async () => {
    const { prisma, row } = world();
    const { app, restart, scheduled } = routes(prisma);
    const response = await post(app, { op: "update" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, change: "restart" });
    // Nothing is stopped while the answer is still on its way.
    expect(restart).not.toHaveBeenCalled();
    scheduled.forEach((task) => task());
    expect(restart).toHaveBeenCalledWith(expect.objectContaining({ id: row.id, owner: { id: "u1", email: "owner@example.com" } }));
});

test("an update with nothing newer to move onto is refused before anything is stopped", async () => {
    const { prisma } = world();
    const { app, restart, scheduled } = routes(prisma, { onNewest: jest.fn(async () => true) });
    const response = await post(app, { op: "update" });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "this sandbox already runs the newest image intentic offers" });
    expect(scheduled).toHaveLength(0);
    expect(restart).not.toHaveBeenCalled();
});

test("spent hours are said before the stop rather than leaving the machine stopped", async () => {
    const { prisma } = world();
    const { app, scheduled } = routes(prisma, { budget: jest.fn(async () => ({ ...SPARE, remainingMinutes: 0 })) });
    const response = await post(app, { op: "update" });
    expect(response.status).toBe(402);
    expect(await response.json()).toEqual({ error: expect.stringContaining("used up") });
    expect(scheduled).toHaveLength(0);
});

test("a machine with an environment updates by rebuilding it on the new base, never by a restart onto the old one", async () => {
    const { prisma } = world({ image: "registry.fly.io/app-s1@sha256:1", environmentHash: HASH });
    const { app, deps, scheduled } = routes(prisma);
    const response = await post(app, { op: "update" });
    expect(await response.json()).toEqual({ ok: true, change: "build", build: BUILDING });
    expect(deps.rebuildOnBase).toHaveBeenCalledWith(prisma, deps.config, logger, expect.objectContaining({ environmentHash: HASH }), { id: "u1", email: "owner@example.com" }, "sandbox");
    expect(scheduled).toHaveLength(0);
});

test("an environment already on the newest base is refused as nothing to update", async () => {
    const { prisma } = world({ image: "registry.fly.io/app-s1@sha256:1", environmentHash: HASH });
    const { app } = routes(prisma, { rebuildOnBase: jest.fn(async () => undefined) });
    expect((await post(app, { op: "update" })).status).toBe(409);
});

test("a rebuild builds the recipe it was sent, as the sandbox's own ask, under the owner's limits", async () => {
    const { prisma } = world();
    const { app, deps } = routes(prisma);
    const response = await post(app, { op: "rebuild", hash: HASH, content: "FROM ghcr.io/intentic/sandbox:stable\nRUN true\n" });
    expect(await response.json()).toEqual({ ok: true, change: "build", build: BUILDING });
    expect(deps.build).toHaveBeenCalledWith(prisma, deps.config, logger, {
        sandboxId: "s1",
        ownerId: "u1",
        ownerEmail: "owner@example.com",
        requestedBy: "sandbox",
        hash: HASH,
        content: "FROM ghcr.io/intentic/sandbox:stable\nRUN true\n",
    });
});

test.each([
    ["busy", 429],
    ["daily", 429],
    ["budget", 402],
    ["mismatch", 409],
    ["invalid", 400],
] as const)("a build refused as %s is answered %d in the platform's words", async (code, status) => {
    const { prisma } = world();
    const { app } = routes(prisma, { build: jest.fn(async () => { throw new HostedBuildRefused(code, `refused: ${code}`); }) });
    const response = await post(app, { op: "rebuild", hash: HASH, content: "FROM x" });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: `refused: ${code}` });
});

test("a suspended owner's sandbox changes nothing", async () => {
    const { prisma } = world();
    const { app, deps, scheduled } = routes(prisma, {
        standing: jest.fn(async () => { throw new HostedSuspended({ at: new Date(0), reason: "abuse" }); }),
    });
    expect((await post(app, { op: "update" })).status).toBe(403);
    expect((await post(app, { op: "rebuild", hash: HASH, content: "FROM x" })).status).toBe(403);
    expect(scheduled).toHaveLength(0);
    expect(deps.build).not.toHaveBeenCalled();
});

test.each([
    [null, 400],
    ["connect-other", 404],
])("a missing or unknown token changes nothing (%s)", async (token, status) => {
    const { prisma } = world();
    const { app, scheduled, deps } = routes(prisma);
    expect((await post(app, { op: "update" }, token)).status).toBe(status);
    expect(scheduled).toHaveLength(0);
    expect(deps.build).not.toHaveBeenCalled();
});

test.each([{}, { op: "restart" }, { op: "rebuild", hash: "short", content: "x" }, { op: "rebuild", hash: HASH }])("a body that is not a change is refused (%j)", async (body) => {
    const { prisma } = world();
    const { app } = routes(prisma);
    expect((await post(app, body)).status).toBe(400);
});

test("a platform without hosted sandboxes refuses", async () => {
    const { prisma } = world();
    const config = hostedWakeConfig();
    config.hosted.flyApiToken = "";
    const { app } = routes(prisma, { config });
    expect((await post(app, { op: "update" })).status).toBe(503);
});
