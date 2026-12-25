import type { Organisation, OrgMember } from "@intentic/prisma";
import { orgPersonPreimage } from "@intentic/sandbox-contract/schemas/organisation";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { call } from "@orpc/server";
import type { OrpcContext } from "../context.js";
import { memoryDb, memoryTable } from "../memory-db.testing.js";
import { testConfig } from "../testing.js";
import { orgPolicyForToken, refuseWhenOrgHolds, rulesOf } from "./org-policy.js";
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
});

const world = () => {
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
        sandbox: memoryTable(boxes, { relations: { org: (row) => orgView(row.orgId), owner: (row) => ({ email: row.ownerId.slice(2) }) } }),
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
    return { orgs, members, boxes, grants, locked, prisma, as };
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
});
