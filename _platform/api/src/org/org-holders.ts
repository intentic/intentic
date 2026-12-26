import type { Prisma } from "@intentic/prisma";
import type { OrgRole } from "@intentic/api-contract";

/* WHO RUNS A SANDBOX (2026-12-26), asked here and nowhere else on the platform. A sandbox belongs to an organisation or
 * to one person: an organisation's is run by its admins, every one alike, and a person is the case of one holder.
 *
 * `Sandbox.ownerId` is never that answer by itself. It is the account the sandbox is under: whose cloud plan pays for its
 * machine, whose free hours it spends, whose it is again when the organisation gives it up. Inside an organisation it
 * moves to another admin when its holder stops being one (`handOver`), so nobody's leaving takes a sandbox with them. */

/** The sandboxes this person runs, as a `where`: their own, and every one of an organisation they administer. */
export const heldBy = (user: { readonly id: string; readonly email: string }): Prisma.SandboxWhereInput => ({
    OR: [{ orgId: null, ownerId: user.id }, { org: { members: { some: { email: user.email.toLowerCase(), role: `admin` satisfies OrgRole } } } }],
});

/** The admins of an organisation by address, the longest-serving first, out of its members. */
export const adminsOf = (members: readonly { readonly email: string; readonly role: string; readonly createdAt: Date }[]): string[] =>
    members
        .filter(({ role }) => role === `admin`)
        .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.email.localeCompare(b.email))
        .map(({ email }) => email);

/** Which admin a sandbox's own daemon counts as its owner: the one whose account it is under, else the longest-serving. */
export const ownerAmong = (admins: readonly string[], accountEmail: string): string | undefined => admins.find((email) => email === accountEmail.toLowerCase()) ?? admins[0];

/**
 * Moves the organisation's sandboxes from the account of an admin who stops being one to another admin's, and says how
 * many. The caller holds the organisation's row lock and has already written the change. A cloud sandbox stays under the
 * account that pays for its machine, since nobody is made to pay by somebody else's leaving: every admin runs it all the
 * same (`heldBy`), and Billing is where its payer ends that. None move when no other admin has signed in yet.
 */
export const handOver = async (tx: Prisma.TransactionClient, orgId: string, leaving: string): Promise<number> => {
    const from = await tx.user.findFirst({ where: { email: leaving }, select: { id: true } });
    if (from === null) {
        return 0;
    }
    const admins = adminsOf(await tx.orgMember.findMany({ where: { orgId, role: `admin` }, select: { email: true, role: true, createdAt: true } })).filter((email) => email !== leaving);
    const users = await tx.user.findMany({ where: { email: { in: admins } }, select: { id: true, email: true } });
    const to = admins.flatMap((email) => users.filter((user) => user.email.toLowerCase() === email))[0];
    if (to === undefined) {
        return 0;
    }
    const moving = await tx.sandbox.findMany({ where: { orgId, ownerId: from.id, hosted: null }, select: { id: true }, orderBy: { id: `asc` } });
    const ids = moving.map(({ id }) => id);
    if (ids.length === 0) {
        return 0;
    }
    // Which of one account's sandboxes answers for a project is that account's own choice, and does not follow.
    await tx.projectClaim.deleteMany({ where: { ownerId: from.id, sandboxId: { in: ids } } });
    await tx.sandbox.updateMany({ where: { id: { in: ids } }, data: { ownerId: to.id } });
    return ids.length;
};
