import { call } from "@orpc/server";
import { orgPolicyForToken, rulesOf } from "./org-policy.js";
import { adminsOf, heldBy, ownerAmong } from "./org-holders.js";
import { orgRoutes } from "./org.routes.js";
import { CLERK, DEPUTY, IT, started } from "./org-world.testing.js";

/* WHOSE SANDBOX IT IS: a person's own is theirs, an organisation's is every admin's, and nobody's leaving takes one along. */

// Which sandboxes a person runs, as the guards and the list ask for them.
const runs = async ({ prisma }: Awaited<ReturnType<typeof started>>, email: string): Promise<string[]> =>
    (await prisma.sandbox.findMany({ where: heldBy({ id: `u-${email}`, email }), select: { id: true } })).map(({ id }) => id);

it(`is run by every admin of the organisation, by no member, and personal ones by their owner alone`, async () => {
    const state = await started();
    await state.add(DEPUTY, `admin`);
    await state.add(CLERK);
    expect([await runs(state, IT), await runs(state, DEPUTY)]).toEqual([[`sbx-1`], []]);
    await state.bind();
    expect([await runs(state, IT), await runs(state, DEPUTY), await runs(state, CLERK)]).toEqual([[`sbx-1`], [`sbx-1`], []]);
    expect(await runs(state, `other@x.test`)).toEqual([`sbx-2`]);
});

it.each([
    [`removed`, (state: Awaited<ReturnType<typeof started>>, as = state.as(DEPUTY)) => state.remove(IT, as)],
    [`made a member`, (state: Awaited<ReturnType<typeof started>>) => call(orgRoutes.addMember, { orgId: state.orgId, email: IT, role: `member` }, state.as(DEPUTY))],
])(`moves to another admin's account when the one it is under is %s, with what the daemon is told`, async (_how, leaves) => {
    const state = await started();
    const { prisma, boxes, bind, add, projectClaims } = state;
    await bind();
    await add(DEPUTY, `admin`);
    projectClaims.push({ ownerId: `u-${IT}`, sandboxId: `sbx-1`, project: `github.com/gmina/www` });
    expect((await orgPolicyForToken(prisma, `digest-sbx-1`, 1))?.policy).toMatchObject({ owner: IT, admins: [IT, DEPUTY] });
    await leaves(state);
    expect(boxes[0]?.ownerId).toBe(`u-${DEPUTY}`);
    expect(await runs(state, IT)).toEqual([]);
    expect(projectClaims).toEqual([]);
    expect((await orgPolicyForToken(prisma, `digest-sbx-1`, 1))?.policy).toMatchObject({ owner: DEPUTY, admins: [DEPUTY] });
});

it(`leaves a cloud sandbox under the account that pays for it, still run by the admins and no longer by its payer`, async () => {
    const state = await started();
    const { boxes, bind, add, remove, as, see, prisma } = state;
    Object.assign(boxes[0] ?? {}, { hosted: { id: `machine-1` } });
    await bind();
    await add(DEPUTY, `admin`);
    await remove(IT, as(DEPUTY));
    expect(boxes[0]?.ownerId).toBe(`u-${IT}`);
    expect([await runs(state, IT), await runs(state, DEPUTY)]).toEqual([[], [`sbx-1`]]);
    expect((await see(as(DEPUTY))).sandboxes).toMatchObject([{ cloud: true, ownerEmail: IT }]);
    expect((await orgPolicyForToken(prisma, `digest-sbx-1`, 1))?.policy).toMatchObject({ owner: DEPUTY });
});

it(`stays put when no other admin has ever signed in, rather than going to nobody`, async () => {
    const state = await started();
    const { boxes, bind, add, users, as, remove } = state;
    await bind();
    await add(`invited@gmina.test`, `admin`);
    users.splice(0, users.length, ...users.filter(({ email }) => email === IT));
    await remove(IT, as(`invited@gmina.test`));
    expect(boxes[0]?.ownerId).toBe(`u-${IT}`);
    // The invited admin runs it all the same, from their first sign-in.
    expect(await runs(state, `invited@gmina.test`)).toEqual([`sbx-1`]);
});

it(`says on the console whether the admins were let in, as the sandbox itself last said`, async () => {
    const { bind, see, prisma, admin, orgId } = await started();
    await bind();
    expect((await see()).sandboxes).toMatchObject([{ joined: false }]);
    await orgPolicyForToken(prisma, `digest-sbx-1`, 1, true);
    expect((await see()).sandboxes).toMatchObject([{ joined: true }]);
    await call(orgRoutes.unbindSandbox, { orgId, sandboxId: `sbx-1` }, admin);
    expect((await bind()).sandboxes).toMatchObject([{ joined: false }]);
});

it(`counts as the owner the admin whose account it is under, else the longest-serving one`, () => {
    const at = (minute: number) => new Date(2026, 0, 1, 0, minute);
    const admins = adminsOf([
        { email: DEPUTY, role: `admin`, createdAt: at(2) },
        { email: CLERK, role: `member`, createdAt: at(0) },
        { email: IT, role: `admin`, createdAt: at(1) },
    ]);
    expect(admins).toEqual([IT, DEPUTY]);
    expect([ownerAmong(admins, `Deputy@Gmina.test`), ownerAmong(admins, CLERK), ownerAmong([], IT)]).toEqual([DEPUTY, IT, undefined]);
});

it(`a new organisation keeps its sandboxes to its people and terminals to its admins; an older one keeps what it had`, async () => {
    const { see } = await started(`as created`);
    expect((await see()).policy).toEqual({ sections: {}, membersOnly: true, terminal: `admins` });
    expect(rulesOf({ sections: {} })).toEqual({ sections: {} });
    // A rule from a newer platform is the strictest one this build knows.
    expect(rulesOf({ sections: {}, terminal: `with-approval` }).terminal).toBe(`admins`);
});
