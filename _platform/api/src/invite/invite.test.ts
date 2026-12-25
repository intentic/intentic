import type { SandboxMember } from "@intentic/prisma";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { call } from "@orpc/server";
import type { OrpcContext } from "../context.js";
import { memoryDb, memoryTable } from "../memory-db.testing.js";
import { testConfig } from "../testing.js";
import { inviteRoutes } from "./invite.routes.js";

/* Who may put whom on a sandbox's roster, and the link that turns an invitation into access, over the roster in memory. */

const FUTURE = new Date(`2099-01-01T00:00:00Z`);
const PAST = new Date(`2020-01-02T00:00:00Z`);
const owner = `owner@example.com`;
const lead = `lead@example.com`;
const helper = `helper@example.com`;
const guest = `guest@example.com`;

// An accepted member unless said otherwise; `pending` holds the link `tok`.
const member = (email: string, tier: string, over: Partial<SandboxMember> = {}): SandboxMember => ({
    id: `m-${email}`,
    sandboxId: `s1`,
    email,
    tier,
    manages: [],
    inviteToken: null,
    inviteExpiresAt: null,
    acceptedAt: PAST,
    createdAt: PAST,
    ...over,
});
const pending = (over: Partial<SandboxMember> = {}) => member(guest, `viewer`, { acceptedAt: null, inviteToken: `tok`, inviteExpiresAt: FUTURE, ...over });

const world = (members: SandboxMember[] = [], config: Parameters<typeof testConfig>[0] = {}) => {
    const sandbox = { id: `s1`, name: `dev`, ownerId: `u-${owner}`, orgId: null };
    const { db, prisma } = memoryDb({
        sandbox: memoryTable([sandbox]),
        sandboxMember: memoryTable(members, {
            uniques: [[`sandboxId`, `email`], [`inviteToken`]],
            defaults: () => member(``, ``, { id: `m-new`, acceptedAt: null }),
            relations: { sandbox: () => sandbox },
        }),
    });
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const as = (email: string) => ({
        // SAFETY: the invite routes read only these parts of the context.
        context: {
            prisma,
            config: testConfig(config),
            logger,
            user: { id: `u-${email}`, email, name: `Member`, image: null, emailVerified: true },
        } as unknown as OrpcContext,
    });
    const grants = () => Object.fromEntries(members.map((row) => [row.email, [row.tier, ...row.manages].join(` `)]));
    return { db, as, members, grants, logger };
};

const invite = (email: string, tier: `viewer` | `writer` | `collaborator` | `maintainer` | `guest`, manages?: (`people` | `secrets` | `privacy`)[]) => ({
    sandboxId: `s1`,
    email,
    tier,
    ...(manages && { manages }),
});

describe(`sending an invitation`, () => {
    const email = { apiKey: `re_test`, from: `intentic <invites@app.test>` };
    afterEach(unstubAllGlobals);

    it(`puts the lowercased address on the roster as pending, for a week, with a link to carry when no mail can go`, async () => {
        const { as, members } = world();
        const sent = await call(inviteRoutes.create, invite(`Guest@Example.com`, `collaborator`), as(owner));
        expect(sent).toMatchObject({ delivery: `unconfigured`, link: `https://app.test/invite/${members[0]?.inviteToken}` });
        expect(sent.members).toMatchObject([{ email: guest, tier: `collaborator`, role: `collaborator`, status: `pending` }]);

        // Sent again, the old link is dead and the row is still one.
        const first = members[0]?.inviteToken;
        const again = await call(inviteRoutes.resend, { sandboxId: `s1`, email: guest }, as(owner));
        expect(members).toHaveLength(1);
        expect(members[0]?.inviteToken).not.toBe(first);
        expect(again.link).toBe(`https://app.test/invite/${members[0]?.inviteToken}`);
    });

    // A failed send must not throw: it would 500 the request over a roster that already shows the person pending.
    it(`stands when the mail is refused, handing back the link and the provider's reason`, async () => {
        const { as, members, logger } = world([], { email });
        stubGlobal(`fetch`, jest.fn().mockResolvedValue(new Response(`nope`, { status: 422 })));
        const sent = await call(inviteRoutes.create, invite(guest, `viewer`), as(owner));
        expect(sent).toMatchObject({ delivery: `refused`, link: `https://app.test/invite/${members[0]?.inviteToken}`, reason: expect.stringContaining(`422`) });
        expect(logger.error).toHaveBeenCalledTimes(1);
    });

    it(`mails no link that only resolves on this machine`, async () => {
        const { as } = world([], { email, webOrigin: `https://localhost:47145` });
        const fetchMock = jest.fn();
        stubGlobal(`fetch`, fetchMock);
        expect(await call(inviteRoutes.create, invite(guest, `viewer`), as(owner))).toMatchObject({ delivery: `local-link` });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it(`is refused for someone who already has access`, async () => {
        const { as } = world([member(guest, `viewer`)]);
        await expect(call(inviteRoutes.create, invite(guest, `writer`), as(owner))).rejects.toMatchObject({ code: `CONFLICT` });
        await expect(call(inviteRoutes.resend, { sandboxId: `s1`, email: guest }, as(owner))).rejects.toMatchObject({ code: `CONFLICT` });
    });
});

describe(`opening an invitation's link`, () => {
    const accept = (as: ReturnType<typeof world>[`as`], email: string, token = `tok`) => call(inviteRoutes.accept, { token }, as(email));

    it(`previews what is being accepted, and nothing at all of an unknown link`, async () => {
        const { as } = world([pending()]);
        expect(await call(inviteRoutes.preview, { token: `tok` }, as(guest))).toEqual({
            status: `pending`,
            sandboxName: `dev`,
            invitedEmail: guest,
            tier: `viewer`,
            role: `viewer`,
        });
        expect(await call(inviteRoutes.preview, { token: `nope` }, as(guest))).toEqual({ status: `invalid` });
    });

    it(`lets in the invited address alone, whatever its case, and as often as it asks`, async () => {
        const { as, members } = world([pending()]);
        await expect(accept(as, lead)).rejects.toMatchObject({ code: `FORBIDDEN` });
        expect(members[0]?.acceptedAt).toBeNull();
        expect(await accept(as, `Guest@Example.com`)).toEqual({ sandboxId: `s1` });
        expect(members[0]?.acceptedAt).toBeInstanceOf(Date);
        expect(await accept(as, guest)).toEqual({ sandboxId: `s1` });
        await expect(accept(as, lead)).rejects.toMatchObject({ code: `FORBIDDEN` });
    });

    it(`refuses an unknown or expired link`, async () => {
        const { as, members } = world([pending({ inviteExpiresAt: PAST })]);
        await expect(accept(as, guest, `nope`)).rejects.toMatchObject({ code: `NOT_FOUND` });
        await expect(accept(as, guest)).rejects.toMatchObject({ code: `BAD_REQUEST` });
        expect(members[0]?.acceptedAt).toBeNull();
    });

    // What another request commits between the accept's lookup and its write.
    const racing = async (change: Partial<SandboxMember>) => {
        const { db, as, members } = world([pending()]);
        db.sandboxMember.findUnique.mockImplementationOnce(async () => {
            const read = pending();
            Object.assign(members[0] ?? {}, change);
            return read;
        });
        return { outcome: accept(as, guest), row: members[0] };
    };

    it(`cannot spend a link rotated after its lookup`, async () => {
        const { outcome, row } = await racing({ inviteToken: `renewed-token` });
        await expect(outcome).rejects.toMatchObject({ code: `CONFLICT` });
        expect(row).toMatchObject({ inviteToken: `renewed-token`, acceptedAt: null });
    });

    it(`stays idempotent when another acceptance wins the write`, async () => {
        const { outcome } = await racing({ acceptedAt: PAST });
        expect(await outcome).toEqual({ sandboxId: `s1` });
    });
});

describe(`the roster in the hands of someone other than the owner`, () => {
    it(`Full access runs it as the owner does, their own row included`, async () => {
        const { as, grants } = world([member(lead, `maintainer`), member(guest, `collaborator`)]);
        await call(inviteRoutes.create, invite(`new@example.com`, `maintainer`), as(lead));
        await call(inviteRoutes.setTier, invite(guest, `writer`, [`secrets`]), as(lead));
        expect(grants()).toEqual({ [lead]: `maintainer`, [guest]: `writer secrets`, "new@example.com": `maintainer` });

        // An editor from before the rename (2026-11-18) still re-grades through the old route, naming the tier `role`.
        await call(inviteRoutes.setRole, { sandboxId: `s1`, email: guest, role: `viewer` }, as(lead));
        expect(grants()[guest]).toBe(`viewer secrets`);
        // Rights never sit on a guest's row, as the daemon writes it.
        await call(inviteRoutes.setTier, invite(guest, `guest`), as(lead));
        expect(grants()[guest]).toBe(`guest`);

        // Revoking their own row is them leaving.
        await call(inviteRoutes.revoke, { sandboxId: `s1`, email: lead }, as(lead));
        expect(Object.keys(grants())).toEqual([guest, `new@example.com`]);
    });

    it(`People & access hands out what it holds below Full access, and keeps the rights a row already had`, async () => {
        const { as, grants } = world([member(helper, `collaborator`, { manages: [`people`] }), member(`keeper@example.com`, `collaborator`, { manages: [`secrets`] })]);
        await call(inviteRoutes.create, invite(guest, `viewer`), as(helper));
        await call(inviteRoutes.create, invite(`peer@example.com`, `collaborator`, [`people`]), as(helper));
        await call(inviteRoutes.setTier, invite(`keeper@example.com`, `writer`), as(helper));
        expect(grants()).toMatchObject({ [guest]: `viewer`, "peer@example.com": `collaborator people`, "keeper@example.com": `writer secrets` });
        await call(inviteRoutes.setTier, invite(`keeper@example.com`, `writer`, [`secrets`, `people`]), as(helper));
        expect(grants()[`keeper@example.com`]).toBe(`writer secrets people`);
    });

    it(`People & access never touches Full access, its holder's own row, or a right it does not hold`, async () => {
        const invited = `invited-lead@example.com`;
        const { as, grants } = world([
            member(helper, `collaborator`, { manages: [`people`] }),
            member(lead, `maintainer`),
            member(invited, `maintainer`, { acceptedAt: null }),
            member(guest, `collaborator`, { manages: [`secrets`] }),
        ]);
        const before = grants();
        const by = as(helper);
        for (const attempt of [
            () => call(inviteRoutes.create, invite(`new@example.com`, `maintainer`), by),
            () => call(inviteRoutes.create, invite(`new@example.com`, `viewer`, [`secrets`]), by),
            () => call(inviteRoutes.create, invite(invited, `viewer`), by),
            () => call(inviteRoutes.resend, { sandboxId: `s1`, email: invited }, by),
            () => call(inviteRoutes.setTier, invite(lead, `viewer`), by),
            () => call(inviteRoutes.revoke, { sandboxId: `s1`, email: lead }, by),
            () => call(inviteRoutes.setTier, invite(helper, `writer`), by),
            () => call(inviteRoutes.revoke, { sandboxId: `s1`, email: `Helper@Example.com` }, by),
            () => call(inviteRoutes.setTier, invite(guest, `writer`, [`secrets`, `privacy`]), by),
        ]) {
            await expect(attempt()).rejects.toMatchObject({ code: `FORBIDDEN` });
        }
        expect(grants()).toEqual(before);
    });

    it(`anyone else reads the sandbox as not there`, async () => {
        const { as, grants } = world([
            member(guest, `collaborator`),
            member(lead, `maintainer`, { acceptedAt: null }),
            member(helper, `collaborator`, { manages: [`people`], acceptedAt: null }),
        ]);
        const before = grants();
        for (const email of [guest, lead, helper, `stranger@example.com`]) {
            for (const attempt of [
                () => call(inviteRoutes.list, { sandboxId: `s1` }, as(email)),
                () => call(inviteRoutes.create, invite(`new@example.com`, `viewer`), as(email)),
                () => call(inviteRoutes.revoke, { sandboxId: `s1`, email: guest }, as(email)),
            ]) {
                await expect(attempt()).rejects.toMatchObject({ code: `NOT_FOUND` });
            }
        }
        await expect(call(inviteRoutes.list, { sandboxId: `nope` }, as(owner))).rejects.toMatchObject({ code: `NOT_FOUND` });
        expect(grants()).toEqual(before);
    });

    // A tier or right this build does not know degrades, rather than failing the roster.
    it(`reads a row from a later build as the least it could be`, async () => {
        const { as } = world([member(guest, `someday`, { manages: [`people`, `someday`] })]);
        const { members } = await call(inviteRoutes.list, { sandboxId: `s1` }, as(owner));
        expect(members).toMatchObject([{ tier: `viewer`, manages: [`people`], status: `accepted` }]);
    });
});
