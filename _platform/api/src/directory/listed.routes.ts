import type { PrismaClient } from "@intentic/prisma";
import { verifyListingStatement } from "@intentic/sandbox-contract/protocol/s2s/listing-statement";
import { verifyIdentity } from "@intentic/sandbox-contract/s2s";
import { announcedOf, announceRefusal, keepCard, staleCardError } from "./directory-announce.js";
import type { DirectoryAllowance, DirectoryBodyLimit, DirectoryIngress } from "./directory.routes.js";
import { pinnedRowOf, pinRow } from "./listed-identity.js";

/* THE DIRECTORY'S DOORS FOR A SANDBOX LISTED HERE WHOSE HOME IS ANOTHER PLATFORM (listed-identity.ts), on the directory's
 * own app (directory.routes.ts): no connect token, so the row is the one pinned to the body's identity (its sandbox, and
 * its key or the key its `prev` rotated from), and nothing is spent or written until the card and the document check
 * out, or the withdrawal does, which no one but the key's holder can make. */

export interface ListedDoors {
    readonly ingress: DirectoryIngress;
    readonly limit: DirectoryBodyLimit;
    readonly prisma: PrismaClient;
    // This platform's api origin (API_URL), which a withdrawal must name.
    readonly platform: string;
    readonly now: () => Date;
    // Why this row's call is one too many this hour, or undefined while it has calls left.
    readonly spent: (route: DirectoryAllowance, sandboxId: string) => Promise<string | undefined>;
}

export const listedDirectoryRoutes = ({ ingress, limit, prisma, platform, now, spent }: ListedDoors): void => {
    // The row pinned to the body's identity, by its sandbox and key, before anything is checked: 404 for one nobody pinned.
    const NOT_PINNED = `no sandbox here is pinned to this identity: attach it here again`;

    ingress(
        `listedAnnounce`,
        async (c, kit) => {
            const body = await kit.body();
            if (body === undefined) {
                return kit.refuse(400, `the announce does not read as a directory card and an s2s/2 identity document`);
            }
            const pinned = await pinnedRowOf(prisma, body.identity);
            if (pinned === undefined) {
                return kit.refuse(404, NOT_PINNED);
            }
            const refusal = announceRefusal({ tunnelId: pinned.listedSandbox, daemonUrl: pinned.daemonUrl }, body, now().getTime());
            if (refusal !== undefined) {
                return kit.refuse(refusal.status, refusal.error);
            }
            const over = await spent(`announce`, pinned.id);
            if (over !== undefined) {
                return kit.refuse(429, over);
            }
            // A document that verified under a key its pinned one vouched for (its `prev`) moves the pin to it.
            const rotated = body.identity.fingerprint !== pinned.listedKey;
            if (rotated) {
                await pinRow(prisma, pinned.id, body.identity);
            }
            // The row's only check-in: its home platform hears the daemon, this one hears its announces.
            await prisma.sandbox.update({ where: { id: pinned.id }, data: { lastSeenAt: now() } });
            const kept = await keepCard(prisma, pinned.id, body.card);
            if (`stale` in kept) {
                return kit.refuse(409, staleCardError(kept.stale, body.card.seq));
            }
            const { row } = kept;
            c.get(`logger`).info({ sandboxId: pinned.id, seq: row.seq, hidden: row.hiddenAt !== null, rotated }, `listed directory card announced`);
            return kit.answer(announcedOf(row));
        },
        limit,
    );

    ingress(
        `listedWithdraw`,
        async (c, kit) => {
            const body = await kit.body();
            if (body === undefined) {
                return kit.refuse(400, `the withdrawal does not read as an s2s/2 identity document and a signed listing statement`);
            }
            const pinned = await pinnedRowOf(prisma, body.identity);
            if (pinned === undefined) {
                return kit.refuse(404, NOT_PINNED);
            }
            const identityCheck = verifyIdentity(body.identity);
            if (!identityCheck.ok) {
                return kit.refuse(400, `the identity document does not verify: ${identityCheck.reason}`);
            }
            const statementCheck = verifyListingStatement(body.statement, body.identity, { act: `withdraw`, platform, now: now().getTime() });
            if (!statementCheck.ok) {
                return kit.refuse(400, `the withdrawal does not check out: ${statementCheck.reason}`);
            }
            const over = await spent(`withdraw`, pinned.id);
            if (over !== undefined) {
                return kit.refuse(429, over);
            }
            const { count } = await prisma.directoryListing.deleteMany({ where: { sandboxId: pinned.id } });
            c.get(`logger`).info({ sandboxId: pinned.id, dropped: count }, `listed directory card withdrawn`);
            return kit.answer({ ok: true });
        },
        limit,
    );
};
