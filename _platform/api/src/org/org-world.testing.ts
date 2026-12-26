import type { Organisation, OrgAsk, OrgMember, Prisma } from "@intentic/prisma";
import type { OrgPolicyRules } from "@intentic/sandbox-contract/schemas/organisation";
import { call } from "@orpc/server";
import type { OrpcContext } from "../context.js";
import { memoryDb, memoryTable } from "../memory-db.testing.js";
import { localWakeSignals } from "../sandbox/local-wake/wake-signals.js";
import { testConfig } from "../testing.js";
import { orgRoutes } from "./org.routes.js";

/* An organisation, its people and its sandboxes as rows in memory, for the suites over its routes. */

export const IT = `it@gmina.test`;
export const DEPUTY = `deputy@gmina.test`;
export const CLERK = `clerk@gmina.test`;

export const sandboxRow = (id: string, owner: string) => ({
    id,
    name: id,
    ownerId: `u-${owner}`,
    tokenDigest: `digest-${id}`,
    orgId: null as string | null,
    orgPolicyApplied: null as number | null,
    orgPolicyResetAt: null as Date | null,
    orgJoined: false,
    // Set on a cloud sandbox, whose machine its account pays for.
    hosted: null as { id: string } | null,
    lastSeenAt: null as Date | null,
    token: `sealed-${id}`,
    installComputer: null as string | null,
    installKeyId: null as string | null,
    setupCode: null as string | null,
    setupCodeExpiresAt: null as Date | null,
    setupPayload: null as string | null,
    createdAt: new Date(),
});

export const world = () => {
    const installKeys: { id: string; orgId: string; userId: string; digest: string; createdAt: Date; lastUsedAt: Date | null }[] = [];
    const orgs: Pick<Organisation, `id` | `name` | `policy` | `policyVersion` | `asksMailedAt`>[] = [];
    const members: Pick<OrgMember, `orgId` | `email` | `role` | `createdAt`>[] = [];
    // Later for each one added, as seniority reads it: two within a millisecond are not told apart by the clock.
    const joined = (): Date => new Date(Date.now() + members.length);
    const boxes = [sandboxRow(`sbx-1`, IT), sandboxRow(`sbx-2`, `other@x.test`)];
    // The platform's copy of who may use which sandbox (SandboxMember), as far as these routes touch it.
    const grants: { sandboxId: string; email: string }[] = [];
    const asks: OrgAsk[] = [];
    // Everyone who has signed in here at least once.
    const users = [IT, DEPUTY, CLERK].map((email) => ({ id: `u-${email}`, email }));
    const projectClaims: { ownerId: string; sandboxId: string; project: string }[] = [];
    const orgOf = (id: string | null) => orgs.find((org) => org.id === id) ?? null;
    const orgView = (id: string | null) => {
        const org = orgOf(id);
        return org && { ...org, members: members.filter((member) => member.orgId === id), _count: { sandboxes: boxes.filter((box) => box.orgId === id).length, asks: asks.filter((ask) => ask.orgId === id && ask.answeredAt === null).length } };
    };
    const organisation = memoryTable(orgs, { relations: { members: (row) => orgView(row.id)?.members } });
    const { prisma, locked } = memoryDb({
        organisation: {
            ...organisation,
            create: async ({ data }: { data: { name: string; policy: Prisma.JsonValue; members: { create: { email: string; role: string } } } }) => {
                orgs.push({ id: `org-1`, name: data.name, policy: data.policy, policyVersion: 1, asksMailedAt: null });
                members.push({ orgId: `org-1`, ...data.members.create, createdAt: joined() });
                return orgOf(`org-1`);
            },
        },
        orgMember: memoryTable(members, { uniques: [[`orgId`, `email`]], defaults: () => ({ createdAt: joined() }), relations: { org: (row) => orgView(row.orgId) } }),
        orgInstallKey: memoryTable(installKeys, {
            defaults: () => ({ id: `key-${installKeys.length + 1}`, createdAt: new Date(), lastUsedAt: null }),
            relations: { user: (row) => ({ email: row.userId.slice(2) }), _count: (row) => ({ sandboxes: boxes.filter((box) => box.installKeyId === row.id).length }) },
        }),
        sandbox: memoryTable(boxes, { uniques: [[`orgId`, `installComputer`]], defaults: () => sandboxRow(`sbx-${boxes.length + 1}`, IT), relations: { org: (row) => orgView(row.orgId), owner: (row) => ({ email: row.ownerId.slice(2) }) } }),
        user: memoryTable(users),
        projectClaim: memoryTable(projectClaims),
        orgAsk: memoryTable(asks, {
            defaults: () => ({ id: `ask-${asks.length + 1}`, createdAt: new Date(Date.now() + asks.length), answer: null, answeredBy: null, answeredAt: null, note: null, until: null, endedAt: null, mailedAt: null }),
            relations: { sandbox: (row) => boxes.find((box) => box.id === row.sandboxId) },
        }),
        sandboxMember: memoryTable(grants, { relations: { sandbox: (row) => boxes.find((box) => box.id === row.sandboxId) } }),
    });
    const wakeSignals = localWakeSignals();
    const as = (email: string, creation: `operators` | `anyone` = `anyone`) => ({
        // SAFETY: the organisation's routes read only these parts of the context.
        context: {
            prisma,
            user: { id: `u-${email.toLowerCase()}`, email, name: email, image: null, emailVerified: true },
            config: testConfig({ orgs: { creation } }),
            logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
            wakeSignals,
        } as unknown as OrpcContext,
    });
    return { orgs, members, boxes, grants, asks, users, projectClaims, locked, installKeys, prisma, wakeSignals, as };
};

// An organisation its IT administrator started, with what that administrator does to it. It holds nothing unless `held`
// says so: what a new one starts with is the console's to choose, and one test's to check.
export const started = async (held: OrgPolicyRules | `as created` = { sections: {} }) => {
    const state = world();
    const admin = state.as(`IT@Gmina.test`);
    const { id: orgId } = await call(orgRoutes.create, { name: `Urząd Gminy` }, admin);
    if (held !== `as created`) {
        Object.assign(state.orgs[0] ?? {}, { policy: held });
    }
    type Rules = Parameters<typeof orgRoutes.setPolicy[`~orpc`][`handler`]>[0][`input`][`rules`];
    return {
        ...state,
        admin,
        orgId,
        add: (email: string, role: `admin` | `member` = `member`) => call(orgRoutes.addMember, { orgId, email, role }, admin),
        remove: (email: string, by = admin) => call(orgRoutes.removeMember, { orgId, email }, by),
        bind: (sandboxId = `sbx-1`) => call(orgRoutes.bindSandbox, { orgId, sandboxId }, admin),
        save: (rules: Rules, expectedVersion = 1, by = admin) => call(orgRoutes.setPolicy, { orgId, rules, expectedVersion }, by),
        see: (by = admin) => call(orgRoutes.get, { orgId }, by),
    };
};
