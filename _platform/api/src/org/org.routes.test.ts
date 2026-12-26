import type { Organisation, OrgMember } from "@intentic/prisma";
import { orgPersonPreimage } from "@intentic/sandbox-contract/schemas/organisation";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { call } from "@orpc/server";
import { z } from "zod";
import { Hono } from "hono";
import type { Logger } from "pino";
import type { OrpcContext } from "../context.js";
import { decryptSecret } from "../crypto.js";
import { memoryDb, memoryTable } from "../memory-db.testing.js";
import { testConfig, testIngressConfig } from "../testing.js";
import { orgComputerHttpRoutes } from "./install-keys.js";
import { orgPolicyForToken, refuseOutsider, refuseWhenOrgHolds, rulesOf } from "./org-policy.js";
import { orgRoutes } from "./org.routes.js";

/* THE ORGANISATION CONSOLE'S ROUTES over rows in memory: who may do what, editions that cannot undo each other, and what a
 * bound daemon is answered. e2e/org-concurrency.e2e.test.ts races the locks taken here for real. */

const IT = `it@gmina.test`;
const DEPUTY = `deputy@gmina.test`;
const CLERK = `clerk@gmina.test`;

const sandboxRow = (id: string, owner: string) => ({
    id,
    name: id,
    ownerId: `u-${owner}`,
    tokenDigest: `digest-${id}`,
    orgId: null as string | null,
    orgPolicyApplied: null as number | null,
    orgPolicyResetAt: null as Date | null,
    lastSeenAt: null as Date | null,
    token: `sealed-${id}`,
    installComputer: null as string | null,
    installKeyId: null as string | null,
    setupCode: null as string | null,
    setupCodeExpiresAt: null as Date | null,
    setupPayload: null as string | null,
    createdAt: new Date(),
});

const world = () => {
    const installKeys: { id: string; orgId: string; userId: string; digest: string; createdAt: Date; lastUsedAt: Date | null }[] = [];
    const orgs: Pick<Organisation, `id` | `name` | `policy` | `policyVersion`>[] = [];
    const members: Pick<OrgMember, `orgId` | `email` | `role` | `createdAt`>[] = [];
    const boxes = [sandboxRow(`sbx-1`, IT), sandboxRow(`sbx-2`, `other@x.test`)];
    // The platform's copy of who may use which sandbox (SandboxMember), as far as these routes touch it.
    const grants: { sandboxId: string; email: string }[] = [];
    const orgOf = (id: string | null) => orgs.find((org) => org.id === id) ?? null;
    const orgView = (id: string | null) => {
        const org = orgOf(id);
        return org && { ...org, members: members.filter((member) => member.orgId === id), _count: { sandboxes: boxes.filter((box) => box.orgId === id).length } };
    };
    const organisation = memoryTable(orgs);
    const { prisma, locked } = memoryDb({
        organisation: {
            ...organisation,
            create: async ({ data }: { data: { name: string; members: { create: { email: string; role: string } } } }) => {
                orgs.push({ id: `org-1`, name: data.name, policy: {}, policyVersion: 1 });
                members.push({ orgId: `org-1`, ...data.members.create, createdAt: new Date() });
                return orgOf(`org-1`);
            },
        },
        orgMember: memoryTable(members, { uniques: [[`orgId`, `email`]], defaults: () => ({ createdAt: new Date() }), relations: { org: (row) => orgView(row.orgId) } }),
        orgInstallKey: memoryTable(installKeys, {
            defaults: () => ({ id: `key-${installKeys.length + 1}`, createdAt: new Date(), lastUsedAt: null }),
            relations: { user: (row) => ({ email: row.userId.slice(2) }), _count: (row) => ({ sandboxes: boxes.filter((box) => box.installKeyId === row.id).length }) },
        }),
        sandbox: memoryTable(boxes, { uniques: [[`orgId`, `installComputer`]], defaults: () => sandboxRow(`sbx-${boxes.length + 1}`, IT), relations: { org: (row) => orgView(row.orgId), owner: (row) => ({ email: row.ownerId.slice(2) }) } }),
        sandboxMember: memoryTable(grants, { relations: { sandbox: (row) => boxes.find((box) => box.id === row.sandboxId) } }),
    });
    const as = (email: string, creation: `operators` | `anyone` = `anyone`) => ({
        // SAFETY: the organisation's routes read only these parts of the context.
        context: {
            prisma,
            user: { id: `u-${email.toLowerCase()}`, email, name: email, image: null, emailVerified: true },
            config: testConfig({ orgs: { creation } }),
            logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        } as unknown as OrpcContext,
    });
    return { orgs, members, boxes, grants, locked, installKeys, prisma, as };
};

// An organisation its IT administrator started, with what that administrator does to it.
const started = async () => {
    const state = world();
    const admin = state.as(`IT@Gmina.test`);
    const { id: orgId } = await call(orgRoutes.create, { name: `Urząd Gminy` }, admin);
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

describe(`organisations`, () => {
    it(`starts one with its creator as the only admin and every section open`, async () => {
        const { see, members } = await started();
        expect(await see()).toMatchObject({ name: `Urząd Gminy`, role: `admin`, policyVersion: 1, policy: { sections: {} } });
        expect(members).toMatchObject([{ email: IT, role: `admin` }]);
    });

    it(`lets only operators start one where the deployment says so`, async () => {
        const { as, orgs } = world();
        await expect(call(orgRoutes.create, { name: `Nope` }, as(CLERK, `operators`))).rejects.toMatchObject({ code: `FORBIDDEN` });
        expect((await call(orgRoutes.list, undefined, as(CLERK, `operators`))).canCreate).toBe(false);
        expect(orgs).toEqual([]);
    });

    it(`raises the edition on every save, and refuses one over a stale edition or with rules it cannot read`, async () => {
        const { save, orgs } = await started();
        expect(await save({ sections: { secrets: `hidden` } })).toMatchObject({ policyVersion: 2, policy: { sections: { secrets: `hidden` } } });
        await expect(save({ sections: {} })).rejects.toMatchObject({ code: `CONFLICT` });
        // SAFETY: deliberately not the input type, since what the route's own validation does with it is the test.
        await expect(save({ sections: {}, profiles: [{ id: `same` }, { id: `same` }] } as never, 2)).rejects.toMatchObject({ code: `BAD_REQUEST` });
        expect(orgs).toMatchObject([{ policyVersion: 2, policy: { sections: { secrets: `hidden` } } }]);
    });

    it(`shows a member the policy and nobody's names, refuses them every change, and is not there for a stranger`, async () => {
        const { as, add, save, see, remove, members } = await started();
        await add(`Clerk@Gmina.test`);
        const seen = await see(as(CLERK));
        expect(seen).toMatchObject({ role: `member`, policyVersion: 1 });
        expect(seen).not.toHaveProperty(`members`);
        expect(seen).not.toHaveProperty(`sandboxes`);
        await expect(save({ sections: {} }, 1, as(CLERK))).rejects.toMatchObject({ code: `FORBIDDEN` });
        await expect(remove(IT, as(CLERK))).rejects.toMatchObject({ code: `FORBIDDEN` });
        await expect(see(as(`stranger@x.test`))).rejects.toMatchObject({ code: `NOT_FOUND` });
        await expect(remove(IT, as(`stranger@x.test`))).rejects.toMatchObject({ code: `NOT_FOUND` });
        expect(members).toHaveLength(2);
    });

    it(`never loses its last admin, removed or demoted, and lets one go once another exists`, async () => {
        const { as, admin, add, remove, see, members } = await started();
        await expect(remove(IT)).rejects.toMatchObject({ code: `CONFLICT` });
        await expect(add(`IT@gmina.test`, `member`)).rejects.toMatchObject({ code: `CONFLICT` });
        expect(members).toMatchObject([{ email: IT, role: `admin` }]);

        await add(DEPUTY, `admin`);
        // Acknowledged without reading the membership it just removed.
        expect(await remove(IT)).toBeNull();
        expect((await call(orgRoutes.list, undefined, admin)).orgs).toEqual([]);
        await expect(see()).rejects.toMatchObject({ code: `NOT_FOUND` });
        expect((await see(as(DEPUTY))).role).toBe(`admin`);
    });

    it(`takes a leaver's grants to the organisation's sandboxes with them, and leaves their other grants alone`, async () => {
        const { add, bind, remove, grants } = await started();
        await bind();
        await add(CLERK);
        grants.push({ sandboxId: `sbx-1`, email: CLERK }, { sandboxId: `sbx-2`, email: CLERK });
        expect((await remove(`Clerk@gmina.test`))?.members?.map((member) => member.email)).toEqual([IT]);
        expect(grants).toEqual([{ sandboxId: `sbx-2`, email: CLERK }]);
    });

    it(`raises the edition when the member list changes, but only while the policy keeps sandboxes to members`, async () => {
        const { add, remove, save } = await started();
        expect((await add(CLERK)).policyVersion).toBe(1);
        await save({ sections: {}, membersOnly: true });
        expect((await add(DEPUTY)).policyVersion).toBe(3);
        // A role change is not a new person: what a daemon is sent does not move.
        expect((await add(DEPUTY, `admin`)).policyVersion).toBe(3);
        expect((await remove(CLERK))?.policyVersion).toBe(4);
    });

    it(`binds only a sandbox the admin owns, and unbinds it back to personal`, async () => {
        const { admin, orgId, bind, boxes } = await started();
        await expect(bind(`sbx-2`)).rejects.toMatchObject({ code: `NOT_FOUND` });
        expect((await bind()).sandboxes).toEqual([{ id: `sbx-1`, name: `sbx-1`, ownerEmail: IT }]);
        await call(orgRoutes.unbindSandbox, { orgId, sandboxId: `sbx-1` }, admin);
        expect(boxes.map((box) => box.orgId)).toEqual([null, null]);
    });

    it(`takes the organisation's row lock for every admin change, and a bind takes the sandbox's after it`, async () => {
        const { admin, orgId, add, remove, save, bind, locked } = await started();
        await add(CLERK);
        await remove(CLERK);
        await save({ sections: {} });
        await bind();
        await call(orgRoutes.unbindSandbox, { orgId, sandboxId: `sbx-1` }, admin);
        expect(locked).toEqual([orgId, orgId, orgId, orgId, `sbx-1`, orgId]);
    });
});

describe(`computers installed from an organisation's stick`, () => {
    const config = testConfig({ secrets: { key: `0`.repeat(64) }, ingress: testIngressConfig });
    const [DESK, LAPTOP] = [`d`.repeat(64), `1`.repeat(64)];
    const answered = (body: unknown) => z.object({ sandboxId: z.string(), name: z.string(), setupCode: z.string() }).parse(body);

    const withKey = async () => {
        const state = await started();
        const host = new Hono<{ Variables: { logger: Logger } }>();
        host.use(`*`, async (c, next) => {
            // SAFETY: the route logs one line and nothing else.
            c.set(`logger`, { info: jest.fn() } as unknown as Logger);
            await next();
        });
        host.route(`/`, orgComputerHttpRoutes({ config, prisma: state.prisma }));
        const { file, org } = await call(orgRoutes.makeInstallKey, { orgId: state.orgId }, state.admin);
        const install = async (computer: string, name = `OptiPlex`, key = file.key) => {
            const headers = { authorization: `Bearer ${key}`, "content-type": `application/json` };
            const response = await host.request(`/org-computer`, { method: `POST`, headers, body: JSON.stringify({ computer, name }) });
            return { status: response.status, body: await response.json() };
        };
        return { ...state, file, org, install };
    };

    it(`each run a sandbox of the organisation, owned by whoever made the key, and get the same one back when installed anew`, async () => {
        const { install, boxes, orgId, see, org, installKeys, file } = await withKey();
        expect(file.platform).toBe(testConfig().api.url);
        expect(org.installKeys).toMatchObject([{ madeBy: IT, computers: 0 }]);
        expect(JSON.stringify([org, installKeys])).not.toContain(file.key);

        const desk = await install(DESK);
        const laptop = await install(LAPTOP, `ThinkPad`);
        const [first, second] = [answered(desk.body), answered(laptop.body)];
        expect(first.sandboxId).not.toBe(second.sandboxId);
        const made = boxes.find((box) => box.id === first.sandboxId);
        expect(made).toMatchObject({ name: `OptiPlex`, orgId, ownerId: `u-${IT}`, setupCode: first.setupCode });
        expect(JSON.parse(decryptSecret(config, made?.setupPayload ?? ``))).toMatchObject({ OWNER_EMAIL: IT });

        expect(answered((await install(DESK, `Renamed since`)).body)).toMatchObject({ sandboxId: first.sandboxId, name: `OptiPlex` });
        expect((await see()).installKeys).toMatchObject([{ computers: 2, lastUsedAt: expect.any(String) }]);
    });

    it(`are refused once the key is revoked, and once whoever made it is no longer an admin`, async () => {
        const { install, add, admin, orgId, org, boxes, as } = await withKey();
        expect((await install(DESK, `OptiPlex`, `iok_unknown`)).status).toBe(401);
        await add(DEPUTY, `admin`);
        await call(orgRoutes.addMember, { orgId, email: IT, role: `member` }, as(DEPUTY));
        expect((await install(DESK)).status).toBe(401);
        await call(orgRoutes.addMember, { orgId, email: IT, role: `admin` }, as(DEPUTY));
        expect((await install(DESK)).status).toBe(200);
        await call(orgRoutes.revokeInstallKey, { orgId, keyId: org.installKeys?.[0]?.id ?? `` }, admin);
        expect((await install(LAPTOP)).status).toBe(401);
        expect(boxes.filter((box) => box.orgId === orgId)).toHaveLength(1);
    });

    it(`do not get a sandbox back that was released from the organisation`, async () => {
        const { install, admin, orgId } = await withKey();
        const { sandboxId } = answered((await install(DESK)).body);
        await call(orgRoutes.unbindSandbox, { orgId, sandboxId }, admin);
        expect(answered((await install(DESK)).body).sandboxId).not.toBe(sandboxId);
    });

    it(`have a key only an admin can make or revoke, and nobody else is shown`, async () => {
        const { add, as, orgId, org, see } = await withKey();
        await add(CLERK);
        await expect(call(orgRoutes.makeInstallKey, { orgId }, as(CLERK))).rejects.toMatchObject({ code: `FORBIDDEN` });
        await expect(call(orgRoutes.revokeInstallKey, { orgId, keyId: org.installKeys?.[0]?.id ?? `` }, as(CLERK))).rejects.toMatchObject({ code: `FORBIDDEN` });
        expect(await see(as(CLERK))).not.toHaveProperty(`installKeys`);
    });

    it(`are held to a pace one stick can keep, and name themselves in full`, async () => {
        const { install, boxes, orgId } = await withKey();
        expect((await install(`not-a-digest`)).status).toBe(400);
        boxes.push(...Array.from({ length: 200 }, (_, at) => ({ ...sandboxRow(`busy-${at}`, IT), orgId, installKeyId: `key-1` })));
        expect((await install(DESK)).status).toBe(429);
    });
});

describe(`what a sandbox's daemon is answered`, () => {
    it(`null for a personal sandbox, and nothing for a token with no row`, async () => {
        const { prisma } = world();
        expect(await orgPolicyForToken(prisma, `digest-sbx-1`, undefined)).toEqual({ policy: null });
        expect(await orgPolicyForToken(prisma, `digest-unknown`, undefined)).toBeUndefined();
    });

    it(`the whole policy at its current edition, recording for the console which one it holds`, async () => {
        const { prisma, save, bind, see, orgId } = await started();
        const rules = {
            sections: { agent: `locked` as const },
            preset: [`privacy` as const, `actions` as const],
            profiles: [{ id: `clerk`, agents: `chat` as const, tools: { shell: false }, aiAccounts: [`claude:work`], areas: [`office`], credentials: { capabilities: [`mail`], secrets: [] }, assistants: [`helper`] }],
            ceiling: { tools: { files: `read` as const, web: false }, aiAccounts: [`claude`] },
            phoneRules: [{ id: `night`, kind: `hours` as const, apps: { except: [] }, from: `22:00`, to: `06:00` }],
        };
        await bind();
        expect((await save(rules)).policy).toMatchObject(rules);
        const answer = await orgPolicyForToken(prisma, `digest-sbx-1`, 1);
        expect(answer?.policy).toMatchObject({ orgId, orgName: `Urząd Gminy`, version: 2, ...rules });
        expect(answer?.policy).not.toHaveProperty(`people`);
        expect((await see()).sandboxes).toMatchObject([{ policyApplied: 1 }]);
    });

    it(`the organisation's people as salted digests, sorted, while the policy keeps sandboxes to members`, async () => {
        const { prisma, add, save, bind, orgId } = await started();
        await bind();
        await add(CLERK);
        await save({ sections: {}, membersOnly: true });
        const answer = await orgPolicyForToken(prisma, `digest-sbx-1`, 1);
        expect(answer?.policy?.people).toEqual([IT, CLERK].map((email) => sha256Hex(orgPersonPreimage(orgId, email))).toSorted());
        expect(JSON.stringify(answer)).not.toContain(CLERK);
    });

    // Recorded, reported, held afterwards; the platform has issued up to 4.
    it.each([
        [`a first report of none`, null, undefined, null, false],
        [`a first report`, null, 3, 3, false],
        [`the same edition`, 3, 3, 3, false],
        [`a newer edition`, 3, 4, 4, false],
        [`an older edition`, 3, 2, 2, true],
        [`a lost edition`, 3, undefined, null, true],
        // A held file edited to an edition never issued, held as none so the next report is it catching up.
        [`an edition never issued`, null, 999_999, null, true],
    ])(`and %s is recorded as a reset only when its copy was lost or tampered with`, async (_what, recorded, applied, held, reset) => {
        const { prisma, bind, boxes, orgs, see } = await started();
        await bind();
        Object.assign(orgs[0] ?? {}, { policyVersion: 4 });
        Object.assign(boxes[0] ?? {}, { orgPolicyApplied: recorded });
        await orgPolicyForToken(prisma, `digest-sbx-1`, applied);
        expect(boxes[0]?.orgPolicyApplied).toBe(held);
        expect((await see()).sandboxes?.[0]?.policyResetAt !== undefined).toBe(reset);
    });
});

describe(`the stored rules`, () => {
    // A newer platform's stricter word is never read here as open, and what this build cannot read is left out on its own.
    it.each<[string, Parameters<typeof rulesOf>[0], object]>([
        [`nothing`, null, { sections: {} }],
        [`an unknown mode and section`, { sections: { secrets: `sealed`, agent: `open`, telepathy: `hidden` } }, { sections: { secrets: `locked`, agent: `open` } }],
        [`unknown preset groups`, { preset: [`judge`, `telepathy`, `privacy`, 7], membersOnly: true }, { sections: {}, preset: [`privacy`, `judge`], membersOnly: true }],
        [`the rule on private conversations`, { conversations: { mode: `private`, twoPerson: true } }, { sections: {}, conversations: { mode: `private`, twoPerson: true } }],
        [`what is not of its kind`, { preset: `privacy`, membersOnly: `yes`, profiles: `bad`, ceiling: { tools: { shell: `no` } }, phoneRules: `all` }, { sections: {} }],
        [
            `unreadable entries among readable ones`,
            { profiles: [null, { id: `bad id` }, { id: `reader`, tools: { files: `read` } }], phoneRules: [{ id: `odd`, kind: `telepathy` }], ceiling: {} },
            { sections: {}, profiles: [{ id: `reader`, tools: { files: `read` } }], phoneRules: [], ceiling: {} },
        ],
    ])(`read %s`, (_what, stored, read) => {
        expect(rulesOf(stored)).toEqual(read as ReturnType<typeof rulesOf>);
    });

    it(`keep the invite routes off a sandbox whose organisation holds Access, and personal ones untouched`, async () => {
        const { prisma, save, orgId } = await started();
        await save({ sections: { access: `locked` } });
        await expect(refuseWhenOrgHolds(prisma, { orgId }, `access`)).rejects.toMatchObject({ code: `FORBIDDEN` });
        await expect(refuseWhenOrgHolds(prisma, { orgId }, `secrets`)).resolves.toBeUndefined();
        await expect(refuseWhenOrgHolds(prisma, { orgId: null }, `access`)).resolves.toBeUndefined();
    });

    it(`refuse an invitation to someone outside an organisation that keeps its sandboxes to its people`, async () => {
        const { prisma, save, add, orgId } = await started();
        await add(CLERK);
        await expect(refuseOutsider(prisma, { orgId }, `stranger@x.test`)).resolves.toBeUndefined();
        await save({ sections: {}, membersOnly: true });
        await expect(refuseOutsider(prisma, { orgId }, `stranger@x.test`)).rejects.toMatchObject({ code: `FORBIDDEN` });
        await expect(refuseOutsider(prisma, { orgId }, CLERK)).resolves.toBeUndefined();
        await expect(refuseOutsider(prisma, { orgId: null }, `stranger@x.test`)).resolves.toBeUndefined();
    });
});
